import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { idColumn, sqlList } from './columns.ts';
import { players } from './identity.ts';

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

export const AUDIT_ACTOR_TYPES = ['system', 'admin', 'player'] as const;
export const IDEMPOTENCY_STATUSES = ['in_progress', 'done'] as const;

/** Backend PRD §4.7 */
export const featureFlags = pgTable('feature_flags', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedBy: text('updated_by'),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: idColumn(),
    actorType: text('actor_type', { enum: AUDIT_ACTOR_TYPES }).notNull(),
    actorId: text('actor_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    before: jsonb('before'),
    after: jsonb('after'),
    requestId: text('request_id'),
    // Hash of the IP with a daily salt; full IPs are never stored (CLAUDE.md rule 11).
    ipHash: text('ip_hash'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('audit_logs_target_idx').on(t.targetType, t.targetId),
    index('audit_logs_created_at_idx').on(t.createdAt),
    check('audit_logs_actor_type_check', sql.raw(`actor_type in (${sqlList(AUDIT_ACTOR_TYPES)})`)),
  ],
);

export const idempotencyRecords = pgTable(
  'idempotency_records',
  {
    key: text('key').notNull(),
    scope: text('scope').notNull(),
    playerId: uuid('player_id')
      .notNull()
      .references(() => players.id),
    requestHash: text('request_hash').notNull(),
    status: text('status', { enum: IDEMPOTENCY_STATUSES }).notNull(),
    responseCode: integer('response_code'),
    responseBody: jsonb('response_body'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.scope, t.playerId, t.key] }),
    check(
      'idempotency_records_status_check',
      sql.raw(`status in (${sqlList(IDEMPOTENCY_STATUSES)})`),
    ),
  ],
);

export const REPORT_FIELDS = ['nickname', 'bio', 'avatar'] as const;
export const REPORT_REASONS = [
  'offensive',
  'impersonation',
  'spam',
  'personal_info',
  'other',
] as const;
export const REPORT_STATUSES = ['open', 'actioned', 'dismissed'] as const;

/** Backend PRD §4.7. `handled_by` gets its FK to admin_users with the admin tools (M9). */
export const moderationReports = pgTable(
  'moderation_reports',
  {
    id: idColumn(),
    reporterPlayerId: uuid('reporter_player_id')
      .notNull()
      .references(() => players.id),
    targetPlayerId: uuid('target_player_id')
      .notNull()
      .references(() => players.id),
    field: text('field', { enum: REPORT_FIELDS }).notNull(),
    reason: text('reason', { enum: REPORT_REASONS }).notNull(),
    status: text('status', { enum: REPORT_STATUSES }).notNull().default('open'),
    handledBy: uuid('handled_by'),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    // A reporter's repeated report of the same field stays one open report.
    uniqueIndex('moderation_reports_open_key')
      .on(t.reporterPlayerId, t.targetPlayerId, t.field)
      .where(sql`${t.status} = 'open'`),
    index('moderation_reports_queue_idx').on(t.status, t.createdAt),
    index('moderation_reports_target_idx').on(t.targetPlayerId),
    check('moderation_reports_field_check', sql.raw(`field in (${sqlList(REPORT_FIELDS)})`)),
    check('moderation_reports_reason_check', sql.raw(`reason in (${sqlList(REPORT_REASONS)})`)),
    check('moderation_reports_status_check', sql.raw(`status in (${sqlList(REPORT_STATUSES)})`)),
    check('moderation_reports_not_self_check', sql`${t.reporterPlayerId} <> ${t.targetPlayerId}`),
  ],
);
