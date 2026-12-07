import { ApiError } from '@wordplay/api-client';
import type { ProfileView } from '@wordplay/schemas';
import { describe, expect, it } from 'vitest';
import {
  buildPatch,
  draftFromProfile,
  formError,
  validateDraft,
  type ProfileDraft,
} from '../src/profile/form';

const PROFILE: ProfileView = {
  handle: 'p_abc',
  nickname: null,
  bio: null,
  avatarItemId: null,
  countryCode: null,
  language: 'en',
  visibility: 'private',
  moderationStatus: 'ok',
  onboarded: false,
  updatedAt: '2026-12-07T10:00:00.000Z',
};
const draft = (over: Partial<ProfileDraft> = {}): ProfileDraft => ({
  ...draftFromProfile(PROFILE),
  ...over,
});
const apiError = (code: string, status: number, details?: Record<string, unknown>) =>
  new ApiError({ code: code as never, status, message: 'x', details, envelope: true });

describe('draftFromProfile', () => {
  it('turns nulls into empty fields', () => {
    expect(draftFromProfile(PROFILE)).toEqual({
      nickname: '',
      bio: '',
      language: 'en',
      visibility: 'private',
    });
  });
});

describe('validateDraft (live, before the server)', () => {
  it('requires a nickname of the right shape', () => {
    expect(validateDraft(draft())).toEqual({ nickname: 'too_short' });
    expect(validateDraft(draft({ nickname: 'ab' }))).toEqual({ nickname: 'too_short' });
    expect(validateDraft(draft({ nickname: 'x'.repeat(21) }))).toEqual({ nickname: 'too_long' });
    expect(validateDraft(draft({ nickname: 'hi<3' }))).toEqual({
      nickname: 'invalid_characters',
    });
    expect(validateDraft(draft({ nickname: 'Wanjiru' }))).toEqual({});
  });

  it('limits the bio to 160 characters (code points, trimmed)', () => {
    expect(validateDraft(draft({ nickname: 'Wanjiru', bio: 'é'.repeat(160) }))).toEqual({});
    expect(validateDraft(draft({ nickname: 'Wanjiru', bio: `  ${'a'.repeat(160)}  ` }))).toEqual(
      {},
    );
    expect(validateDraft(draft({ nickname: 'Wanjiru', bio: 'a'.repeat(161) }))).toEqual({
      bio: 'too_long',
    });
  });
});

describe('buildPatch', () => {
  it('sends only what changed', () => {
    expect(buildPatch(PROFILE, draft({ nickname: '  Wanjiru ' }))).toEqual({
      nickname: 'Wanjiru',
    });
    expect(buildPatch(PROFILE, draft())).toBeNull();
  });

  it('clears the bio with null and keeps the same nickname out of the patch', () => {
    const set = { ...PROFILE, nickname: 'Wanjiru', bio: 'Hello' };
    expect(
      buildPatch(set, { nickname: 'Wanjiru', bio: '   ', language: 'sw', visibility: 'public' }),
    ).toEqual({ bio: null, language: 'sw', visibility: 'public' });
  });

  it('compares nicknames after normalization (full-width, spaces)', () => {
    const set = { ...PROFILE, nickname: 'Paul K' };
    expect(buildPatch(set, draft({ nickname: 'Ｐａｕｌ  K' }))).toBeNull();
  });
});

describe('formError (server answers → inline errors)', () => {
  it('maps field errors to the field', () => {
    expect(formError(apiError('CONFLICT', 409, { field: 'nickname', reason: 'taken' }))).toEqual({
      field: 'nickname',
      reason: 'taken',
    });
    expect(
      formError(apiError('VALIDATION_FAILED', 400, { field: 'bio', reason: 'contains_url' })),
    ).toEqual({ field: 'bio', reason: 'contains_url' });
  });

  it('maps everything else to a form-level kind', () => {
    expect(formError(apiError('RATE_LIMITED', 429))).toEqual({ form: 'rate_limited' });
    expect(formError(apiError('MAINTENANCE', 503))).toEqual({ form: 'maintenance' });
    expect(formError(apiError('VALIDATION_FAILED', 400, { other: 1 }))).toEqual({
      form: 'unknown',
    });
    expect(formError(new TypeError('network'))).toEqual({ form: 'unknown' });
  });
});
