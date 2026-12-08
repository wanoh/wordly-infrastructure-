import { fill } from '@wordplay/ui';
import legal from '../../messages/en.legal.json';

/**
 * Terms, Privacy and Support texts (MiniPay PRD §4, listing §13). Rendered on the server
 * into static HTML; nothing here reaches the client bundle. English only for now (L30).
 */
export type LegalContent = typeof legal;
export type LegalDocumentKey = 'terms' | 'privacy';
export type LegalDocument = LegalContent[LegalDocumentKey];

export function legalContent(): LegalContent {
  return legal;
}

/** A version still under legal review (D-16, D-17) carries a visible notice. */
export function isDraft(version: string): boolean {
  return version.startsWith('draft');
}

/** `{operator}` is the only placeholder in the texts. */
export function withOperator(text: string, operator: string): string {
  return fill(text, { operator });
}

export interface SupportContact {
  kind: 'email' | 'telegram' | 'whatsapp';
  href: string;
  /** What is shown: the address or the link without `https://`. */
  text: string;
}

/** Configured support channels, in a fixed order (email, Telegram, WhatsApp). */
export function supportContacts(env: {
  NEXT_PUBLIC_SUPPORT_EMAIL?: string | undefined;
  NEXT_PUBLIC_SUPPORT_TELEGRAM_URL?: string | undefined;
  NEXT_PUBLIC_SUPPORT_WHATSAPP_URL?: string | undefined;
}): SupportContact[] {
  const link = (url: string) => url.replace(/^https:\/\//u, '').replace(/\/$/u, '');
  const contacts: SupportContact[] = [];
  const email = env.NEXT_PUBLIC_SUPPORT_EMAIL;
  if (email !== undefined) contacts.push({ kind: 'email', href: `mailto:${email}`, text: email });
  const telegram = env.NEXT_PUBLIC_SUPPORT_TELEGRAM_URL;
  if (telegram !== undefined)
    contacts.push({ kind: 'telegram', href: telegram, text: link(telegram) });
  const whatsapp = env.NEXT_PUBLIC_SUPPORT_WHATSAPP_URL;
  if (whatsapp !== undefined)
    contacts.push({ kind: 'whatsapp', href: whatsapp, text: link(whatsapp) });
  return contacts;
}
