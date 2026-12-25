import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type messages from '../../../../messages/en.json';
import { messagesFor } from '../../../components/app-page';
import { GamePage } from '../../../components/game-page';
import { placeholderParams } from '../../../components/stub-page';
import { MatchScreen } from '../../../match/match-screen';

// Static export: prebuilt once as `_`; the host rewrites real URLs here (path-segment.ts).
export const dynamicParams = false;
export const generateStaticParams = placeholderParams('id');

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations('pages'))('match') };
}

export default async function MatchPage() {
  const match = await messagesFor<(typeof messages)['match']>('match');
  const game = await messagesFor<(typeof messages)['game']>('game');
  return (
    <GamePage>
      <MatchScreen labels={{ ...match, board: game.board, keyboard: game.keyboard }} />
    </GamePage>
  );
}
