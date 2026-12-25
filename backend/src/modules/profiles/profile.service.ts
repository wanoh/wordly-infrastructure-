import type {
  ProfileFieldError,
  ProfileOptions,
  ProfileView,
  PublicProfileView,
  UpdateProfileRequest,
} from '@wordplay/schemas';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { consents, playerProfiles, players } from '../../db/schema/index.ts';
import { PG_UNIQUE_VIOLATION, isConstraintViolation } from '../../db/pg-error.ts';
import { AppError } from '../../http/errors.ts';
import type { Database, Transaction } from '../../infra/db.ts';
import { checkBio } from './bio.ts';
import { checkNickname } from './nickname.ts';

/** Region codes Intl knows that are not countries/territories a player lives in. */
const NOT_COUNTRIES = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);
const regionNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });

export function isKnownCountry(code: string): boolean {
  return !NOT_COUNTRIES.has(code) && regionNames.of(code) !== undefined;
}

function fieldError(field: ProfileFieldError['field'], reason: ProfileFieldError['reason']) {
  const status = reason === 'taken' ? 'CONFLICT' : 'VALIDATION_FAILED';
  const message =
    reason === 'taken' ? 'That nickname is already taken' : `Invalid ${field}: ${reason}`;
  return new AppError(status, message, { details: { field, reason } });
}

export interface ProfileServiceOptions {
  db: Database;
  supportedLanguages: readonly string[];
  requiredConsents: { terms: string; privacy: string };
  /** Sets the avatar through inventory (ownership, slot); without it only clearing works. */
  equipAvatar?: (playerId: string, itemId: string | null, tx: Transaction) => Promise<unknown>;
  now?: () => Date;
}

/** Backend PRD §5.2 profile CRUD and public profiles. */
export class ProfileService {
  readonly #db: Database;
  readonly #languages: ReadonlySet<string>;
  readonly #required: { terms: string; privacy: string };
  readonly #equipAvatar: ProfileServiceOptions['equipAvatar'];
  readonly #now: () => Date;

  constructor(options: ProfileServiceOptions) {
    this.#db = options.db;
    this.#languages = new Set(options.supportedLanguages);
    this.#required = options.requiredConsents;
    this.#equipAvatar = options.equipAvatar;
    this.#now = options.now ?? (() => new Date());
  }

  /** Choices the profile form offers (`GET /v1/profile/options`). */
  options(): ProfileOptions {
    return { languages: [...this.#languages] };
  }

  async getOwn(playerId: string): Promise<ProfileView> {
    const [row] = await this.#db
      .select({
        handle: players.publicHandle,
        nickname: playerProfiles.nickname,
        bio: playerProfiles.bio,
        avatarItemId: playerProfiles.avatarItemId,
        countryCode: playerProfiles.countryCode,
        language: playerProfiles.language,
        visibility: playerProfiles.visibility,
        moderationStatus: playerProfiles.moderationStatus,
        updatedAt: playerProfiles.updatedAt,
      })
      .from(players)
      .innerJoin(playerProfiles, eq(playerProfiles.playerId, players.id))
      .where(eq(players.id, playerId))
      .limit(1);
    if (row === undefined) throw new AppError('NOT_FOUND', 'Profile not found');

    const accepted = await this.#db
      .select({ kind: consents.kind, version: consents.version })
      .from(consents)
      .where(
        and(
          eq(consents.playerId, playerId),
          inArray(consents.kind, ['terms', 'privacy']),
          isNull(consents.revokedAt),
        ),
      );
    const has = (kind: 'terms' | 'privacy') =>
      accepted.some((c) => c.kind === kind && c.version === this.#required[kind]);

    return {
      ...row,
      onboarded: row.nickname !== null && has('terms') && has('privacy'),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async update(playerId: string, patch: UpdateProfileRequest): Promise<ProfileView> {
    const values: Partial<typeof playerProfiles.$inferInsert> = {};

    if (patch.nickname !== undefined) {
      const result = checkNickname(patch.nickname);
      if (!result.ok) throw fieldError('nickname', result.reason);
      values.nickname = result.nickname;
      values.nicknameNorm = result.skeleton;
    }
    if (patch.bio !== undefined) {
      if (patch.bio === null) {
        values.bio = null;
      } else {
        const result = checkBio(patch.bio);
        if (!result.ok) throw fieldError('bio', result.reason);
        values.bio = result.bio;
      }
    }
    if (patch.countryCode !== undefined) {
      const code = patch.countryCode?.toUpperCase() ?? null;
      if (code !== null && !isKnownCountry(code))
        throw fieldError('countryCode', 'unknown_country');
      values.countryCode = code;
    }
    if (patch.language !== undefined) {
      const language = patch.language.toLowerCase();
      if (!this.#languages.has(language)) throw fieldError('language', 'unsupported_language');
      values.language = language;
    }
    if (patch.visibility !== undefined) values.visibility = patch.visibility;

    try {
      await this.#db.transaction(async (tx) => {
        await tx
          .update(playerProfiles)
          .set({ ...values, updatedAt: this.#now() })
          .where(eq(playerProfiles.playerId, playerId));
        if (patch.avatarItemId !== undefined) {
          // Avatars are preset/owned cosmetics only (D-10): equipping checks ownership.
          if (this.#equipAvatar === undefined) {
            if (patch.avatarItemId !== null) {
              throw new AppError('ITEM_NOT_OWNED', 'You do not own that avatar');
            }
            await tx
              .update(playerProfiles)
              .set({ avatarItemId: null })
              .where(eq(playerProfiles.playerId, playerId));
          } else {
            await this.#equipAvatar(playerId, patch.avatarItemId, tx);
          }
        }
      });
    } catch (err) {
      if (isConstraintViolation(err, PG_UNIQUE_VIOLATION, 'player_profiles_nickname_norm_unique')) {
        throw fieldError('nickname', 'taken');
      }
      throw err;
    }
    return this.getOwn(playerId);
  }

  /**
   * Public view (Backend PRD §5.2 "respects visibility"). Unknown, suspended and deleted
   * players are indistinguishable (404). Moderator-hidden text is withheld.
   */
  async getPublic(handle: string): Promise<PublicProfileView> {
    const [row] = await this.#db
      .select({
        handle: players.publicHandle,
        status: players.status,
        nickname: playerProfiles.nickname,
        bio: playerProfiles.bio,
        avatarItemId: playerProfiles.avatarItemId,
        countryCode: playerProfiles.countryCode,
        visibility: playerProfiles.visibility,
        moderationStatus: playerProfiles.moderationStatus,
      })
      .from(players)
      .innerJoin(playerProfiles, eq(playerProfiles.playerId, players.id))
      .where(eq(players.publicHandle, handle.toLowerCase()))
      .limit(1);
    if (row?.status !== 'active') throw new AppError('NOT_FOUND', 'Player not found');
    const hidden = row.moderationStatus === 'hidden';
    const base = {
      handle: row.handle,
      nickname: hidden ? null : row.nickname,
      avatarItemId: row.avatarItemId,
      visibility: row.visibility,
    };
    if (row.visibility === 'private') return base;
    return { ...base, bio: hidden ? null : row.bio, countryCode: row.countryCode };
  }
}
