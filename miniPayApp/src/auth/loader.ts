import { authStore, getAuthControls } from './store';

let loading: Promise<void> | undefined;

/**
 * Loads the wallet runtime (wagmi, viem, api client) as a separate chunk and starts the
 * auth flow. Single flight; a failed load (e.g. offline) can be retried.
 */
export function loadAuthRuntime(): Promise<void> {
  loading ??= import('../wallet/runtime')
    .then((runtime) => {
      runtime.startAuth();
    })
    .catch(() => {
      loading = undefined;
      authStore.set({ status: 'error', kind: 'backend_unreachable' });
    });
  return loading;
}

/** UI actions; before the runtime exists, "retry" (re)loads it. */
export const authActions = {
  retry: (): void => {
    const controls = getAuthControls();
    if (controls) controls.retry();
    else void loadAuthRuntime();
  },
  confirmProof: (): void => {
    getAuthControls()?.confirmProof();
  },
  signOut: async (): Promise<void> => {
    await getAuthControls()?.signOut();
  },
};
