import { z } from 'zod';
import { IsoDateTime, Uuid } from './primitives.js';

/** Backend PRD §5.2, General PRD §6.6. */
export const VISIBILITIES = ['public', 'private'] as const;
export const Visibility = z.enum(VISIBILITIES);
export type Visibility = z.output<typeof Visibility>;

export const MODERATION_STATUSES = ['ok', 'pending', 'hidden'] as const;
export const ModerationStatus = z.enum(MODERATION_STATUSES);

// ---------------------------------------------------------------------------
// Field rules shared by clients (live form validation) and the server (Backend PRD §5.2).
// The server additionally applies the blocklist, look-alike folding and uniqueness.
// ---------------------------------------------------------------------------

export const NICKNAME_MIN = 3;
export const NICKNAME_MAX = 20;
export const BIO_MAX = 160;

/** PRD §5.2 charset: letters, numbers, `_`, space, `.`, `-`. Marks (\p{M}) are excluded. */
const NICKNAME_ALLOWED = /^[\p{L}\p{N}_ .-]+$/u;
const HAS_ALNUM = /[\p{L}\p{N}]/u;

/** Display form: NFKC, trimmed, inner whitespace runs collapsed to one space. */
export function normalizeNickname(input: string): string {
  return input.normalize('NFKC').trim().replace(/ {2,}/gu, ' ');
}

export type NicknameFormatIssue = 'too_short' | 'too_long' | 'invalid_characters';

/**
 * Length and charset checks on a nickname, in the order the server reports them. Returns
 * `null` when the format is fine; the server may still refuse it (script mixing, blocklist,
 * taken).
 */
export function nicknameFormatIssue(input: string): NicknameFormatIssue | null {
  const nickname = normalizeNickname(input);
  const length = Array.from(nickname).length;
  if (length === 0) return 'too_short';
  const allowed = NICKNAME_ALLOWED.test(nickname);
  if (!allowed || !HAS_ALNUM.test(nickname)) {
    return length < NICKNAME_MIN && allowed ? 'too_short' : 'invalid_characters';
  }
  if (length < NICKNAME_MIN) return 'too_short';
  if (length > NICKNAME_MAX) return 'too_long';
  return null;
}

/** `GET /v1/profile/options`: choices the profile form offers, from server config. */
export const ProfileOptions = z.object({
  /** Profile languages (primary subtags, e.g. `en`, `sw`), `SUPPORTED_LANGUAGES`. */
  languages: z.array(z.string().min(2).max(35)).min(1),
});
export type ProfileOptions = z.output<typeof ProfileOptions>;

/** The signed-in player's own profile (`GET/PATCH /v1/profile`). */
export const ProfileView = z.object({
  handle: z.string().min(1),
  nickname: z.string().nullable(),
  bio: z.string().nullable(),
  avatarItemId: Uuid.nullable(),
  countryCode: z.string().length(2).nullable(),
  language: z.string().min(2),
  visibility: Visibility,
  /** `hidden` means moderators hid nickname/bio from other players. */
  moderationStatus: ModerationStatus,
  /** Nickname chosen and current Terms + Privacy accepted (General PRD §6.2 step 4). */
  onboarded: z.boolean(),
  updatedAt: IsoDateTime,
});
export type ProfileView = z.output<typeof ProfileView>;

/**
 * `PATCH /v1/profile`. Omitted fields are unchanged; `null` clears optional ones. The
 * nickname cannot be cleared once set. Length limits here are coarse transport caps: the
 * real rules (normalization, blocklist, confusables, bio filters) run on the server.
 */
export const UpdateProfileRequest = z
  .strictObject({
    nickname: z.string().max(100).optional(),
    bio: z.string().max(1000).nullable().optional(),
    avatarItemId: Uuid.nullable().optional(),
    countryCode: z
      .string()
      .regex(/^[A-Za-z]{2}$/, 'Expected an ISO 3166-1 alpha-2 code')
      .nullable()
      .optional(),
    language: z.string().min(2).max(35).optional(),
    visibility: Visibility.optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { error: 'At least one field is required' });
export type UpdateProfileRequest = z.output<typeof UpdateProfileRequest>;

/** `details` of a 400/409 for a rejected profile field, for inline form errors. */
export const PROFILE_FIELD_ERRORS = [
  'too_short',
  'too_long',
  'invalid_characters',
  'mixed_scripts',
  'blocked',
  'taken',
  'contains_url',
  'contains_email',
  'contains_phone',
  'unknown_country',
  'unsupported_language',
] as const;
export const ProfileFieldError = z.object({
  field: z.enum(['nickname', 'bio', 'countryCode', 'language']),
  reason: z.enum(PROFILE_FIELD_ERRORS),
});
export type ProfileFieldError = z.output<typeof ProfileFieldError>;

/**
 * `GET /v1/players/:handle`. Private profiles show only what other players see in a game
 * (handle, nickname, avatar); bio and country are omitted.
 */
export const PublicProfileView = z.object({
  handle: z.string().min(1),
  nickname: z.string().nullable(),
  avatarItemId: Uuid.nullable(),
  visibility: Visibility,
  bio: z.string().nullable().optional(),
  countryCode: z.string().length(2).nullable().optional(),
});
export type PublicProfileView = z.output<typeof PublicProfileView>;

// ---------------------------------------------------------------------------
// Consents (General PRD §6.2 step 4; Backend PRD §4.1). `onchain_publish` has its own
// endpoint with achievements (M7).
// ---------------------------------------------------------------------------

/**
 * Versions of the Terms and Privacy texts the clients ship (`/legal/terms`, `/legal/privacy`).
 * The backend asks players to accept these by default, so the text a player sees and the
 * version recorded always match. Bump with any change to the text.
 */
export const LEGAL_DOCUMENT_VERSIONS = { terms: 'draft-1', privacy: 'draft-1' } as const;

export const RECORDABLE_CONSENT_KINDS = ['terms', 'privacy', 'analytics'] as const;
export const RecordableConsentKind = z.enum(RECORDABLE_CONSENT_KINDS);
export type RecordableConsentKind = z.output<typeof RecordableConsentKind>;

export const GrantConsentRequest = z.object({
  kind: RecordableConsentKind,
  version: z.string().min(1).max(64),
});
export type GrantConsentRequest = z.output<typeof GrantConsentRequest>;

export const ConsentsView = z.object({
  /** Current document versions; clients show the documents and send these back. */
  current: z.record(RecordableConsentKind, z.string()),
  /** Active (unrevoked) grants, newest first. */
  granted: z.array(
    z.object({ kind: RecordableConsentKind, version: z.string(), grantedAt: IsoDateTime }),
  ),
});
export type ConsentsView = z.output<typeof ConsentsView>;

// ---------------------------------------------------------------------------
// Reports (Backend PRD §5.2, §4.7)
// ---------------------------------------------------------------------------

export const REPORT_FIELDS = ['nickname', 'bio', 'avatar'] as const;
export const REPORT_REASONS = [
  'offensive',
  'impersonation',
  'spam',
  'personal_info',
  'other',
] as const;

/** Reasons are a fixed list so reports never carry free-text personal data. */
export const CreateReportRequest = z.object({
  targetHandle: z.string().min(1).max(32),
  field: z.enum(REPORT_FIELDS),
  reason: z.enum(REPORT_REASONS),
});
export type CreateReportRequest = z.output<typeof CreateReportRequest>;

export const CreateReportResponse = z.object({ status: z.literal('received') });
