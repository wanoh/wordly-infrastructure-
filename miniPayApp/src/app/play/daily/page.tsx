import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { messagesFor } from '../../../components/app-page';
import { GamePage } from '../../../components/game-page';
import { GameScreen, type GameLabels } from '../../../game/game-screen';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('daily') };
}

export default async function DailyPage() {
  return (
    <GamePage>
      <GameScreen mode="daily" labels={await messagesFor<GameLabels>('game')} />
    </GamePage>
  );
}
