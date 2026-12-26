import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { AppPage, messagesFor } from '../../components/app-page';
import { PlansScreen } from '../../plans/plans-screen';
import type { PlansLabels } from '../../plans/model';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('plans') };
}

/** Public (MiniPay PRD §4): the comparison shows before sign-in; buying needs a session. */
export default async function PlansPage() {
  return (
    <AppPage>
      <PlansScreen labels={await messagesFor<PlansLabels>('plans')} locale={await getLocale()} />
    </AppPage>
  );
}
