import type {
  AchievementView,
  AttestationStatus,
  AttestationView,
  MyAchievementItem,
  OnchainPublishView,
} from '@wordplay/schemas';
import { fill } from '@wordplay/ui';
import type messages from '../../messages/en.json';
import { explorerTxUrl } from '../checkout/model';
import type { DateFormat } from '../plans/model';

/**
 * What the achievements UI shows, from server answers only (CLAUDE.md rule 1): the
 * catalogue (`GET /achievements`), my awards with their attestation (`GET /me/achievements`)
 * and the on-chain publishing state. The app never decides an award or an eligibility.
 */

export type AchievementsLabels = (typeof messages)['achievements'];

export interface AttestationLine {
  status: AttestationStatus;
  text: string;
  /** Explorer link of the publishing transaction, when there is one to show. */
  href: string | null;
}

export interface AchievementCard {
  key: string;
  name: string;
  description: string;
  earned: boolean;
  /** "Earned 3 Jan 2037" for earned ones. */
  earnedLine: string | null;
  /** Unlocks a cosmetic (shown on locked cards as the reward). */
  unlocksCosmetic: boolean;
  attestation: AttestationLine | null;
}

/**
 * One card per catalogue entry, in the catalogue's order (the designed progression),
 * earned or not. Awards whose achievement has left the catalogue follow, named by key.
 */
export function achievementCards(
  catalogue: readonly AchievementView[],
  mine: readonly MyAchievementItem[],
  t: AchievementsLabels,
  date: DateFormat,
  explorer: ExplorerConfig,
): AchievementCard[] {
  const earned = new Map<string, MyAchievementItem>();
  // One-time achievements have one award; for periodic ones the latest represents it.
  for (const m of mine) {
    const seen = earned.get(m.key);
    if (seen === undefined || seen.awardedAt < m.awardedAt) earned.set(m.key, m);
  }
  const card = (a: Pick<AchievementView, 'key' | 'name' | 'description'>, unlocks: boolean) => {
    const award = earned.get(a.key);
    return {
      key: a.key,
      name: a.name,
      description: a.description,
      earned: award !== undefined,
      earnedLine: award === undefined ? null : fill(t.earnedOn, { date: date(award.awardedAt) }),
      unlocksCosmetic: unlocks,
      attestation:
        award === undefined || award.attestation === null
          ? null
          : attestationLine(award.attestation, t, explorer),
    };
  };
  const listed = new Set(catalogue.map((a) => a.key));
  return [
    ...catalogue.map((a) => card(a, a.cosmeticSku !== null)),
    ...[...earned.keys()]
      .filter((key) => !listed.has(key))
      .map((key) => card({ key, name: key, description: '' }, false)),
  ];
}

export interface ExplorerConfig {
  /** `NEXT_PUBLIC_EXPLORER_TX_URL` (`{hash}` template), if set. */
  txUrlTemplate: string | undefined;
  /** `NEXT_PUBLIC_CHAIN_ID`: the template's chain. */
  chainId: number;
}

/** A transaction is linked only once it exists and only on the explorer's own chain. */
export function attestationLine(
  a: AttestationView,
  t: AchievementsLabels,
  explorer: ExplorerConfig,
): AttestationLine {
  const linkable =
    a.txHash !== null &&
    a.chainId === explorer.chainId &&
    (a.status === 'submitted' || a.status === 'confirmed' || a.status === 'revoked');
  return {
    status: a.status,
    text: t.status[a.status],
    href: linkable ? explorerTxUrl(explorer.txUrlTemplate, a.txHash ?? '') : null,
  };
}

export function earnedSummary(cards: readonly AchievementCard[], t: AchievementsLabels): string {
  return fill(t.summary, {
    earned: cards.filter((c) => c.earned).length,
    total: cards.length,
  });
}

export type OnchainLabels = AchievementsLabels['onchain'];

/**
 * The line under the "Publish on Celo" switch: what the current choice does now.
 * Order matters: off → nothing; on but switched off for everyone → saved for later;
 * not yet eligible → when; else what is published (pseudonym, plus wallet if verified).
 */
export function onchainStatusLine(
  o: OnchainPublishView,
  t: OnchainLabels,
  date: DateFormat,
): string {
  if (!o.granted) return t.off;
  if (!o.attestationsEnabled) return t.notLive;
  if (!o.eligible) {
    return o.eligibleFrom === null
      ? t.notEligible
      : fill(t.eligibleFrom, { date: date(o.eligibleFrom) });
  }
  return o.includesWallet ? t.onWithWallet : t.onPseudonym;
}
