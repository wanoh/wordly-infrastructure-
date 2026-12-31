import type {
  AchievementView,
  AttestationView,
  MyAchievementItem,
  OnchainPublishView,
} from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import messages from '../messages/en.json';
import {
  achievementCards,
  attestationLine,
  earnedSummary,
  onchainStatusLine,
} from '../src/achievements/model';

const t = messages.achievements;
const date = (iso: string) => iso.slice(0, 10);
const SEPOLIA = 11142220;
const explorer = { txUrlTemplate: 'https://explorer.test/tx/{hash}', chainId: SEPOLIA };
const HASH = `0x${'ab'.repeat(32)}` as const;

const achievement = (key: string, over: Partial<AchievementView> = {}): AchievementView => ({
  key,
  name: key.toUpperCase(),
  description: `about ${key}`,
  icon: `/achievements/${key}.svg`,
  onchainEligible: true,
  repeatable: false,
  period: 'none',
  cosmeticSku: null,
  ...over,
});
const CATALOGUE = [
  achievement('first_win', { cosmeticSku: 'badge.first_win' }),
  achievement('streak_7'),
  achievement('first_h2h_win'),
];

const attestation = (over: Partial<AttestationView> = {}): AttestationView => ({
  status: 'queued',
  claimId: `0x${'11'.repeat(32)}`,
  chainId: SEPOLIA,
  txHash: null,
  includesWallet: false,
  ...over,
});
const award = (key: string, over: Partial<MyAchievementItem> = {}): MyAchievementItem => ({
  key,
  periodKey: '0',
  awardedAt: '2037-01-03T10:00:00.000Z',
  attestation: null,
  ...over,
});

describe('achievementCards', () => {
  it('keeps the catalogue order and marks what is earned', () => {
    const cards = achievementCards(CATALOGUE, [award('streak_7')], t, date, explorer);
    expect(cards.map((c) => [c.key, c.earned])).toEqual([
      ['first_win', false],
      ['streak_7', true],
      ['first_h2h_win', false],
    ]);
    expect(cards[1]?.earnedLine).toBe('Earned 2037-01-03');
    expect(cards[0]).toMatchObject({ earnedLine: null, unlocksCosmetic: true, attestation: null });
    expect(earnedSummary(cards, t)).toBe('1 of 3 earned');
  });

  it('shows an award whose achievement left the catalogue, by key', () => {
    const cards = achievementCards(CATALOGUE, [award('retired_one')], t, date, explorer);
    expect(cards.at(-1)).toMatchObject({ key: 'retired_one', name: 'retired_one', earned: true });
  });

  it('uses the latest award of a periodic achievement', () => {
    const cards = achievementCards(
      CATALOGUE,
      [
        award('streak_7', { periodKey: '203701', awardedAt: '2037-01-05T00:00:00.000Z' }),
        award('streak_7', { periodKey: '203702', awardedAt: '2037-02-05T00:00:00.000Z' }),
      ],
      t,
      date,
      explorer,
    );
    expect(cards[1]?.earnedLine).toBe('Earned 2037-02-05');
  });

  it('carries the attestation status of an earned card', () => {
    const cards = achievementCards(
      CATALOGUE,
      [award('first_win', { attestation: attestation({ status: 'confirmed', txHash: HASH }) })],
      t,
      date,
      explorer,
    );
    expect(cards[0]?.attestation).toEqual({
      status: 'confirmed',
      text: t.status.confirmed,
      href: `https://explorer.test/tx/${HASH}`,
    });
  });
});

describe('attestationLine', () => {
  it('links the transaction only once it exists', () => {
    expect(attestationLine(attestation(), t, explorer)).toEqual({
      status: 'queued',
      text: t.status.queued,
      href: null,
    });
    expect(
      attestationLine(attestation({ status: 'submitted', txHash: HASH }), t, explorer).href,
    ).toBe(`https://explorer.test/tx/${HASH}`);
    expect(
      attestationLine(attestation({ status: 'revoked', txHash: HASH }), t, explorer).href,
    ).toBe(`https://explorer.test/tx/${HASH}`);
  });

  it('never links a failed or skipped row, another chain, or without a template', () => {
    expect(
      attestationLine(attestation({ status: 'failed', txHash: HASH }), t, explorer).href,
    ).toBeNull();
    expect(
      attestationLine(attestation({ status: 'skipped', txHash: HASH }), t, explorer).href,
    ).toBeNull();
    expect(
      attestationLine(
        attestation({ status: 'confirmed', txHash: HASH, chainId: 42220 }),
        t,
        explorer,
      ).href,
    ).toBeNull();
    expect(
      attestationLine(attestation({ status: 'confirmed', txHash: HASH }), t, {
        txUrlTemplate: undefined,
        chainId: SEPOLIA,
      }).href,
    ).toBeNull();
  });

  it('has wording for every status', () => {
    for (const status of [
      'queued',
      'submitted',
      'confirmed',
      'failed',
      'revoked',
      'skipped',
    ] as const) {
      expect(attestationLine(attestation({ status }), t, explorer).text.length).toBeGreaterThan(0);
    }
  });
});

describe('onchainStatusLine', () => {
  const view = (over: Partial<OnchainPublishView> = {}): OnchainPublishView => ({
    granted: true,
    grantedAt: '2037-01-01T00:00:00.000Z',
    attestationsEnabled: true,
    eligible: true,
    eligibleFrom: null,
    includesWallet: false,
    ...over,
  });
  const o = t.onchain;

  it('says what the current choice does', () => {
    expect(onchainStatusLine(view({ granted: false }), o, date)).toBe(o.off);
    expect(onchainStatusLine(view({ attestationsEnabled: false }), o, date)).toBe(o.notLive);
    expect(
      onchainStatusLine(
        view({ eligible: false, eligibleFrom: '2037-01-08T00:00:00.000Z' }),
        o,
        date,
      ),
    ).toBe('On. Your achievements will be published from 2037-01-08.');
    expect(onchainStatusLine(view({ eligible: false }), o, date)).toBe(o.notEligible);
    expect(onchainStatusLine(view(), o, date)).toBe(o.onPseudonym);
    expect(onchainStatusLine(view({ includesWallet: true }), o, date)).toBe(o.onWithWallet);
  });

  it('off wins over everything else', () => {
    expect(
      onchainStatusLine(
        view({ granted: false, attestationsEnabled: false, eligible: false }),
        o,
        date,
      ),
    ).toBe(o.off);
  });
});
