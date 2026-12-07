import { Tile, type TileState } from '@wordplay/ui';
import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { PlayCta } from '../components/play-cta';
import { SiteFooter } from '../components/site-footer';
import { TrackView } from '../components/track-view';

const DEMO: { letter: string; state: TileState }[] = [
  { letter: 'W', state: 'correct' },
  { letter: 'O', state: 'absent' },
  { letter: 'R', state: 'present' },
  { letter: 'D', state: 'absent' },
  { letter: 'S', state: 'correct' },
];

/**
 * Landing (MiniPay PRD §4): static HTML with no wallet code in its bundle (MINI-002,
 * enforced by scripts/check-bundle.ts). Plans are linked, not fetched, to keep it static.
 */
export default async function Landing() {
  const t = await getTranslations('landing');
  return (
    <div className="mx-auto flex min-h-dvh max-w-md flex-col px-4 pt-10">
      <main className="flex flex-col gap-8">
        <header className="flex flex-col items-center gap-4 text-center">
          <div
            aria-hidden="true"
            className="grid w-64 grid-cols-5 gap-1.5 [container-type:inline-size]"
          >
            {DEMO.map(({ letter, state }, i) => (
              <Tile key={i} letter={letter} state={state} />
            ))}
          </div>
          <h1 className="text-3xl font-extrabold tracking-tight">Wordplay</h1>
          <p className="text-lg text-ink-muted">{t('tagline')}</p>
          <PlayCta label={t('play')} />
        </header>

        <section aria-labelledby="how" className="rounded-card bg-surface p-5 shadow-sm">
          <h2 id="how" className="mb-3 text-xl font-bold">
            {t('howTitle')}
          </h2>
          <ol className="list-decimal space-y-2 pl-5">
            <li>{t('how1')}</li>
            <li>{t('how2')}</li>
            <li>{t('how3')}</li>
          </ol>
        </section>

        <section aria-labelledby="plans" className="rounded-card bg-surface p-5 shadow-sm">
          <h2 id="plans" className="mb-2 text-xl font-bold">
            {t('plansTitle')}
          </h2>
          <p className="text-ink-muted">{t('plansBody')}</p>
          <Link
            href="/plans"
            className="mt-2 inline-flex min-h-touch items-center font-medium text-brand underline underline-offset-4"
          >
            {t('plansLink')}
          </Link>
        </section>
      </main>
      <SiteFooter />
      <TrackView event={{ name: 'landing_viewed', props: {} }} />
    </div>
  );
}
