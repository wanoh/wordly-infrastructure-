import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type messages from '../../../../messages/en.json';
import { AppPage, messagesFor } from '../../../components/app-page';
import { placeholderParams } from '../../../components/stub-page';
import { InviteScreen } from '../../../rooms/invite-screen';

// Static export: prebuilt once as `_`; the host rewrites real URLs here (path-segment.ts).
export const dynamicParams = false;
export const generateStaticParams = placeholderParams('token');

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('joinInvite') };
}

export default async function InvitePage() {
  const invite = await messagesFor<(typeof messages)['invite']>('invite');
  const rooms = await messagesFor<(typeof messages)['rooms']>('rooms');
  return (
    <AppPage auth>
      <InviteScreen kind="token" labels={{ ...invite, problems: rooms.problems }} />
    </AppPage>
  );
}
