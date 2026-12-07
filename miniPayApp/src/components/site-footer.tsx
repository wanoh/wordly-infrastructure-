import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { publicEnv } from '../config/public-env';

/** In-app Terms, Privacy, Support and the operating entity (MiniPay PRD §1.12). */
export async function SiteFooter() {
  const t = await getTranslations('footer');
  const link = 'inline-flex min-h-touch items-center px-2 underline underline-offset-4';
  return (
    <footer className="mt-auto px-4 pt-8 pb-6 text-sm text-ink-muted">
      <nav aria-label="Legal" className="flex flex-wrap justify-center gap-x-2">
        <Link className={link} href="/legal/terms">
          {t('terms')}
        </Link>
        <Link className={link} href="/legal/privacy">
          {t('privacy')}
        </Link>
        <Link className={link} href="/support">
          {t('support')}
        </Link>
      </nav>
      <p className="mt-2 text-center">
        {t('operator', { operator: publicEnv().NEXT_PUBLIC_OPERATOR_NAME })}
      </p>
    </footer>
  );
}
