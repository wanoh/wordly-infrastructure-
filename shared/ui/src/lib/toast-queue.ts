export type ToastTone = 'info' | 'success' | 'error';

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  durationMs: number;
}

export const MAX_TOASTS = 3;

export type ToastAction = { type: 'show'; toast: ToastItem } | { type: 'dismiss'; id: number };

/** Newest last; at most MAX_TOASTS visible (the oldest goes first). */
export function toastReducer(state: readonly ToastItem[], action: ToastAction): ToastItem[] {
  switch (action.type) {
    case 'show':
      return [...state, action.toast].slice(-MAX_TOASTS);
    case 'dismiss':
      return state.filter((t) => t.id !== action.id);
  }
}

/** Errors stay longer: they usually ask the player to do something. */
export function defaultDuration(tone: ToastTone): number {
  return tone === 'error' ? 6000 : 3500;
}
