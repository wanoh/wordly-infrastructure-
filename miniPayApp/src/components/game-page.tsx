import { getMessages } from 'next-intl/server';
import type { ReactNode } from 'react';
import { RequireAuth, type AuthLabels } from '../auth/gate';

/** Full-height frame for game screens: no footer, so board + keyboard fit without scrolling. */
export async function GamePage({ children }: { children: ReactNode }) {
  const labels = (await getMessages())['auth'] as AuthLabels;
  return (
    <main className="mx-auto flex h-dvh max-w-md flex-col">
      <RequireAuth labels={labels}>{children}</RequireAuth>
    </main>
  );
}
