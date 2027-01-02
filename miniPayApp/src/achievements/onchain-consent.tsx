'use client';

import { Button } from '@wordplay/ui';
import { useId, useState } from 'react';
import { setOnchainConsent, useMyAchievements } from '../data/achievements';
import { dateFormat } from '../plans/model';
import { onchainStatusLine, type OnchainLabels } from './model';

/**
 * `/settings` "Publish on Celo" (MiniPay PRD §4, General PRD §13). Off by default. Turning
 * it on first shows what publishing means (public, permanent, pseudonym, wallet if
 * verified) and saves only on "Publish on Celo"; turning it off saves at once. Wordplay's
 * relayer publishes: the player signs nothing (CLAUDE.md rule 2).
 */
export function OnchainConsent({ labels: t, locale }: { labels: OnchainLabels; locale: string }) {
  const id = useId();
  const mine = useMyAchievements();
  const [explaining, setExplaining] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const onchain = mine.data?.onchain;

  async function save(granted: boolean) {
    setSaving(true);
    setFailed(false);
    try {
      await setOnchainConsent(granted);
      setExplaining(false);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  const on = onchain?.granted === true;
  return (
    <section
      id="publish-on-celo"
      aria-labelledby={`${id}-title`}
      className="flex scroll-mt-4 flex-col gap-3"
    >
      <h2 id={`${id}-title`} className="text-lg font-bold">
        {t.title}
      </h2>
      <div className="flex items-start justify-between gap-4">
        <div>
          <p id={`${id}-label`} className="font-medium">
            {t.switch}
          </p>
          <p id={`${id}-status`} className="text-sm text-ink-muted" data-testid="onchain-status">
            {onchain ? onchainStatusLine(onchain, t, dateFormat(locale)) : ''}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-status`}
          aria-expanded={on ? undefined : explaining}
          aria-controls={on ? undefined : `${id}-explain`}
          disabled={onchain === undefined || saving}
          onClick={() => {
            if (on) void save(false);
            else setExplaining((open) => !open);
          }}
          className="inline-flex min-h-touch min-w-touch shrink-0 items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
          data-testid="onchain-toggle"
        >
          <span
            aria-hidden="true"
            className={`flex h-7 w-12 items-center rounded-full p-1 transition-colors ${on ? 'justify-end bg-brand' : 'justify-start bg-line'}`}
          >
            <span className="size-5 rounded-full bg-surface shadow-sm" />
          </span>
        </button>
      </div>

      {!on && explaining && onchain && (
        <div
          id={`${id}-explain`}
          className="flex flex-col gap-3 rounded-card border border-line bg-surface p-4"
          data-testid="onchain-explain"
        >
          <h3 className="font-bold">{t.explainTitle}</h3>
          <ul className="flex list-disc flex-col gap-2 pl-5">
            <li>{t.explainPublic}</li>
            <li className="font-medium">{t.explainPermanent}</li>
            <li>{t.explainPseudonym}</li>
            <li>{onchain.includesWallet ? t.explainWallet : t.explainNoWallet}</li>
            <li>{t.explainFree}</li>
          </ul>
          <div className="flex flex-wrap gap-3">
            <Button loading={saving} onClick={() => void save(true)} data-testid="onchain-confirm">
              {t.confirm}
            </Button>
            <Button
              variant="secondary"
              disabled={saving}
              onClick={() => {
                setExplaining(false);
              }}
            >
              {t.cancel}
            </Button>
          </div>
        </div>
      )}

      {on && <p className="text-sm text-ink-muted">{t.offHint}</p>}
      {failed && (
        <p role="alert" className="text-sm font-medium text-danger">
          {t.saveError}
        </p>
      )}
    </section>
  );
}
