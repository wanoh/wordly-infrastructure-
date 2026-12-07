'use client';

import { BIO_MAX, NICKNAME_MAX, NICKNAME_MIN, type Visibility } from '@wordplay/schemas';
import { Avatar, cx, fill } from '@wordplay/ui';
import { useId } from 'react';
import type messages from '../../messages/en.json';
import type { FieldName, FieldReason } from './form';
import { languageName } from './languages';
import type { ProfileForm } from './use-profile-form';

export type ProfileFormLabels = (typeof messages)['profileForm'];

const inputClasses = (invalid: boolean) =>
  cx(
    'w-full rounded-control border bg-surface px-3 text-base text-ink',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
    invalid ? 'border-danger' : 'border-line',
  );

function errorText(labels: ProfileFormLabels, field: FieldName, reason: FieldReason): string {
  const max = field === 'bio' ? BIO_MAX : NICKNAME_MAX;
  return fill(labels.errors[reason], { min: NICKNAME_MIN, max });
}

/** Nickname, avatar, bio, language and visibility (General PRD §6.2 step 4, §6.6). */
export function ProfileFields({
  form,
  handle,
  languages,
  labels,
}: {
  form: ProfileForm;
  handle: string;
  languages: readonly string[];
  labels: ProfileFormLabels;
}) {
  const id = useId();
  const { draft, errors, set, blur } = form;
  const bioCount = Array.from(draft.bio.trim()).length;
  const languageChoices = languages.includes(draft.language)
    ? languages
    : [draft.language, ...languages];

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-4">
        <Avatar name={draft.nickname} seed={handle} size="lg" />
        <div>
          <p className="font-semibold">{labels.avatar}</p>
          <p className="text-sm text-ink-muted">{labels.avatarHint}</p>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-nickname`} className="font-semibold">
          {labels.nickname}
        </label>
        <input
          id={`${id}-nickname`}
          name="nickname"
          value={draft.nickname}
          onChange={(e) => {
            set('nickname', e.target.value);
          }}
          onBlur={() => {
            blur('nickname');
          }}
          autoComplete="nickname"
          autoCapitalize="words"
          spellCheck={false}
          enterKeyHint="done"
          required
          aria-invalid={errors.nickname !== undefined}
          aria-describedby={`${id}-nickname-hint ${id}-nickname-error`}
          className={cx('min-h-touch', inputClasses(errors.nickname !== undefined))}
          data-testid="nickname"
        />
        <p id={`${id}-nickname-hint`} className="text-sm text-ink-muted">
          {fill(labels.nicknameHint, { min: NICKNAME_MIN, max: NICKNAME_MAX })}
        </p>
        <p id={`${id}-nickname-error`} role="alert" className="text-sm font-medium text-danger">
          {errors.nickname !== undefined && errorText(labels, 'nickname', errors.nickname)}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-bio`} className="font-semibold">
          {labels.bio}
        </label>
        <textarea
          id={`${id}-bio`}
          name="bio"
          rows={3}
          value={draft.bio}
          onChange={(e) => {
            set('bio', e.target.value);
          }}
          onBlur={() => {
            blur('bio');
          }}
          aria-invalid={errors.bio !== undefined}
          aria-describedby={`${id}-bio-hint ${id}-bio-error`}
          className={cx('py-2', inputClasses(errors.bio !== undefined))}
          data-testid="bio"
        />
        <p id={`${id}-bio-hint`} className="flex justify-between gap-2 text-sm text-ink-muted">
          <span>{labels.bioHint}</span>
          <span
            className={cx('shrink-0 tabular-nums', bioCount > BIO_MAX && 'font-medium text-danger')}
          >
            {fill(labels.bioCount, { count: bioCount, max: BIO_MAX })}
          </span>
        </p>
        <p id={`${id}-bio-error`} role="alert" className="text-sm font-medium text-danger">
          {errors.bio !== undefined && errorText(labels, 'bio', errors.bio)}
        </p>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-language`} className="font-semibold">
          {labels.language}
        </label>
        <select
          id={`${id}-language`}
          name="language"
          value={draft.language}
          onChange={(e) => {
            set('language', e.target.value);
          }}
          aria-invalid={errors.language !== undefined}
          aria-describedby={`${id}-language-error`}
          className={cx('min-h-touch', inputClasses(errors.language !== undefined))}
        >
          {languageChoices.map((code) => (
            <option key={code} value={code} lang={code}>
              {languageName(code)}
            </option>
          ))}
        </select>
        <p id={`${id}-language-error`} role="alert" className="text-sm font-medium text-danger">
          {errors.language !== undefined && errorText(labels, 'language', errors.language)}
        </p>
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 font-semibold">{labels.visibility}</legend>
        {(['public', 'private'] as const satisfies readonly Visibility[]).map((value) => (
          <label
            key={value}
            className={cx(
              'flex min-h-touch cursor-pointer items-start gap-3 rounded-control border p-3',
              draft.visibility === value ? 'border-brand bg-surface' : 'border-line',
            )}
          >
            <input
              type="radio"
              name={`${id}-visibility`}
              value={value}
              checked={draft.visibility === value}
              onChange={() => {
                set('visibility', value);
              }}
              className="mt-1 size-5 accent-brand"
            />
            <span>
              <span className="block font-medium">{labels[value]}</span>
              <span className="block text-sm text-ink-muted">
                {value === 'public' ? labels.publicHint : labels.privateHint}
              </span>
            </span>
          </label>
        ))}
      </fieldset>

      {form.failure !== null && (
        <p role="alert" className="font-medium text-danger">
          {labels.formErrors[form.failure]}
        </p>
      )}
    </div>
  );
}
