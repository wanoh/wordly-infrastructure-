import { getTranslations } from 'next-intl/server';
import Link from 'next/link';

export default async function NotFound() {
  const t = await getTranslations('errors');
  return (
    <main className="mx-auto flex max-w-md flex-col gap-4 px-4 pt-16">
      <h1 className="text-2xl font-bold">{t('notFoundTitle')}</h1>
      <p className="text-ink-muted">{t('notFoundBody')}</p>
      <Link
        href="/"
        className="inline-flex min-h-touch items-center font-medium text-brand underline"
      >
        {t('home')}
      </Link>
    </main>
  );
}
