import { ApiError, NetworkError } from '@wordplay/api-client';
import {
  BIO_MAX,
  ProfileFieldError,
  nicknameFormatIssue,
  normalizeNickname,
  type ProfileView,
  type UpdateProfileRequest,
  type Visibility,
} from '@wordplay/schemas';

/** What the profile form edits (General PRD §6.6). Avatars arrive with inventory (M5-3). */
export interface ProfileDraft {
  nickname: string;
  bio: string;
  language: string;
  visibility: Visibility;
}

export type FieldName = ProfileFieldError['field'];
export type FieldReason = ProfileFieldError['reason'];
export type FieldErrors = Partial<Record<FieldName, FieldReason>>;
export type FormErrorKind = 'rate_limited' | 'maintenance' | 'offline' | 'unknown';

export function draftFromProfile(profile: ProfileView): ProfileDraft {
  return {
    nickname: profile.nickname ?? '',
    bio: profile.bio ?? '',
    language: profile.language,
    visibility: profile.visibility,
  };
}

const bioLength = (bio: string) => Array.from(bio.trim()).length;

/**
 * Instant checks while typing (MINI-005). Only format rules: the blocklist, look-alikes and
 * "taken" are the server's, and come back from `formError` on save.
 */
export function validateDraft(draft: ProfileDraft): FieldErrors {
  const errors: FieldErrors = {};
  const nickname = nicknameFormatIssue(draft.nickname);
  if (nickname !== null) errors.nickname = nickname;
  if (bioLength(draft.bio) > BIO_MAX) errors.bio = 'too_long';
  return errors;
}

/** Changed fields only, or `null` when nothing changed. */
export function buildPatch(profile: ProfileView, draft: ProfileDraft): UpdateProfileRequest | null {
  const patch: UpdateProfileRequest = {};
  const nickname = normalizeNickname(draft.nickname);
  if (nickname !== normalizeNickname(profile.nickname ?? '')) patch.nickname = nickname;
  const bio = draft.bio.trim();
  if (bio !== (profile.bio ?? '')) patch.bio = bio === '' ? null : bio;
  if (draft.language !== profile.language) patch.language = draft.language;
  if (draft.visibility !== profile.visibility) patch.visibility = draft.visibility;
  return Object.keys(patch).length === 0 ? null : patch;
}

/** A failed save: an inline field error when the server names one, else a form error. */
export function formError(
  err: unknown,
): { field: FieldName; reason: FieldReason } | { form: FormErrorKind } {
  if (err instanceof ApiError) {
    const field = ProfileFieldError.safeParse(err.details);
    if (field.success) return field.data;
    if (err.code === 'RATE_LIMITED') return { form: 'rate_limited' };
    if (err.code === 'MAINTENANCE') return { form: 'maintenance' };
  }
  if (err instanceof NetworkError) return { form: 'offline' };
  return { form: 'unknown' };
}
