import type { ConsentsView, RecordableConsentKind } from '@wordplay/schemas';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { consents } from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database } from '../../infra/db.ts';

export type ConsentVersions = Readonly<Record<RecordableConsentKind, string>>;

/** Only optional consents can be withdrawn here; Terms/Privacy end with account deletion. */
const REVOCABLE: ReadonlySet<RecordableConsentKind> = new Set(['analytics']);

/** Versioned consent records (General PRD §6.2 step 4, §10 privacy; LOOPHOLES L26). */
export class ConsentService {
  readonly #db: Database;
  readonly #current: ConsentVersions;
  readonly #now: () => Date;

  constructor(options: { db: Database; current: ConsentVersions; now?: () => Date }) {
    this.#db = options.db;
    this.#current = options.current;
    this.#now = options.now ?? (() => new Date());
  }

  async list(playerId: string): Promise<ConsentsView> {
    const rows = await this.#db
      .select({ kind: consents.kind, version: consents.version, grantedAt: consents.grantedAt })
      .from(consents)
      .where(
        and(
          eq(consents.playerId, playerId),
          inArray(consents.kind, ['terms', 'privacy', 'analytics']),
          isNull(consents.revokedAt),
        ),
      )
      .orderBy(desc(consents.grantedAt));
    return {
      current: { ...this.#current },
      granted: rows.map((r) => ({
        kind: r.kind as RecordableConsentKind,
        version: r.version,
        grantedAt: r.grantedAt.toISOString(),
      })),
    };
  }

  /**
   * Records acceptance of the **current** version only, so a stale client cannot record
   * consent to a document the player was not shown. Idempotent per version.
   */
  async grant(playerId: string, kind: RecordableConsentKind, version: string): Promise<void> {
    if (version !== this.#current[kind]) {
      throw new AppError('VALIDATION_FAILED', 'That document version is not current', {
        details: { kind, currentVersion: this.#current[kind] },
      });
    }
    await this.#db
      .insert(consents)
      .values({ playerId, kind, version, grantedAt: this.#now() })
      .onConflictDoNothing();
  }

  async revoke(playerId: string, kind: RecordableConsentKind): Promise<void> {
    if (!REVOCABLE.has(kind)) {
      throw new AppError('VALIDATION_FAILED', 'This consent can only end by deleting the account');
    }
    await this.#db
      .update(consents)
      .set({ revokedAt: this.#now() })
      .where(
        and(eq(consents.playerId, playerId), eq(consents.kind, kind), isNull(consents.revokedAt)),
      );
  }
}
