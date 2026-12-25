'use client';

import { Avatar, Button, buttonClasses, fill, Sheet, ToastProvider, useToast } from '@wordplay/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import type messages from '../../messages/en.json';
import { useAuthState } from '../auth/store';
import { useGames } from '../data/games';
import { shareResult } from '../game/share';
import { inviteUrl, isRoomCode, normalizeRoomCode } from './invite';
import { lobbyView, type LobbyView } from './lobby-state';
import { pickMatchGame } from './match-game';
import { useLobby, type RoomsProblem } from './use-lobby';

export type RoomsLabels = (typeof messages)['rooms'];

/** `/rooms` (MiniPay PRD §4): create a room, enter a code, or the lobby of my live room. */
export function RoomsScreen({ labels }: { labels: RoomsLabels }) {
  return (
    <ToastProvider>
      <Rooms labels={labels} />
    </ToastProvider>
  );
}

function Rooms({ labels }: { labels: RoomsLabels }) {
  const auth = useAuthState();
  const myHandle = auth.status === 'authenticated' ? auth.player.handle : undefined;
  const lobby = useLobby(myHandle);
  const view = lobbyView(lobby.state, myHandle);

  return (
    <div className="flex flex-col gap-4 pb-4">
      <header className="flex items-center gap-2">
        <Link
          href="/home"
          className={buttonClasses({ variant: 'ghost', className: 'px-2' })}
          aria-label={labels.back}
        >
          <span aria-hidden="true">←</span>
        </Link>
        <h1 className="text-2xl font-bold">{labels.title}</h1>
      </header>

      {lobby.problem !== null && lobby.phase !== 'error' && (
        <Problem labels={labels} problem={lobby.problem} />
      )}

      {lobby.phase === 'loading' && (
        <p role="status" className="text-ink-muted">
          {labels.loading}
        </p>
      )}
      {lobby.phase === 'error' && (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p>{labels.problems[lobby.problem ?? 'unknown']}</p>
          <Button
            variant="secondary"
            onClick={() => {
              void lobby.retry();
            }}
          >
            {labels.retry}
          </Button>
        </div>
      )}
      {lobby.phase === 'no_room' && (
        <NoRoom
          labels={labels}
          busy={lobby.busy}
          create={lobby.create}
          joinByCode={lobby.joinByCode}
        />
      )}
      {lobby.phase === 'ended' && (
        <div className="flex flex-col items-start gap-3 rounded-card bg-surface p-5">
          <p>
            {lobby.state.room?.status === 'expired' ? labels.ended.expired : labels.ended.closed}
          </p>
          <Button variant="primary" onClick={lobby.dismissEnded}>
            {labels.ended.newRoom}
          </Button>
        </div>
      )}
      {lobby.phase === 'lobby' && view !== null && (
        <Lobby labels={labels} view={view} lobby={lobby} code={lobby.state.room?.code} />
      )}
    </div>
  );
}

function Problem({ labels, problem }: { labels: RoomsLabels; problem: RoomsProblem }) {
  return (
    <p role="alert" className="rounded-card border border-line p-3" data-testid="rooms-problem">
      {labels.problems[problem]}
    </p>
  );
}

