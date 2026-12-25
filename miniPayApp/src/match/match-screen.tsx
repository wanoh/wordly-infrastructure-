'use client';

import type { MatchPlayerProgress, MatchView, RoomMemberView } from '@wordplay/schemas';
import {
  Avatar,
  Board,
  Button,
  buttonClasses,
  Countdown,
  fill,
  Keyboard,
  keyStates,
  Sheet,
  ToastProvider,
  useHydrated,
  useReducedMotion,
  useToast,
} from '@wordplay/ui';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type messages from '../../messages/en.json';
import { useAuthState } from '../auth/store';
import { segmentAt } from '../lib/path-segment';
import { myResult, opponents, type MatchState } from './match-state';
import { useMatch } from './use-match';

export type MatchLabels = (typeof messages)['match'] & {
  board: (typeof messages)['game']['board'];
  keyboard: (typeof messages)['game']['keyboard'];
};

/** `/match/[id]` (MiniPay PRD §5 "Match"): own board, opponent strip, server deadline. */
export function MatchScreen({ labels }: { labels: MatchLabels }) {
  // Static export: the id is read from the real URL after hydration (path-segment.ts).
  const pathname = usePathname();
  const hydrated = useHydrated();
  const matchId = hydrated ? segmentAt(pathname, 1) : null;
  return (
    <ToastProvider>
      {matchId === null ? (
        <p role="status" className="flex flex-1 items-center justify-center text-ink-muted">
          {labels.loading}
        </p>
      ) : (
        <Match key={matchId} matchId={matchId} labels={labels} />
      )}
    </ToastProvider>
  );
}

const nameOf = (members: readonly RoomMemberView[], handle: string) =>
  members.find((m) => m.handle === handle)?.nickname ?? handle;

function Match({ matchId, labels }: { matchId: string; labels: MatchLabels }) {
  const toast = useToast();
  const router = useRouter();
  const reducedMotion = useReducedMotion();
  const auth = useAuthState();
  const myHandle = auth.status === 'authenticated' ? auth.player.handle : undefined;
  const match = useMatch(matchId);
  const { state } = match;
  const view = state.view;
  const [resultsOpen, setResultsOpen] = useState(false);

  const noticeSeq = state.notice?.seq;
  const noticeKind = state.notice?.kind;
  useEffect(() => {
    if (noticeKind !== undefined) toast.show(labels.notices[noticeKind]);
  }, [noticeSeq, noticeKind, labels, toast]);

  // Results once the match ends (after the last row has flipped).
  const finished = state.phase === 'finished';
  const wasFinished = useRef(false);
  useEffect(() => {
    if (finished && !wasFinished.current) {
      wasFinished.current = true;
      const timer = setTimeout(
        () => {
          setResultsOpen(true);
        },
        state.revealLast && !reducedMotion ? 1600 : 0,
      );
      return () => {
        clearTimeout(timer);
      };
    }
    return undefined;
  }, [finished, state.revealLast, reducedMotion]);

  const rematch = async () => {
    const ok = await match.rematch();
    if (!ok) toast.show(labels.results.rematchFailed, { tone: 'error' });
    router.push('/rooms');
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <header className="flex h-11 shrink-0 items-center justify-between gap-2">
        <Link
          href="/rooms"
          className={buttonClasses({ variant: 'ghost', className: 'px-2' })}
          aria-label={labels.back}
        >
          <span aria-hidden="true">←</span>
        </Link>
        <h1 className="truncate text-lg font-bold">{labels.title}</h1>
        <div className="flex min-w-touch items-center justify-end">
          {finished ? (
            <Button
              variant="ghost"
              className="px-2"
              onClick={() => {
                setResultsOpen(true);
              }}
              data-testid="show-results"
            >
              {labels.results.show}
            </Button>
          ) : (
            view?.status === 'active' && (
              <Countdown
                target={view.deadlineAt}
                serverOffsetMs={state.serverOffsetMs}
                label={labels.timeLeft}
                className="font-mono font-medium"
              />
            )
          )}
        </div>
      </header>

      {state.phase === 'error' ? (
        <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 px-4">
          <p className="text-center">{labels.errors[state.error ?? 'unknown']}</p>
          <Button
            variant="secondary"
            onClick={() => {
              void match.retry();
            }}
          >
            {labels.retry}
          </Button>
          <Link href="/rooms" className={buttonClasses({ variant: 'ghost' })}>
            {labels.back}
          </Link>
        </div>
      ) : view === null ? (
        <p role="status" className="flex flex-1 items-center justify-center text-ink-muted">
          {labels.loading}
        </p>
      ) : (
        <>
          <OpponentStrip
            labels={labels}
            players={opponents(view, myHandle)}
            members={match.members}
            online={match.online}
            maxAttempts={view.maxAttempts}
          />
          {state.phase === 'countdown' ? (
            <StartCountdown labels={labels} view={view} offset={state.serverOffsetMs} />
          ) : (
            <div className="relative min-h-0 flex-1" data-testid="board-area">
              <Board
                wordLength={view.wordLength}
                maxAttempts={view.maxAttempts}
                guesses={state.rows}
                current={state.current}
                shakeKey={state.shakeKey}
                revealLast={state.revealLast}
                labels={labels.board}
              />
            </div>
          )}
          <p
            role="status"
            aria-live="polite"
            className="h-5 shrink-0 text-center text-sm text-ink-muted"
            data-testid="match-status"
          >
            {statusLine(state, labels, match.status)}
          </p>
          <Keyboard
            onKey={match.onKey}
            keyStates={keyStates(state.rows)}
            disabled={state.phase !== 'playing'}
            physical={!resultsOpen}
            labels={labels.keyboard}
            className="shrink-0"
          />
        </>
      )}

      {view !== null && finished && (
        <ResultsSheet
          open={resultsOpen}
          onClose={() => {
            setResultsOpen(false);
          }}
          labels={labels}
          view={view}
          members={match.members}
          myHandle={myHandle}
          rematch={rematch}
        />
      )}
    </div>
  );
}

