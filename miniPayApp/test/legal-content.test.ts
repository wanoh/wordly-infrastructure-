import { LEGAL_DOCUMENT_VERSIONS } from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import { isDraft, legalContent, supportContacts, withOperator } from '../src/legal/content';

const content = legalContent();
const docs = [content.terms, content.privacy];
const allText = (doc: (typeof docs)[number]) => [
  doc.intro,
  ...doc.sections.flatMap((s) => [s.heading, ...s.body]),
];

describe('legal texts', () => {
  it('show the versions the backend asks players to accept', () => {
    expect(content.terms.version).toBe(LEGAL_DOCUMENT_VERSIONS.terms);
    expect(content.privacy.version).toBe(LEGAL_DOCUMENT_VERSIONS.privacy);
  });

  it('have a valid date and non-empty, uniquely headed sections', () => {
    for (const doc of docs) {
      expect(doc.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(doc.updated))).toBe(false);
      expect(doc.sections.length).toBeGreaterThan(5);
      expect(new Set(doc.sections.map((s) => s.heading)).size).toBe(doc.sections.length);
      for (const s of doc.sections) expect(s.body.length).toBeGreaterThan(0);
    }
  });

  it('use no placeholder other than {operator}, and name the operator', () => {
    for (const doc of docs) {
      const text = allText(doc).join('\n');
      expect(text.match(/\{(\w+)\}/g)?.every((m) => m === '{operator}') ?? true).toBe(true);
      expect(withOperator(doc.intro, 'Example Ltd')).toContain('Example Ltd');
    }
  });

  it('privacy says wallet addresses and transactions are public, plus retention and deletion', () => {
    const text = allText(content.privacy).join('\n');
    expect(text).toMatch(/Wallet addresses and transactions on the Celo network are public/);
    expect(text).toMatch(/400 days/);
    expect(text).toMatch(/30 days to change your mind/);
  });

  it('terms say the operator is not MiniPay', () => {
    expect(allText(content.terms).join('\n')).toMatch(/not made or run by MiniPay/);
  });

  it('drafts are flagged', () => {
    expect(isDraft('draft-1')).toBe(true);
    expect(isDraft('2027-01')).toBe(false);
  });
});

describe('supportContacts', () => {
  it('lists configured channels in a fixed order with readable text', () => {
    expect(
      supportContacts({
        NEXT_PUBLIC_SUPPORT_WHATSAPP_URL: 'https://wa.me/15550000000',
        NEXT_PUBLIC_SUPPORT_EMAIL: 'help@example.com',
        NEXT_PUBLIC_SUPPORT_TELEGRAM_URL: 'https://t.me/example/',
      }),
    ).toEqual([
      { kind: 'email', href: 'mailto:help@example.com', text: 'help@example.com' },
      { kind: 'telegram', href: 'https://t.me/example/', text: 't.me/example' },
      { kind: 'whatsapp', href: 'https://wa.me/15550000000', text: 'wa.me/15550000000' },
    ]);
  });

  it('nothing configured → empty', () => {
    expect(supportContacts({})).toEqual([]);
  });
});
