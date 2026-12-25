import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AppPage, messagesFor } from '../../components/app-page';
import { RoomsScreen, type RoomsLabels } from '../../rooms/rooms-screen';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('rooms') };
}

export default async function RoomsPage() {
  return (
    <AppPage auth>
      <RoomsScreen labels={await messagesFor<RoomsLabels>('rooms')} />
    </AppPage>
  );
}
