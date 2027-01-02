'use client';

import type { ProfileView } from '@wordplay/schemas';
import { Button } from '@wordplay/ui';
import Link from 'next/link';
import { useEffect, useId, useState } from 'react';
import type messages from '../../messages/en.json';
import { OnchainConsent } from '../achievements/onchain-consent';
import type { OnchainLabels } from '../achievements/model';
import { authActions } from '../auth/loader';
import { useProfile, useProfileOptions } from '../data/profile';
import { ProfileFields, type ProfileFormLabels } from '../profile/profile-fields';
import { useProfileForm } from '../profile/use-profile-form';
import { readPalette, savePalette, type Palette } from './palette';

type SettingsLabels = (typeof messages)['settings'];

export interface SettingsScreenLabels {
  title: string;
  settings: SettingsLabels;
  form: ProfileFormLabels;
  onchain: OnchainLabels;
}

const sectionTitle = 'text-lg font-bold';

/** MiniPay PRD §4 `/settings`: profile edit, display, on-chain consent, sign out. */
export function SettingsScreen({
  labels,
  locale,
}: {
  labels: SettingsScreenLabels;
  locale: string;
}) {
  const profile = useProfile();
  const options = useProfileOptions();
  const t = labels.settings;

  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-2xl font-bold">{labels.title}</h1>

      <section aria-labelledby="settings-profile" className="flex flex-col gap-4">
        <div className="flex items-baseline justify-between gap-2">
          <h2 id="settings-profile" className={sectionTitle}>
            {t.profile}
          </h2>
          <Link
            href="/profile"
            className="inline-flex min-h-touch items-center font-medium text-brand underline underline-offset-4"
          >
            {t.viewProfile}
          </Link>
        </div>
        {profile.data && options.data ? (
          <ProfileEditor
            profile={profile.data}
            languages={options.data.languages}
            labels={labels.form}
          />
        ) : profile.isError || options.isError ? (
          <div role="alert" className="flex flex-col items-start gap-3">
            <p>{t.loadError}</p>
            <Button
              variant="secondary"
              onClick={() => {
                void profile.refetch();
                void options.refetch();
              }}
            >
              {t.retry}
            </Button>
          </div>
        ) : (
          <p role="status" className="text-ink-muted">
            {t.loading}
          </p>
        )}
      </section>

      <section aria-labelledby="settings-display" className="flex flex-col gap-3">
        <h2 id="settings-display" className={sectionTitle}>
          {t.display}
        </h2>
        <PaletteToggle label={t.contrast} hint={t.contrastHint} />
      </section>

      <OnchainConsent labels={labels.onchain} locale={locale} />

      <section aria-labelledby="settings-account" className="flex flex-col gap-3">
        <h2 id="settings-account" className={sectionTitle}>
          {t.account}
        </h2>
        {profile.data && (
          <p className="text-ink-muted">
            {t.playerId}: <span className="font-mono text-ink">{profile.data.handle}</span>
          </p>
        )}
        <SignOut label={t.signOut} hint={t.signOutHint} />
      </section>
    </div>
  );
}

function ProfileEditor({
  profile,
  languages,
  labels,
}: {
  profile: ProfileView;
  languages: readonly string[];
  labels: ProfileFormLabels;
}) {
  const form = useProfileForm(profile);
  return (
    <form
      className="flex flex-col gap-6"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void form.save();
      }}
    >
      <ProfileFields form={form} handle={profile.handle} languages={languages} labels={labels} />
      <div className="flex items-center gap-4">
        <Button type="submit" loading={form.saving} data-testid="settings-save">
          {labels.save}
        </Button>
        <p role="status" className="font-medium text-ink-muted">
          {form.saved ? labels.saved : ''}
        </p>
      </div>
    </form>
  );
}

function PaletteToggle({ label, hint }: { label: string; hint: string }) {
  const id = useId();
  // Read after mount: the server-rendered HTML cannot know the device's choice.
  const [palette, setPalette] = useState<Palette | null>(null);
  useEffect(() => {
    setPalette(readPalette());
  }, []);
  const on = palette === 'contrast';
  return (
    <div className="flex items-start justify-between gap-4">
      <div>
        <p id={`${id}-label`} className="font-medium">
          {label}
        </p>
        <p id={`${id}-hint`} className="text-sm text-ink-muted">
          {hint}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-hint`}
        disabled={palette === null}
        onClick={() => {
          const next: Palette = on ? 'default' : 'contrast';
          savePalette(next);
          setPalette(next);
        }}
        className="inline-flex min-h-touch min-w-touch shrink-0 items-center justify-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        data-testid="palette-toggle"
      >
        <span
          aria-hidden="true"
          className={`flex h-7 w-12 items-center rounded-full p-1 transition-colors ${on ? 'justify-end bg-brand' : 'justify-start bg-line'}`}
        >
          <span className="size-5 rounded-full bg-surface shadow-sm" />
        </span>
      </button>
    </div>
  );
}

function SignOut({ label, hint }: { label: string; hint: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        variant="secondary"
        loading={busy}
        data-testid="sign-out"
        onClick={() => {
          setBusy(true);
          void authActions.signOut().finally(() => {
            setBusy(false);
          });
        }}
      >
        {label}
      </Button>
      <p className="text-sm text-ink-muted">{hint}</p>
    </div>
  );
}
