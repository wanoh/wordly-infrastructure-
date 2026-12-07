import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { AuthBoot } from '../auth/boot';
import { ErrorReporter } from '../components/error-reporter';
import { publicEnv } from '../config/public-env';
import { PALETTE_BOOT_SCRIPT } from '../settings/palette';
import './globals.css';

// One self-hosted variable font, swap, latin subset (MiniPay PRD §9). Downloaded at build
// time by next/font, so no third-party origin is contacted at runtime.
const font = Inter({ subsets: ['latin'], display: 'swap', variable: '--font-app' });

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('meta');
  return {
    title: { default: t('title'), template: `%s · ${t('title')}` },
    description: t('description'),
    // Staging builds must never be indexed.
    robots: publicEnv().NEXT_PUBLIC_DEPLOY_ENV === 'production' ? undefined : { index: false },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: '#f7f7f4',
  colorScheme: 'light',
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  publicEnv(); // fail the build on invalid configuration
  const locale = await getLocale();
  return (
    // The palette script may set data-palette on <html> before React hydrates.
    <html lang={locale} className={font.variable} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: PALETTE_BOOT_SCRIPT }} />
      </head>
      <body>
        {/*
          No NextIntlClientProvider: it would put the ICU formatter (~12 KB gzipped) in every
          page's bundle. Server components translate; client components get strings as props.
        */}
        <ErrorReporter />
        {/* Wallet auto-connect starts after first paint on every page (MINI-003). */}
        <AuthBoot />
        {children}
      </body>
    </html>
  );
}
