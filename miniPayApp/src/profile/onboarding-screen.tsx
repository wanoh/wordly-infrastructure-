'use client';

import type { ProfileView } from '@wordplay/schemas';
import { Button } from '@wordplay/ui';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type messages from '../../messages/en.json';
import { api } from '../api/client';
import { keys, useConsents, useProfile, useProfileOptions } from '../data/profile';
import { queryClient } from '../data/query';
import { missingConsents } from './consent';
import { formError, type FormErrorKind } from './form';
import { ProfileFields, type ProfileFormLabels } from './profile-fields';
import { useProfileForm } from './use-profile-form';

type OnboardingLabels = (typeof messages)['onboarding'];

export interface OnboardingScreenLabels {
  onboarding: OnboardingLabels;
  form: ProfileFormLabels;
}

const HOME = '/home';

/**
 * First run (General PRD §6.2 step 4, MINI-005): accept the current Terms + Privacy, then
 * choose a nickname. Also shown again when a document's version changes.
 */
export function OnboardingScreen({ labels }: { labels: OnboardingScreenLabels }) {
  const router = useRouter();
  const profile = useProfile();
  const consents = useConsents();
  const options = useProfileOptions();
  const done = profile.data?.onboarded === true;

  useEffect(() => {
    if (done) router.replace(HOME);
  }, [done, router]);

  if (profile.isError || consents.isError || options.isError) {
    return (
      <div role="alert" className="flex flex-col items-start gap-4 py-8">
        <p>{labels.onboarding.loadError}</p>
        <Button
          onClick={() => {
            void profile.refetch();
            void consents.refetch();
            void options.refetch();
          }}
        >
          {labels.onboarding.retry}
        </Button>
      </div>
    );
  }
  if (!profile.data || !consents.data || !options.data || done) {
    return (
      <p role="status" className="py-8 text-ink-muted">
        {labels.onboarding.loading}
      </p>
    );
  }

  const view = consents.data;
  const missing = missingConsents(view);
  if (missing.length > 0) {
    return (
      <ConsentStep
        labels={labels.onboarding}
        formLabels={labels.form}
        updated={view.granted.length > 0}
        accept={async () => {
          let next = view;
          for (const kind of missing) {
            next = await api().grantConsent({ body: { kind, version: view.current[kind] } });
          }
          queryClient.setQueryData(keys.consents, next);
          // `onboarded` may have just become true.
          await queryClient.invalidateQueries({ queryKey: keys.profile });
        }}
      />
    );
  }
  return (
    <ProfileStep
      profile={profile.data}
      languages={options.data.languages}
      labels={labels}
      onDone={() => {
        router.replace(HOME);
      }}
    />
  );
}

function ConsentStep({
  labels,
  formLabels,
  updated,
  accept,
}: {
  labels: OnboardingLabels;
  formLabels: ProfileFormLabels;
  updated: boolean;
  accept: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<FormErrorKind | null>(null);
  return (
    <section className="flex flex-col gap-5" aria-labelledby="consent-title">
      <h1 id="consent-title" className="text-2xl font-bold">
        {labels.consentTitle}
      </h1>
      <p>{updated ? labels.consentUpdated : labels.consentBody}</p>
      <ul className="flex flex-col gap-1">
        <li>
          <Link
            href="/legal/terms"
            className="inline-flex min-h-touch items-center font-medium text-brand underline underline-offset-4"
          >
            {labels.readTerms}
          </Link>
        </li>
        <li>
          <Link
            href="/legal/privacy"
            className="inline-flex min-h-touch items-center font-medium text-brand underline underline-offset-4"
          >
            {labels.readPrivacy}
          </Link>
        </li>
      </ul>
      {failure !== null && (
        <p role="alert" className="font-medium text-danger">
          {formLabels.formErrors[failure]}
        </p>
      )}
      <Button
        block
        loading={busy}
        data-testid="consent-agree"
        onClick={() => {
          setBusy(true);
          setFailure(null);
          accept()
            .catch((err: unknown) => {
              const answer = formError(err);
              setFailure('form' in answer ? answer.form : 'unknown');
            })
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        {labels.agree}
      </Button>
    </section>
  );
}

function ProfileStep({
  profile,
  languages,
  labels,
  onDone,
}: {
  profile: ProfileView;
  languages: readonly string[];
  labels: OnboardingScreenLabels;
  onDone: () => void;
}) {
  const form = useProfileForm(profile, (next) => {
    if (next.onboarded) onDone();
  });
  return (
    <form
      className="flex flex-col gap-6"
      aria-labelledby="profile-title"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void form.save();
      }}
    >
      <div className="flex flex-col gap-2">
        <h1 id="profile-title" className="text-2xl font-bold">
          {labels.onboarding.profileTitle}
        </h1>
        <p className="text-ink-muted">{labels.onboarding.profileBody}</p>
      </div>
      <ProfileFields
        form={form}
        handle={profile.handle}
        languages={languages}
        labels={labels.form}
      />
      <Button type="submit" block loading={form.saving} data-testid="onboarding-finish">
        {labels.onboarding.finish}
      </Button>
    </form>
  );
}
