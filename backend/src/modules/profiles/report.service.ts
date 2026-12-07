import type { CreateReportRequest } from '@wordplay/schemas';
import { eq } from 'drizzle-orm';
import { moderationReports, players } from '../../db/schema/index.ts';
import { AppError } from '../../http/errors.ts';
import type { Database } from '../../infra/db.ts';

/** Player reports of profile content into the moderation queue (Backend PRD §5.2, L17). */
export class ReportService {
  readonly #db: Database;

  constructor(options: { db: Database }) {
    this.#db = options.db;
  }

  /** Idempotent while the reporter's earlier report of the same field is still open. */
  async create(reporterPlayerId: string, input: CreateReportRequest): Promise<void> {
    const [target] = await this.#db
      .select({ id: players.id, status: players.status })
      .from(players)
      .where(eq(players.publicHandle, input.targetHandle.toLowerCase()))
      .limit(1);
    if (target === undefined || target.status === 'deleted') {
      throw new AppError('NOT_FOUND', 'Player not found');
    }
    if (target.id === reporterPlayerId) {
      throw new AppError('VALIDATION_FAILED', 'You cannot report yourself');
    }
    await this.#db
      .insert(moderationReports)
      .values({
        reporterPlayerId,
        targetPlayerId: target.id,
        field: input.field,
        reason: input.reason,
      })
      .onConflictDoNothing();
  }
}
