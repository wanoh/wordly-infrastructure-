'use client';

import type { SoloMode, StatsView } from '@wordplay/schemas';
import {
  Board,
  Button,
  buttonClasses,
  Countdown,
  fill,
  Keyboard,
  keyStates,
  Sheet,
  ToastProvider,
  useReducedMotion,
  useToast,
} from '@wordplay/ui';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type messages from '../../messages/en.json';
import { track } from '../analytics/track';
import { useEntitlements, useGames } from '../data/games';
import { useProfile } from '../data/profile';
import { readPalette } from '../settings/palette';
import { resultShareText, shareResult } from './share';
import { ENDED, type GameState } from './state';
import { useGame } from './use-game';

export type GameLabels = (typeof messages)['game'];

const linkClasses =
  'inline-flex min-h-touch items-center font-medium text-brand underline underline-offset-4';

/** Daily puzzle or practice (MiniPay PRD §5): board + keyboard in one 360×640 screen. */
export function GameScreen({ mode, labels }: { mode: SoloMode; labels: GameLabels }) {
  return (
    <ToastProvider>
      <Game mode={mode} labels={labels} />
    </ToastProvider>
  );
}

/** Practice puzzles left today, or `null` for unlimited / unknown. */
function practiceLeft(usage: { used: number; limit: number | null } | undefined): number | null {
  if (usage?.limit == null) return null;
  return Math.max(0, usage.limit - usage.used);
}

function Game({ mode, labels }: { mode: SoloMode; labels: GameLabels }) {
  const toast = useToast();
  const reducedMotion = useReducedMotion();
  const games = useGames();
  const profile = useProfile();
  const entitlements = useEntitlements();
  // Wait for the profile so the language (part of the start request) is final.
  const profileSettled = profile.data !== undefined || profile.isError;
  const { state, game, onKey, retry, restart } = useGame({
    mode,
    games: profileSettled ? games.data?.games : undefined,
    language: profile.data?.language,
  });
  const [resultsOpen, setResultsOpen] = useState(false);
  const ended = ENDED.has(state.phase);

  // Refused guesses: shake (Board) + a short message.
  const noticeSeq = state.notice?.seq;
  const noticeKind = state.notice?.kind;
  useEffect(() => {
    if (noticeKind !== undefined) toast.show(labels.notices[noticeKind]);
  }, [noticeSeq, noticeKind, labels, toast]);

  // Open the results once the last row has flipped (at once on a finished puzzle).
  const wasEnded = useRef(false);
  useEffect(() => {
    if (ended && !wasEnded.current) {
      const delay = state.revealLast && !reducedMotion ? 1600 : 0;
      const timer = setTimeout(() => {
        setResultsOpen(true);
      }, delay);
      wasEnded.current = true;
      return () => {
        clearTimeout(timer);
      };
    }
    if (!ended) wasEnded.current = false;
    return undefined;
  }, [ended, state.revealLast, reducedMotion]);

  const usage = entitlements.data?.usage['practice.daily_limit'];
  const left = practiceLeft(usage);
  const title = labels.title[mode];

  let badge: string | null = null;
  if (mode === 'daily' && state.stats)
    badge = fill(labels.streak, { n: state.stats.currentStreak });
  if (mode === 'practice' && usage) {
    badge = left === null ? labels.practiceUnlimited : fill(labels.practiceLeft, { n: left });
  }

  const gamesFailed = games.isError;
  const noGame = games.data !== undefined && game === undefined;

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2">
        <Link
          href="/home"
          className={buttonClasses({ variant: 'ghost', className: 'px-2' })}
          aria-label={labels.back}
        >
          <span aria-hidden="true">←</span>
        </Link>
        <h1 className="truncate text-lg font-bold">{title}</h1>
        <div className="flex min-w-touch items-center justify-end gap-2">
          {ended ? (
            <Button
              variant="ghost"
              className="px-2"
              onClick={() => {
                setResultsOpen(true);
              }}
              data-testid="show-results"
            >
              {labels.showResults}
            </Button>
          ) : (
            badge !== null && (
              <span
                className="rounded-full border border-line px-2 py-0.5 text-sm whitespace-nowrap"
                data-testid="game-badge"
              >
                {badge}
              </span>
            )
          )}
        </div>
      </header>

      {state.phase === 'error' || gamesFailed || noGame ? (
        <GameProblem
          state={state}
          labels={labels}
          retry={() => {
            if (gamesFailed) void games.refetch();
            else void retry();
          }}
        />
      ) : state.phase === 'loading' || !state.session ? (
        <p role="status" className="flex flex-1 items-center justify-center text-ink-muted">
          {labels.loading}
        </p>
      ) : (
        <>
          <div className="relative min-h-0 flex-1" data-testid="board-area">
            <Board
              wordLength={state.session.wordLength}
              maxAttempts={state.session.maxAttempts}
              guesses={state.rows}
              current={state.current}
              shakeKey={state.shakeKey}
              revealLast={state.revealLast}
              labels={labels.board}
            />
          </div>
          <p
            role="status"
            aria-live="polite"
            className="h-5 shrink-0 text-center text-sm text-ink-muted"
          >
            {state.phase === 'submitting'
              ? labels.sending
              : state.phase === 'reconnecting'
                ? labels.reconnecting
                : ''}
          </p>
          <Keyboard
            onKey={onKey}
            keyStates={keyStates(state.rows)}
            disabled={state.phase !== 'playing'}
            physical={!resultsOpen}
            labels={labels.keyboard}
            className="shrink-0"
          />
        </>
      )}

      {state.session && ended && (
        <ResultsSheet
          open={resultsOpen}
          onClose={() => {
            setResultsOpen(false);
          }}
          mode={mode}
          state={state}
          labels={labels}
          practiceLeft={left}
          practiceResetsAt={usage?.resetsAt ?? null}
          unlimited={usage?.limit === null}
          playAgain={() => {
            setResultsOpen(false);
            restart();
          }}
        />
      )}
    </div>
  );
}