function NoRoom({
  labels,
  busy,
  create,
  joinByCode,
}: {
  labels: RoomsLabels;
  busy: boolean;
  create: (gameId: string) => Promise<void>;
  joinByCode: (code: string) => Promise<void>;
}) {
  const games = useGames();
  const game = games.data ? pickMatchGame(games.data.games) : undefined;
  const [code, setCode] = useState('');
  const [invalid, setInvalid] = useState(false);

  const submit = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    const normalized = normalizeRoomCode(code);
    if (!isRoomCode(normalized)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    void joinByCode(normalized);
  };

  return (
    <>
      <section
        aria-labelledby="rooms-create"
        className="flex flex-col gap-3 rounded-card bg-surface p-5 shadow-sm"
      >
        <h2 id="rooms-create" className="text-lg font-bold">
          {labels.create.title}
        </h2>
        <p className="text-ink-muted">{labels.create.body}</p>
        {games.data !== undefined && game === undefined ? (
          <p>{labels.create.unavailable}</p>
        ) : (
          <Button
            variant="primary"
            loading={busy}
            disabled={game === undefined}
            onClick={() => {
              if (game) void create(game.id);
            }}
            data-testid="create-room"
          >
            {labels.create.button}
          </Button>
        )}
      </section>

      <section
        aria-labelledby="rooms-join"
        className="flex flex-col gap-3 rounded-card bg-surface p-5 shadow-sm"
      >
        <h2 id="rooms-join" className="text-lg font-bold">
          {labels.join.title}
        </h2>
        <form onSubmit={submit} className="flex flex-col gap-2" noValidate>
          <label htmlFor="room-code" className="font-medium">
            {labels.join.label}
          </label>
          <div className="flex gap-2">
            <input
              id="room-code"
              value={code}
              onChange={(e) => {
                setCode(e.target.value);
              }}
              placeholder={labels.join.placeholder}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              maxLength={8}
              aria-invalid={invalid}
              aria-describedby={invalid ? 'room-code-error' : undefined}
              className="min-h-touch min-w-0 flex-1 rounded-card border border-line bg-surface px-3 font-mono text-lg tracking-widest uppercase"
            />
            <Button type="submit" variant="secondary" loading={busy}>
              {labels.join.button}
            </Button>
          </div>
          {invalid && (
            <p id="room-code-error" className="text-sm text-danger">
              {labels.join.invalid}
            </p>
          )}
        </form>
      </section>
    </>
  );
}

