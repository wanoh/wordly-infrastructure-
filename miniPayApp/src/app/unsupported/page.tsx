import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { SiteFooter } from '../../components/site-footer';
import { publicEnv } from '../../config/public-env';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('unsupported');
  return { title: t('title') };
}

/** Outside MiniPay (MINI-001). Plain links: MiniPay guidance is no `target="_blank"`. */
export default async function Unsupported() {
  const t = await getTranslations('unsupported');
  const env = publicEnv();
  const button =
    'inline-flex min-h-touch w-full items-center justify-center rounded-control px-6 font-semibold';
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-4 pt-10">
      <main className="flex flex-col gap-4">
        <h1 className="text-2xl font-bold">{t('title')}</h1>
        <p>{t('body')}</p>
        <a
          className={`${button} bg-brand text-on-brand`}
          href={env.NEXT_PUBLIC_MINIPAY_DOWNLOAD_URL}
          rel="noopener"
        >
          {t('getMiniPay')}
        </a>
        <p className="mt-4 text-ink-muted">{t('webAlternative')}</p>
        <a
          className={`${button} border border-line bg-surface`}
          href={env.NEXT_PUBLIC_WEBAPP_URL}
          rel="noopener"
        >
          {t('openWebApp')}
        </a>
      </main>
      <SiteFooter />
    </div>
  );
}
