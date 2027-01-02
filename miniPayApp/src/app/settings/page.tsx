import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import type { AchievementsLabels } from '../../achievements/model';
import { AppPage, messagesFor } from '../../components/app-page';
import type { ProfileFormLabels } from '../../profile/profile-fields';
import { SettingsScreen, type SettingsScreenLabels } from '../../settings/settings-screen';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('settings') };
}

export default async function SettingsPage() {
  const labels: SettingsScreenLabels = {
    title: (await getTranslations('pages'))('settings'),
    settings: await messagesFor<SettingsScreenLabels['settings']>('settings'),
    form: await messagesFor<ProfileFormLabels>('profileForm'),
    onchain: (await messagesFor<AchievementsLabels>('achievements')).onchain,
  };
  return (
    <AppPage auth>
      <SettingsScreen labels={labels} locale={await getLocale()} />
    </AppPage>
  );
}
