'use client';

import { PlayClient, type PlayEvent } from '@wordplay/api-client';
import { SOCKET_NAMESPACE } from '@wordplay/schemas';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { io, type Socket } from 'socket.io-client';
import { authStore, getAuthControls } from '../auth/store';

/**
 * One Socket.IO connection for the whole app (MiniPay PRD §5 "Socket reconnect"), shared by
 * the lobby and the match screen across client-side navigations. WebSocket transport only
 * (the backend has no long-polling). Socket.IO reconnects with exponential backoff; after
 * each reconnect `PlayClient` re-joins the room and resyncs the running match by itself.
 */
export type ConnectionStatus = 'connecting' | 'online' | 'reconnecting' | 'signed_out';

/** Backoff of Socket.IO's own reconnection: 1 s doubling to 15 s, ±50 % jitter. */
const RECONNECT = {
  reconnectionDelay: 1000,
  reconnectionDelayMax: 15_000,
  randomizationFactor: 0.5,
};

export class PlayConnection {
  readonly socket: Socket;
  readonly client: PlayClient;
  #status: ConnectionStatus = 'connecting';
  readonly #statusListeners = new Set<() => void>();
  readonly #eventListeners = new Set<(event: PlayEvent, receivedAt: number) => void>();
  #reauthRequested = false;

  constructor(apiOrigin: string) {
    this.socket = io(`${apiOrigin}${SOCKET_NAMESPACE}`, {
      transports: ['websocket'],
      withCredentials: true,
      ...RECONNECT,
    });
    this.client = new PlayClient({
      socket: this.socket,
      onEvent: (event) => {
        const receivedAt = Date.now();
        for (const listener of this.#eventListeners) listener(event, receivedAt);
      },
      onError: () => {
        // Malformed events and failed background resyncs: the next event or resync repairs.
      },
    });
    this.socket.on('connect', () => {
      this.#reauthRequested = false;
      this.#setStatus('online');
    });
    this.socket.on('disconnect', (reason) => {
      if (reason !== 'io client disconnect') this.#setStatus('reconnecting');
    });
    this.socket.on('connect_error', (err: Error & { data?: { code?: string } }) => {
      // A refused handshake (expired session) is not retried by Socket.IO: sign in again
      // silently, then connect once the auth store says so.
      if (err.data?.code === 'UNAUTHENTICATED' && !this.socket.active) {
        this.#setStatus('reconnecting');
        if (!this.#reauthRequested) {
          this.#reauthRequested = true;
          getAuthControls()?.reauthenticate();
        }
      } else {
        this.#setStatus('reconnecting');
      }
    });
    authStore.subscribe(() => {
      const { status } = authStore.get();
      if (status === 'authenticated' && !this.socket.connected && !this.socket.active) {
        this.socket.connect();
      }
      if (status === 'signed_out') {
        this.socket.disconnect();
        this.#setStatus('signed_out');
      }
    });
  }

  get status(): ConnectionStatus {
    return this.#status;
  }

  /** Back in the foreground or online again: reconnect now instead of waiting out a backoff. */
  wake(): void {
    if (!this.socket.connected && authStore.get().status === 'authenticated') this.socket.connect();
  }

  onEvent(listener: (event: PlayEvent, receivedAt: number) => void): () => void {
    this.#eventListeners.add(listener);
    return () => {
      this.#eventListeners.delete(listener);
    };
  }

  subscribeStatus = (listener: () => void): (() => void) => {
    this.#statusListeners.add(listener);
    return () => {
      this.#statusListeners.delete(listener);
    };
  };

  getStatus = (): ConnectionStatus => this.#status;

  #setStatus(status: ConnectionStatus) {
    if (status === this.#status) return;
    this.#status = status;
    for (const listener of this.#statusListeners) listener();
  }
}

let connection: PlayConnection | undefined;

/** The shared connection, opened on first use (only screens that play open it). */
export function playConnection(): PlayConnection {
  connection ??= new PlayConnection(process.env.NEXT_PUBLIC_API_ORIGIN ?? '');
  return connection;
}

const noConnection = {
  subscribe: () => () => undefined,
  get: (): ConnectionStatus => 'connecting',
};

/** The connection's status; `connecting` before a screen has opened it. */
export function useConnectionStatus(conn: PlayConnection | null): ConnectionStatus {
  return useSyncExternalStore(
    conn?.subscribeStatus ?? noConnection.subscribe,
    conn?.getStatus ?? noConnection.get,
    noConnection.get,
  );
}

/** Calls `listener` for every ordered server event while the component is mounted. */
export function usePlayEvents(
  conn: PlayConnection | null,
  listener: (event: PlayEvent, receivedAt: number) => void,
): void {
  const ref = useRef(listener);
  useEffect(() => {
    ref.current = listener;
  });
  useEffect(() => {
    if (conn === null) return undefined;
    return conn.onEvent((event, at) => {
      ref.current(event, at);
    });
  }, [conn]);
}

/**
 * MiniPay PRD §5 "App backgrounding": when the page becomes visible (or the device comes
 * back online), reconnect at once and let the screen resync.
 */
export function useOnReturn(conn: PlayConnection | null, onReturn: () => void): void {
  const ref = useRef(onReturn);
  useEffect(() => {
    ref.current = onReturn;
  });
  useEffect(() => {
    if (conn === null) return undefined;
    const handler = () => {
      if (document.visibilityState !== 'visible') return;
      conn.wake();
      ref.current();
    };
    document.addEventListener('visibilitychange', handler);
    window.addEventListener('online', handler);
    return () => {
      document.removeEventListener('visibilitychange', handler);
      window.removeEventListener('online', handler);
    };
  }, [conn]);
}
