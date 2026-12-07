import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { SiteFooter } from './site-footer';

/** Placeholder screen for routes whose features land in later tasks (M3-1 "routes as stubs"). */
export async function RouteStub({ title, children }: { title: string; children?: ReactNode }) {
  const t = await getTranslations('stub');
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-4 pt-10">
      <main className="flex flex-col gap-4">
        <h1 className="text-2xl font-bold">{title}</h1>
        {children}
        <p className="text-ink-muted">{t('body')}</p>
        <Link
          href="/"
          className="inline-flex min-h-touch items-center self-start font-medium text-brand underline underline-offset-4"
        >
          {t('back')}
        </Link>
      </main>
      <SiteFooter />
    </div>
  );
}
