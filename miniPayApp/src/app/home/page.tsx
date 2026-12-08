import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { AppPage, messagesFor } from '../../components/app-page';
import { HomeScreen, type HomeLabels } from '../../home/home-screen';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('home') };
}

export default async function HomePage() {
  return (
    <AppPage auth>
      <HomeScreen labels={await messagesFor<HomeLabels>('home')} locale={await getLocale()} />
    </AppPage>
  );
}
