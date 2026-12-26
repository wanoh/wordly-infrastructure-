'use client';

import { ApiError } from '@wordplay/api-client';
import type { GameSummary, PlanId } from '@wordplay/schemas';
import { Avatar, Button, buttonClasses, Countdown, fill } from '@wordplay/ui';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type messages from '../../messages/en.json';
import {
  invalidateProgress,
  useActiveSessions,
  useEntitlements,
  useGames,
  useRecentResults,
  useStats,
  useTodayChallenge,
} from '../data/games';
import { useProfile } from '../data/profile';
import { queryClient } from '../data/query';
import { useGemBalance } from '../data/shop';
import { useMySubscription } from '../data/subscriptions';
import { pickGame, pickLanguage } from '../game/use-game';
import { pickMatchGame } from '../rooms/match-game';
import { dailyCard, practiceCard, recentLine } from './model';

export type HomeLabels = (typeof messages)['home'];

const linkClasses =
  'inline-flex min-h-touch items-center font-medium text-brand underline underline-offset-4';

function Card({
  title,
  aside,
  children,
  labelledBy,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  labelledBy: string;
}) {
  return (
    <section
      aria-labelledby={labelledBy}
      className="flex flex-col gap-3 rounded-card bg-surface p-5 shadow-sm"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 id={labelledBy} className="text-lg font-bold">
          {title}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Chip({ children }: { children: ReactNode }) {
  return (
    <span className="rounded-full border border-line px-3 py-1 text-sm whitespace-nowrap">
      {children}
    </span>
  );
}

/** Fixed-height stand-in while a card loads, so nothing jumps when it arrives (CLS). */
function Pending({ label }: { label: string }) {
  return (
    <p role="status" className="flex min-h-touch items-center text-ink-muted">
      {label}
    </p>
  );
}

function Problem({ labels, retry }: { labels: HomeLabels; retry: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2">
      <p>{labels.loadError}</p>
      <Button variant="secondary" onClick={retry}>
        {labels.retry}
      </Button>
    </div>
  );
}

/** `/home` (MiniPay PRD §4): daily card, practice, plan, gems and recent results. */
export function HomeScreen({ labels, locale }: { labels: HomeLabels; locale: string }) {
  const profile = useProfile();
  const games = useGames();
  // Wait for the profile so the daily is asked for in the player's language.
  const settled = profile.data !== undefined || profile.isError;
  const list = settled ? games.data?.games : undefined;
  const language = profile.data?.language;
  const name = profile.data?.nickname ?? profile.data?.handle;

  return (
    <div className="flex flex-col gap-4 pb-4">
      <header className="flex items-center gap-3">
        <Link href="/profile" aria-label={labels.profileLink} className="rounded-full">
          <Avatar name={name ?? ''} seed={profile.data?.handle ?? ''} size="sm" />
        </Link>
        <h1 className="min-w-0 flex-1 truncate text-2xl font-bold">
          {name === undefined ? ' ' : fill(labels.greeting, { name })}
        </h1>
        <Link
          href="/settings"
          aria-label={labels.settingsLink}
          className={buttonClasses({ variant: 'ghost', className: 'px-2 text-xl' })}
        >
          <span aria-hidden="true">⚙</span>
        </Link>
      </header>

      <Wallet labels={labels} />
      <RenewalReminder labels={labels} locale={locale} />
      <DailyCard labels={labels} games={list} language={language} failed={games.isError} />
      <PracticeCard labels={labels} games={list} />
      <RoomsCard labels={labels} games={list} />
      <RecentResults labels={labels} locale={locale} />
    </div>
  );
}

/** In-app renewal reminder (General PRD §12): set by the server, shown until renewed. */
function RenewalReminder({ labels, locale }: { labels: HomeLabels; locale: string }) {
  const mine = useMySubscription();
  const reminder = mine.data?.renewalReminder;
  if (!reminder) return null;
  const date = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).format(
    new Date(reminder.periodEnd),
  );
  return (
    <Link
      href="/plans"
      data-testid="home-renewal"
      className="flex min-h-touch items-center justify-between gap-3 rounded-card border-2 border-brand bg-surface px-4 py-3"
    >
      <span className="font-medium">
        {fill(labels.renewal.title, { plan: labels.plan[reminder.planId], date })}
      </span>
      <span className="font-semibold text-brand">{labels.renewal.renew}</span>
    </Link>
  );
}

/** Plan badge and the gem balance (taps through to the shop). */
function Wallet({ labels }: { labels: HomeLabels }) {
  const entitlements = useEntitlements();
  const balance = useGemBalance();
  const plan: PlanId | undefined = entitlements.data?.plan;
  return (
    <div className="flex items-center justify-between gap-2">
      {plan === undefined ? (
        <span className="min-h-touch" />
      ) : (
        <Link
          href="/plans"
          aria-label={fill(labels.planLabel, { plan: labels.plan[plan] })}
          className="inline-flex min-h-touch items-center"
        >
          <Chip>{labels.plan[plan]}</Chip>
        </Link>
      )}
      <Link
        href="/shop"
        data-testid="gems"
        aria-label={fill(labels.gemsLink, { count: balance.data?.total ?? '…' })}
        className="inline-flex min-h-touch items-center gap-2 text-sm"
      >
        <span className="font-medium">{labels.gems}</span>
        <Chip>{balance.data?.total ?? '…'}</Chip>
      </Link>
    </div>
  );
}

function DailyCard({
  labels,
  games,
  language,
  failed,
}: {
  labels: HomeLabels;
  games: readonly GameSummary[] | undefined;
  language: string | undefined;
  failed: boolean;
}) {
  const t = labels.daily;
  const game = games ? pickGame(games, 'daily') : undefined;
  const lang = game ? pickLanguage(game, language) : undefined;
  const today = useTodayChallenge(game?.id, lang);
  const active = useActiveSessions();
  const recent = useRecentResults();
  const stats = useStats(game?.id);

  const streak = stats.data ? <Chip>{fill(t.streak, { n: stats.data.currentStreak })}</Chip> : null;
  const frame = (body: ReactNode) => (
    <Card title={t.title} labelledBy="home-daily" aside={streak}>
      {body}
    </Card>
  );

  // A server answer (no puzzle yet, game not offered) is final; anything else can be retried.
  if (today.error instanceof ApiError) return frame(<p>{t.unavailable}</p>);
  if (failed || today.isError || active.isError) {
    return frame(
      <Problem
        labels={labels}
        retry={() => {
          invalidateProgress(game?.id);
          void queryClient.refetchQueries({ queryKey: ['games'] });
        }}
      />,
    );
  }
  if (games !== undefined && game === undefined) return frame(<p>{t.unavailable}</p>);
  if (!game || !today.data || !active.data) return frame(<Pending label={labels.loading} />);

  // `recent` only refines a finished card; it never holds the card back.
  const card = dailyCard(today.data, active.data, recent.data ?? [], game.id);
  if (card.kind === 'done') {
    const o = card.outcome;
    const outcome =
      o === undefined
        ? t.done
        : o.status === 'won'
          ? fill(t.doneWon, { n: o.attemptsUsed, max: o.maxAttempts })
          : o.status === 'expired'
            ? t.doneExpired
            : t.doneLost;
    return frame(
      <>
        <p className="font-medium" data-testid="daily-outcome">
          {outcome}
        </p>
        <p className="flex items-center gap-2 text-ink-muted">
          <span>{t.nextPuzzle}</span>
          <Countdown
            target={card.nextResetAt}
            label={t.nextPuzzle}
            className="font-mono font-medium text-ink"
            onElapsed={() => {
              invalidateProgress(game.id);
            }}
          />
        </p>
      </>,
    );
  }
  return frame(
    <>
      {card.kind === 'continue' && (
        <p className="text-ink-muted">
          {fill(t.progress, { n: card.attemptsUsed, max: card.maxAttempts })}
        </p>
      )}
      <Link href="/play/daily" className={buttonClasses({ variant: 'primary' })}>
        {card.kind === 'continue' ? t.continue : t.play}
      </Link>
    </>,
  );
}

function PracticeCard({
  labels,
  games,
}: {
  labels: HomeLabels;
  games: readonly GameSummary[] | undefined;
}) {
  const t = labels.practice;
  const game = games ? pickGame(games, 'practice') : undefined;
  const entitlements = useEntitlements();
  const active = useActiveSessions();
  if (games !== undefined && game === undefined) return null;

  const card = game
    ? practiceCard(entitlements.data?.usage['practice.daily_limit'], active.data ?? [], game.id)
    : ({ kind: 'start' } as const);
  const aside =
    card.kind === 'left' ? (
      <Chip>{fill(t.left, { n: card.left })}</Chip>
    ) : card.kind === 'unlimited' ? (
      <Chip>{t.unlimited}</Chip>
    ) : null;

  return (
    <Card title={t.title} labelledBy="home-practice" aside={aside}>
      {card.kind === 'limit' ? (
        <>
          <p>{t.limit}</p>
          <p className="flex items-center gap-2 text-ink-muted">
            <span>{t.resetsIn}</span>
            <Countdown
              target={card.resetsAt}
              label={t.resetsIn}
              className="font-mono font-medium text-ink"
              onElapsed={() => {
                invalidateProgress(game?.id);
              }}
            />
          </p>
          <Link href="/plans" className={linkClasses}>
            {t.seePlans}
          </Link>
        </>
      ) : (
        <>
          <p className="text-ink-muted">
            {card.kind === 'continue'
              ? fill(labels.daily.progress, { n: card.attemptsUsed, max: card.maxAttempts })
              : t.body}
          </p>
          <Link href="/play/practice" className={buttonClasses({ variant: 'secondary' })}>
            {card.kind === 'continue' ? t.continue : t.start}
          </Link>
        </>
      )}
    </Card>
  );
}

/** Head-to-head with a friend, when a game offers it (server catalogue). */
function RoomsCard({
  labels,
  games,
}: {
  labels: HomeLabels;
  games: readonly GameSummary[] | undefined;
}) {
  const t = labels.rooms;
  if (games === undefined || pickMatchGame(games) === undefined) return null;
  return (
    <Card title={t.title} labelledBy="home-rooms">
      <p className="text-ink-muted">{t.body}</p>
      <Link href="/rooms" className={buttonClasses({ variant: 'secondary' })}>
        {t.open}
      </Link>
    </Card>
  );
}

function RecentResults({ labels, locale }: { labels: HomeLabels; locale: string }) {
  const t = labels.recent;
  const recent = useRecentResults();
  let body: ReactNode;
  if (recent.isError) {
    body = (
      <Problem
        labels={labels}
        retry={() => {
          void recent.refetch();
        }}
      />
    );
  } else if (!recent.data) {
    body = <Pending label={labels.loading} />;
  } else if (recent.data.length === 0) {
    body = <p className="text-ink-muted">{t.empty}</p>;
  } else {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    body = (
      <ul className="flex flex-col divide-y divide-line" data-testid="recent-results">
        {recent.data.map((r) => {
          const line = recentLine(r, t, locale, zone);
          return (
            <li key={r.id} className="flex min-h-touch items-center justify-between gap-2 py-2">
              <span>{line.title}</span>
              <span className={line.won ? 'font-medium' : 'text-ink-muted'}>
                <span aria-hidden="true">{line.won ? '✓ ' : ''}</span>
                {line.outcome}
              </span>
            </li>
          );
        })}
      </ul>
    );
  }
  return (
    <Card title={t.title} labelledBy="home-recent">
      {body}
    </Card>
  );
}
