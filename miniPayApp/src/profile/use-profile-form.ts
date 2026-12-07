'use client';

import type { ProfileView } from '@wordplay/schemas';
import { useState } from 'react';
import { api } from '../api/client';
import { storeProfile } from '../data/profile';
import {
  buildPatch,
  draftFromProfile,
  formError,
  validateDraft,
  type FieldErrors,
  type FieldName,
  type FieldReason,
  type FormErrorKind,
  type ProfileDraft,
} from './form';

/** Text fields the server can refuse (visibility is a fixed choice). */
type DraftField = 'nickname' | 'bio' | 'language';

const isDraftField = (field: FieldName): field is DraftField =>
  field === 'nickname' || field === 'bio' || field === 'language';

/**
 * State for the profile form (onboarding and settings). Format errors show once a field
 * has been left (or on save) and then update as the player types; a server refusal
 * ("taken", "contains a link") stays on its field until that field changes.
 */
export function useProfileForm(profile: ProfileView, onSaved?: (next: ProfileView) => void) {
  const [draft, setDraft] = useState<ProfileDraft>(() => draftFromProfile(profile));
  const [touched, setTouched] = useState<Partial<Record<keyof ProfileDraft, boolean>>>({});
  const [submitted, setSubmitted] = useState(false);
  const [refused, setRefused] = useState<{
    field: DraftField;
    reason: FieldReason;
    value: string;
  } | null>(null);
  const [failure, setFailure] = useState<FormErrorKind | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);

  const local = validateDraft(draft);
  const errors: FieldErrors = { ...local };
  if (
    refused !== null &&
    draft[refused.field] === refused.value &&
    local[refused.field] === undefined
  ) {
    errors[refused.field] = refused.reason;
  }
  const visibleErrors: FieldErrors = {};
  for (const [field, reason] of Object.entries(errors) as [DraftField, FieldReason][]) {
    if (submitted || touched[field] === true || refused?.field === field) {
      visibleErrors[field] = reason;
    }
  }

  function set<K extends keyof ProfileDraft>(field: K, value: ProfileDraft[K]): void {
    setDraft((d) => ({ ...d, [field]: value }));
    setSaved(false);
    setFailure(null);
  }

  function blur(field: DraftField): void {
    setTouched((t) => ({ ...t, [field]: true }));
  }

  async function save(): Promise<void> {
    if (saving) return;
    setSubmitted(true);
    if (Object.keys(validateDraft(draft)).length > 0) return;
    const patch = buildPatch(profile, draft);
    if (patch === null) {
      setSaved(true);
      onSaved?.(profile);
      return;
    }
    setSaving(true);
    setFailure(null);
    try {
      const next = await api().updateProfile({ body: patch });
      storeProfile(next);
      setDraft(draftFromProfile(next));
      setRefused(null);
      setSaved(true);
      onSaved?.(next);
    } catch (err) {
      const answer = formError(err);
      if ('field' in answer && isDraftField(answer.field)) {
        setRefused({ field: answer.field, reason: answer.reason, value: draft[answer.field] });
      } else {
        setFailure('form' in answer ? answer.form : 'unknown');
      }
    } finally {
      setSaving(false);
    }
  }

  return { draft, errors: visibleErrors, set, blur, save, saving, saved, failure };
}

export type ProfileForm = ReturnType<typeof useProfileForm>;
