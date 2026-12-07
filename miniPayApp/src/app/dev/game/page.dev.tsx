import type { Metadata } from 'next';
import { GameShowcase } from './showcase';

export const metadata: Metadata = { title: 'Game layout', robots: { index: false } };

/** Dev/staging only: `page.dev.tsx` is not a page in production builds (next.config.ts). */
export default function Page() {
  return <GameShowcase />;
}
