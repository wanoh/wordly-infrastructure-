import type { Metadata } from 'next';
import { UiShowcase } from './showcase';

export const metadata: Metadata = { title: 'UI showcase', robots: { index: false } };

/** Dev/staging only: `page.dev.tsx` is not a page in production builds (next.config.ts). */
export default function Page() {
  return <UiShowcase />;
}