function GameProblem({
  state,
  labels,
  retry,
}: {
  state: GameState;
  labels: GameLabels;
  retry: () => void;
}) {
  const error = state.error ?? { kind: 'unavailable' as const };
  return (
    <div
      role="alert"
      className="flex flex-1 flex-col items-center justify-center gap-4 px-4 text-center"
    >
      <p className="text-lg">{labels.errors[error.kind]}</p>
      {error.kind === 'limit_reached' ? (
        <>
          {error.resetsAt !== null && (
            <p className="text-ink-muted">
              {labels.practiceResetsIn}{' '}
              <Countdown
                target={error.resetsAt}
                label={labels.practiceResetsIn}
                className="font-mono tabular-nums"
              />
            </p>
          )}
          <Link href="/plans" className={buttonClasses({})}>
            {labels.seePlans}
          </Link>
        </>
      ) : (
        <Button onClick={retry}>{labels.retry}</Button>
      )}
      <Link href="/home" className={linkClasses}>
        {labels.back}
      </Link>
    </div>
  );
}

function StatsRow({ stats, labels }: { stats: StatsView; labels: GameLabels }) {
  const winRate = stats.played === 0 ? 0 : Math.round((stats.won / stats.played) * 100);
  const items: [string, number][] = [
    [labels.stats.played, stats.played],
    [labels.stats.winRate, winRate],
    [labels.stats.streak, stats.currentStreak],
    [labels.stats.maxStreak, stats.maxStreak],
  ];
  return (
    <dl className="grid grid-cols-4 gap-2 text-center" data-testid="stats">
      {items.map(([label, value]) => (
        <div key={label} className="flex flex-col-reverse">
          <dt className="text-xs text-ink-muted">{label}</dt>
          <dd className="text-2xl font-bold tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ResultsSheet({
  open,
  onClose,
  mode,
  state,
  labels,
  practiceLeft,
  practiceResetsAt,
  unlimited,
  playAgain,
}: {
  open: boolean;
  onClose: () => void;
  mode: SoloMode;
  state: GameState;
  labels: GameLabels;
  practiceLeft: number | null;
  practiceResetsAt: string | null;
  unlimited: boolean;
  playAgain: () => void;
}) {
  const toast = useToast();
  const [dayOver, setDayOver] = useState(false);
  const session = state.session;
  if (!session) return null;
  const outcome = state.phase === 'won' ? 'won' : state.phase === 'expired' ? 'expired' : 'lost';
  const canShare = outcome !== 'expired' && state.rows.length > 0;

  const share = async () => {
    const text = resultShareText({
      title: labels.shareTitle,
      puzzleLabel: mode === 'daily' ? (session.puzzleDate ?? '') : labels.practiceLabel,
      rows: state.rows,
      maxAttempts: session.maxAttempts,
      won: outcome === 'won',
      highContrast: readPalette() === 'contrast',
    });
    const result = await shareResult(text);
    if (result === 'clipboard') toast.show(labels.copied, { tone: 'success' });
    if (result === 'failed') toast.show(labels.shareFailed, { tone: 'error' });
    if (result === 'share_sheet' || result === 'clipboard') {
      track({ name: 'result_shared', props: { mode, method: result } });
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title={labels.outcome[outcome]} closeLabel={labels.close}>
      <div className="flex flex-col gap-5" data-testid="results">
        <div className="flex flex-col gap-1">
          {outcome === 'won' && (
            <p>{fill(labels.solvedIn, { n: state.rows.length, max: session.maxAttempts })}</p>
          )}
          {outcome === 'expired' && <p>{labels.expiredBody}</p>}
          {session.answer !== undefined && outcome !== 'won' && (
            <p data-testid="answer">{fill(labels.answerWas, { answer: session.answer })}</p>
          )}
        </div>

        {mode === 'daily' && state.stats && <StatsRow stats={state.stats} labels={labels} />}

        {canShare && (
          <Button block onClick={() => void share()} data-testid="share">
            {labels.share}
          </Button>
        )}

        {mode === 'daily' &&
          (outcome === 'expired' || dayOver ? (
            <div className="flex flex-col gap-2">
              {dayOver && <p>{labels.newPuzzleReady}</p>}
              <Button block variant="secondary" onClick={playAgain}>
                {labels.playToday}
              </Button>
            </div>
          ) : (
            session.expiresAt !== undefined && (
              <p className="text-center text-ink-muted">
                {labels.nextPuzzle}{' '}
                <Countdown
                  target={session.expiresAt}
                  label={labels.nextPuzzle}
                  onElapsed={() => {
                    setDayOver(true);
                  }}
                  className="font-mono font-semibold text-ink tabular-nums"
                />
              </p>
            )
          ))}

        {mode === 'practice' &&
          (unlimited || (practiceLeft !== null && practiceLeft > 0) ? (
            <Button block variant="secondary" onClick={playAgain} data-testid="play-again">
              {labels.playAgain}
              {practiceLeft !== null && ` (${fill(labels.practiceLeft, { n: practiceLeft })})`}
            </Button>
          ) : (
            <div className="flex flex-col items-center gap-2 text-center">
              <p>{labels.errors.limit_reached}</p>
              {practiceResetsAt !== null && (
                <p className="text-ink-muted">
                  {labels.practiceResetsIn}{' '}
                  <Countdown
                    target={practiceResetsAt}
                    label={labels.practiceResetsIn}
                    className="font-mono tabular-nums"
                  />
                </p>
              )}
              <Link href="/plans" className={linkClasses}>
                {labels.seePlans}
              </Link>
            </div>
          ))}
      </div>
    </Sheet>
  );
}
