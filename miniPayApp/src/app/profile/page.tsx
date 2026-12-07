import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AppPage, messagesFor } from '../../components/app-page';
import { OwnProfileScreen, type ProfileScreenLabels } from '../../profile/profile-screen';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('profile') };
}

export default async function ProfilePage() {
  const labels: ProfileScreenLabels = {
    title: (await getTranslations('pages'))('profile'),
    profile: await messagesFor<ProfileScreenLabels['profile']>('profile'),
  };
  return (
    <AppPage auth>
      <OwnProfileScreen labels={labels} />
    </AppPage>
  );
}
