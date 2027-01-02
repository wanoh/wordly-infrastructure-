'use client';

import { Button } from '@wordplay/ui';
import Link from 'next/link';
import { useMyAchievements, useAchievementCatalogue } from '../data/achievements';
import { dateFormat } from '../plans/model';
import {
  achievementCards,
  earnedSummary,
  type AchievementCard,
  type AchievementsLabels,
  type ExplorerConfig,
} from './model';

const EXPLORER: ExplorerConfig = {
  txUrlTemplate: process.env.NEXT_PUBLIC_EXPLORER_TX_URL,
  chainId: Number(process.env.NEXT_PUBLIC_CHAIN_ID),
};

/**
 * `/profile` achievements (General PRD §13): every achievement, earned or not, and for
 * earned ones whether they are published on Celo, with the transaction on the explorer.
 * The "Publish on Celo" choice itself lives in `/settings` (MiniPay PRD §4).
 */
export function AchievementsSection({
  labels: t,
  locale,
}: {
  labels: AchievementsLabels;
  locale: string;
}) {
  const catalogue = useAchievementCatalogue();
  const mine = useMyAchievements();
  const date = dateFormat(locale);

  let body;
  if (catalogue.isError || mine.isError) {
    body = (
      <div role="alert" className="flex flex-col items-start gap-3">
        <p>{t.loadError}</p>
        <Button
          variant="secondary"
          onClick={() => {
            void catalogue.refetch();
            void mine.refetch();
          }}
        >
          {t.retry}
        </Button>
      </div>
    );
  } else if (!catalogue.data || !mine.data) {
    body = (
      <p role="status" className="text-ink-muted">
        {t.loading}
      </p>
    );
  } else {
    const cards = achievementCards(
      catalogue.data.achievements,
      mine.data.achievements,
      t,
      date,
      EXPLORER,
    );
    body = (
      <>
        <p className="text-ink-muted" data-testid="achievements-summary">
          {earnedSummary(cards, t)}
        </p>
        {mine.data.achievements.length === 0 && <p className="text-ink-muted">{t.empty}</p>}
        <ul className="flex flex-col gap-2" data-testid="achievements-list">
          {cards.map((card) => (
            <Card key={card.key} card={card} labels={t} />
          ))}
        </ul>
      </>
    );
  }

  return (
    <section aria-labelledby="profile-achievements" className="flex flex-col gap-3">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="profile-achievements" className="text-lg font-bold">
          {t.title}
        </h2>
        <Link
          href="/settings#publish-on-celo"
          className="inline-flex min-h-touch items-center font-medium text-brand underline underline-offset-4"
        >
          {t.onchain.title}
        </Link>
      </div>
      {body}
    </section>
  );
}

function Card({ card, labels: t }: { card: AchievementCard; labels: AchievementsLabels }) {
  return (
    <li
      className={`flex items-start gap-3 rounded-card border px-4 py-3 ${card.earned ? 'border-brand bg-surface' : 'border-line bg-surface opacity-80'}`}
      data-testid={`achievement-${card.key}`}
      data-earned={card.earned}
    >
      <Badge earned={card.earned} />
      <div className="flex flex-1 flex-col gap-1">
        <p className="font-semibold">{card.name}</p>
        {card.description !== '' && <p className="text-sm text-ink-muted">{card.description}</p>}
        <p className="text-sm font-medium">{card.earnedLine ?? t.locked}</p>
        {!card.earned && card.unlocksCosmetic && (
          <p className="text-sm text-ink-muted">{t.unlocksBadge}</p>
        )}
        {card.attestation && (
          <p className="text-sm text-ink-muted" data-testid={`attestation-${card.key}`}>
            {card.attestation.text}
            {card.attestation.href !== null && (
              <>
                {' · '}
                <a
                  href={card.attestation.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-brand underline underline-offset-4"
                >
                  {t.viewTransaction}
                </a>
              </>
            )}
          </p>
        )}
      </div>
    </li>
  );
}

/** A plain medal: the seeded icon paths are placeholders with no artwork yet. */
function Badge({ earned }: { earned: boolean }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={`size-10 shrink-0 ${earned ? 'text-brand' : 'text-line'}`}
    >
      <path d="M7 2h4l1 5-3 2zM17 2h-4l-1 5 3 2z" fill="currentColor" opacity="0.6" />
      <circle cx="12" cy="15" r="7" fill="currentColor" />
      <path
        d="m12 11 1.2 2.5 2.7.4-2 1.9.5 2.7-2.4-1.3-2.4 1.3.5-2.7-2-1.9 2.7-.4z"
        fill={earned ? 'var(--color-on-brand)' : 'currentColor'}
        opacity={earned ? 1 : 0.4}
      />
    </svg>
  );
}
