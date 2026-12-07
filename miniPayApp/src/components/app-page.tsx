import { getMessages } from 'next-intl/server';
import type { ReactNode } from 'react';
import { RequireAuth, type AuthLabels } from '../auth/gate';
import { SiteFooter } from './site-footer';

/** Page frame: one column, footer, and the sign-in gate for player-only routes. */
export async function AppPage({ auth = false, children }: { auth?: boolean; children: ReactNode }) {
  // Labels go to the client gate as plain strings (no client i18n runtime).
  const labels = auth ? ((await getMessages())['auth'] as AuthLabels) : undefined;
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-4 pt-10">
      <main>{labels ? <RequireAuth labels={labels}>{children}</RequireAuth> : children}</main>
      <SiteFooter />
    </div>
  );
}

/** Message namespace `key` as a typed plain object, for client components. */
export async function messagesFor<T>(key: string): Promise<T> {
  return (await getMessages())[key] as T;
}
