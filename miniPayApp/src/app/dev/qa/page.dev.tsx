import type { Metadata } from 'next';
import { AppPage } from '../../../components/app-page';
import { QaScreen } from '../../../qa/qa-screen';

export const metadata: Metadata = { title: 'Device QA', robots: { index: false } };

/** Dev/staging only: `page.dev.tsx` is not a page in production builds (next.config.ts). */
export default function Page() {
  return (
    <AppPage>
      <QaScreen />
    </AppPage>
  );
}