function Lobby({
  labels,
  view,
  lobby,
  code,
}: {
  labels: RoomsLabels;
  view: LobbyView;
  lobby: ReturnType<typeof useLobby>;
  code: string | undefined;
}) {
  const t = labels.lobby;
  const [shareOpen, setShareOpen] = useState(false);
  const me = view.me;
  const inviteToken = lobby.state.room?.inviteToken;

  return (
    <>
      {lobby.status !== 'online' && (
        <p role="status" className="text-sm text-ink-muted" data-testid="connection-status">
          {lobby.status === 'reconnecting'
            ? labels.connection.reconnecting
            : labels.connection.connecting}
        </p>
      )}

      <section className="flex flex-col gap-3 rounded-card bg-surface p-5 shadow-sm">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm text-ink-muted">{t.code}</p>
            <p className="font-mono text-2xl font-bold tracking-widest" data-testid="room-code">
              {code ?? '—'}
            </p>
          </div>
          {inviteToken !== undefined && (
            <Button
              variant="secondary"
              onClick={() => {
                setShareOpen(true);
              }}
              data-testid="invite"
            >
              {t.invite}
            </Button>
          )}
        </div>

        <ul className="flex flex-col gap-2" data-testid="members">
          {view.members.map((m) => (
            <li key={m.handle} className="flex min-h-touch items-center gap-3">
              <span className="relative">
                <Avatar name={m.nickname ?? m.handle} seed={m.handle} size="sm" />
                <span
                  className={`absolute -right-0.5 -bottom-0.5 size-3 rounded-full border-2 border-surface ${m.online ? 'bg-brand' : 'bg-line'}`}
                  aria-hidden="true"
                />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium">
                  {m.nickname ?? m.handle}
                  {m.isMe && <span className="text-ink-muted"> ({t.you})</span>}
                </span>
                <span className="block text-sm text-ink-muted">
                  {m.role === 'host' ? `${t.host} · ` : ''}
                  {m.online ? t.online : t.offline}
                </span>
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-sm ${m.ready ? 'border-brand text-brand' : 'border-line text-ink-muted'}`}
                data-testid="member-ready"
              >
                {m.ready ? t.ready : t.notReady}
              </span>
            </li>
          ))}
          {Array.from({ length: view.openSeats }, (_, i) => (
            <li key={`open-${String(i)}`} className="flex min-h-touch items-center text-ink-muted">
              {t.openSeat}
            </li>
          ))}
        </ul>
      </section>

      {view.matchId !== null ? (
        <div className="flex flex-col gap-2">
          <p>{t.inMatch}</p>
          <Link href={`/match/${view.matchId}`} className={buttonClasses({ variant: 'primary' })}>
            {t.backToMatch}
          </Link>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {me !== undefined && (
            <Button
              variant={me.ready ? 'secondary' : 'primary'}
              loading={lobby.busy}
              onClick={() => {
                void lobby.setReady(!me.ready);
              }}
              data-testid="ready-toggle"
            >
              {me.ready ? t.unreadyButton : t.readyButton}
            </Button>
          )}
          {view.isHost && (
            <Button
              variant="primary"
              disabled={view.startBlocker !== null}
              loading={lobby.busy}
              onClick={() => {
                void lobby.start();
              }}
              data-testid="start-match"
            >
              {t.start}
            </Button>
          )}
          {view.startBlocker !== null && (
            <p className="text-sm text-ink-muted" data-testid="start-hint">
              {t.hint[view.startBlocker]}
            </p>
          )}
        </div>
      )}

      {view.matchId === null && (
        <div className="flex flex-wrap gap-2">
          <Button
            variant="ghost"
            onClick={() => {
              void lobby.leave();
            }}
            data-testid="leave-room"
          >
            {t.leave}
          </Button>
          {view.isHost && (
            <Button
              variant="danger"
              onClick={() => {
                void lobby.close();
              }}
              data-testid="close-room"
            >
              {t.close}
            </Button>
          )}
        </div>
      )}

      {inviteToken !== undefined && code !== undefined && (
        <ShareSheet
          labels={labels}
          open={shareOpen}
          onClose={() => {
            setShareOpen(false);
          }}
          code={code}
          inviteToken={inviteToken}
        />
      )}
    </>
  );
}

function ShareSheet({
  labels,
  open,
  onClose,
  code,
  inviteToken,
}: {
  labels: RoomsLabels;
  open: boolean;
  onClose: () => void;
  code: string;
  inviteToken: string;
}) {
  const t = labels.share;
  const toast = useToast();
  const [url, setUrl] = useState('');
  // The app's own origin is only known in the browser (static export).
  useEffect(() => {
    setUrl(
      inviteUrl(window.location.origin, inviteToken, process.env.NEXT_PUBLIC_INVITE_URL_TEMPLATE),
    );
  }, [inviteToken]);

  const share = async () => {
    const outcome = await shareResult(fill(t.text, { code, url }));
    if (outcome === 'clipboard') toast.show(t.copied);
    if (outcome === 'failed') toast.show(t.failed, { tone: 'error' });
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.show(t.copied);
    } catch {
      toast.show(t.failed, { tone: 'error' });
    }
  };

  return (
    <Sheet open={open} onClose={onClose} title={t.title} closeLabel={t.close}>
      <div className="flex flex-col gap-4">
        <p className="text-ink-muted">{t.body}</p>
        <p
          className="text-center font-mono text-4xl font-bold tracking-widest"
          data-testid="share-code"
        >
          {code}
        </p>
        <div className="flex flex-col gap-1">
          <p className="text-sm text-ink-muted">{t.link}</p>
          <p className="font-mono text-sm break-all" data-testid="invite-url">
            {url}
          </p>
        </div>
        <Button
          variant="primary"
          block
          onClick={() => {
            void share();
          }}
        >
          {t.share}
        </Button>
        <Button
          variant="secondary"
          block
          onClick={() => {
            void copy();
          }}
        >
          {t.copy}
        </Button>
      </div>
    </Sheet>
  );
}
