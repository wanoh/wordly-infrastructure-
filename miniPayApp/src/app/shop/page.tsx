import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { AppPage, messagesFor } from '../../components/app-page';
import { ShopScreen, type ShopLabels } from '../../shop/shop-screen';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('shop') };
}

export default async function ShopPage() {
  return (
    <AppPage auth>
      <ShopScreen labels={await messagesFor<ShopLabels>('shop')} />
    </AppPage>
  );
}
