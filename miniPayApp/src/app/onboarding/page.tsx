import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AppPage, messagesFor } from '../../components/app-page';
import type { ProfileFormLabels } from '../../profile/profile-fields';
import { OnboardingScreen, type OnboardingScreenLabels } from '../../profile/onboarding-screen';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('onboarding') };
}

export default async function OnboardingPage() {
  const labels: OnboardingScreenLabels = {
    onboarding: await messagesFor<OnboardingScreenLabels['onboarding']>('onboarding'),
    form: await messagesFor<ProfileFormLabels>('profileForm'),
  };
  return (
    <AppPage auth>
      <OnboardingScreen labels={labels} />
    </AppPage>
  );
}
