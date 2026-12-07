import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AppPage, messagesFor } from '../../../components/app-page';
import { placeholderParams } from '../../../components/stub-page';
import { PublicProfileScreen, type ProfileScreenLabels } from '../../../profile/profile-screen';

// Static export: prebuilt once as `_`; the host rewrites real URLs here (path-segment.ts).
export const dynamicParams = false;
export const generateStaticParams = placeholderParams('handle');

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('publicProfile') };
}

export default async function PublicProfilePage() {
  const labels: ProfileScreenLabels = {
    title: (await getTranslations('pages'))('publicProfile'),
    profile: await messagesFor<ProfileScreenLabels['profile']>('profile'),
  };
  return (
    <AppPage auth>
      <PublicProfileScreen labels={labels} />
    </AppPage>
  );
}
