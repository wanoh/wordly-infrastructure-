import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AppPage } from './app-page';

/** Placeholder screen for routes whose features land in later tasks (M3-1 "routes as stubs"). */
export async function RouteStub({
  title,
  auth = false,
  children,
}: {
  title: string;
  /** Signed-in players only (MiniPay PRD §4 "Gate"). */
  auth?: boolean;
  children?: ReactNode;
}) {
  const t = await getTranslations('stub');
  const content = (
    <div className="flex flex-col gap-4">
      <h1 className="text-2xl font-bold">{title}</h1>
      {children}
      <p className="text-ink-muted">{t('body')}</p>
      <Link
        href="/"
        className="inline-flex min-h-touch items-center self-start font-medium text-brand underline underline-offset-4"
      >
        {t('back')}
      </Link>
    </div>
  );
  return <AppPage auth={auth}>{content}</AppPage>;
}