function statusLine(
  state: MatchState,
  labels: MatchLabels,
  connection: ReturnType<typeof useMatch>['status'],
): string {
  if (state.phase === 'submitting') return labels.sending;
  if (state.phase === 'reconnecting') return labels.reconnecting;
  if (state.phase === 'waiting') return labels.waiting;
  if (state.phase !== 'finished' && connection === 'reconnecting') return labels.reconnecting;
  return '';
}

function StartCountdown({
  labels,
  view,
  offset,
}: {
  labels: MatchLabels;
  view: MatchView;
  offset: number;
}) {
  return (
    <div
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2"
      data-testid="start-countdown"
    >
      <p className="text-lg font-medium">{labels.getReady}</p>
      <p className="flex items-center gap-2 text-ink-muted">
        <span>{labels.startsIn}</span>
        <Countdown
          target={view.startsAt}
          serverOffsetMs={offset}
          label={labels.startsIn}
          className="font-mono text-3xl font-bold text-ink"
        />
      </p>
    </div>
  );
}

/** Opponents: attempts used and status only (MiniPay PRD §5; never letters or colours). */
function OpponentStrip({
  labels,
  players,
  members,
  online,
  maxAttempts,
}: {
  labels: MatchLabels;
  players: readonly MatchPlayerProgress[];
  members: readonly RoomMemberView[];
  online: readonly string[];
  maxAttempts: number;
}) {
  return (
    <ul
      aria-label={labels.opponentsLabel}
      className="flex shrink-0 flex-col gap-1"
      data-testid="opponents"
    >
      {players.map((p) => {
        const away = p.status === 'active' && !online.includes(p.handle);
        return (
          <li
            key={p.handle}
            className="flex items-center gap-2 rounded-card bg-surface px-3 py-1.5"
          >
            <Avatar name={nameOf(members, p.handle)} seed={p.handle} size="sm" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {nameOf(members, p.handle)}
              </span>
              <span className="block text-xs text-ink-muted">
                {fill(labels.attempts, { n: p.attemptsUsed, max: maxAttempts })}
              </span>
            </span>
            <span aria-hidden="true" className="flex gap-0.5">
              {Array.from({ length: maxAttempts }, (_, i) => (
                <span
                  key={i}
                  className={`size-2 rounded-full ${i < p.attemptsUsed ? 'bg-ink' : 'bg-line'}`}
                />
              ))}
            </span>
            <span
              className="rounded-full border border-line px-2 py-0.5 text-xs whitespace-nowrap"
              data-testid="opponent-status"
            >
              {away ? labels.away : labels.status[p.status]}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function ResultsSheet({
  open,
  onClose,
  labels,
  view,
  members,
  myHandle,
  rematch,
}: {
  open: boolean;
  onClose: () => void;
  labels: MatchLabels;
  view: MatchView;
  members: readonly RoomMemberView[];
  myHandle: string | undefined;
  rematch: () => Promise<void>;
}) {
  const t = labels.results;
  const result = view.result ?? [];
  const mine = myResult(view, myHandle);
  const sharedFirst = result.filter((r) => r.rank === 1).length > 1;
  const headline =
    mine?.rank === 1 ? (sharedFirst ? t.tied : t.won) : mine === undefined ? t.title : t.lost;

  return (
    <Sheet open={open} onClose={onClose} title={t.title} closeLabel={t.close}>
      <div className="flex flex-col gap-4" data-testid="match-results">
        <div>
          <p className="text-2xl font-bold" data-testid="match-outcome">
            {headline}
          </p>
          {mine !== undefined && (
            <p className="text-ink-muted">
              {fill(t.place, { rank: mine.rank, total: result.length })}
            </p>
          )}
        </div>
        {view.answer !== undefined && (
          <p data-testid="match-answer">{fill(t.answerWas, { answer: view.answer })}</p>
        )}
        <div>
          <h3 className="mb-1 font-bold">{t.ranking}</h3>
          <ol className="flex flex-col gap-1">
            {result.map((r) => (
              <li key={r.handle} className="flex items-center gap-2">
                <span className="w-6 text-right font-mono font-bold">{r.rank}</span>
                <span className="min-w-0 flex-1 truncate">
                  {nameOf(members, r.handle)}
                  {r.handle === myHandle && ' ★'}
                </span>
                <span className="text-sm text-ink-muted">
                  {r.status === 'solved'
                    ? fill(t.solvedIn, { n: r.attempts })
                    : r.status === 'forfeited'
                      ? t.left
                      : t.notSolved}
                </span>
              </li>
            ))}
          </ol>
        </div>
        <Button
          variant="primary"
          block
          onClick={() => {
            void rematch();
          }}
          data-testid="rematch"
        >
          {t.rematch}
        </Button>
        <Link href="/rooms" className={buttonClasses({ variant: 'secondary', block: true })}>
          {t.toRoom}
        </Link>
        <Link href="/home" className={buttonClasses({ variant: 'ghost', block: true })}>
          {t.home}
        </Link>
      </div>
    </Sheet>
  );
}
