import { useSyncExternalStore } from 'react';
import type { AuthState } from './state';

/**
 * Auth state shared by every screen. Plain module state with `useSyncExternalStore`, so the
 * gate can render before the wallet runtime has loaded (it loads after first paint).
 */
const IDLE: AuthState = { status: 'idle' };
let state: AuthState = IDLE;
const listeners = new Set<() => void>();

export const authStore = {
  get: (): AuthState => state,
  set: (next: AuthState): void => {
    state = next;
    for (const listener of listeners) listener();
  },
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export function useAuthState(): AuthState {
  return useSyncExternalStore(authStore.subscribe, authStore.get, () => IDLE);
}

export interface AuthControls {
  retry(): void;
  confirmProof(): void;
  reauthenticate(): void;
  /** Revoke the session on the server, then show the signed-out screen. */
  signOut(): Promise<void>;
}

let controls: AuthControls | undefined;

export function setAuthControls(next: AuthControls): void {
  controls = next;
}

export function getAuthControls(): AuthControls | undefined {
  return controls;
}
