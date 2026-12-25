import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { CheckoutScreen, type CheckoutLabels } from '../../../checkout/checkout-screen';
import { AppPage, messagesFor } from '../../../components/app-page';
import { placeholderParams } from '../../../components/stub-page';

// Static export: prebuilt once as `_`; the host rewrites real URLs here (path-segment.ts).
export const dynamicParams = false;
export const generateStaticParams = placeholderParams('orderId');

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('checkout') };
}

export default async function CheckoutPage() {
  return (
    <AppPage auth>
      <CheckoutScreen labels={await messagesFor<CheckoutLabels>('checkout')} />
    </AppPage>
  );
}
