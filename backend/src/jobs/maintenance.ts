import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { Logger } from 'pino';
import type { Database } from '../infra/db.ts';
import { checkLedgerInvariant } from '../modules/economy/ledger-invariant.ts';
import { expireIdleRooms, type RoomChange } from '../modules/matches/room.service.ts';

/** Repeating housekeeping jobs (Backend PRD §1: BullMQ, run by the `worker` process). */
export const MAINTENANCE_QUEUE = 'maintenance';

export const MAINTENANCE_JOBS = {
  roomsExpire: 'rooms.expire',
  matchesSweep: 'matches.sweep',
  ledgerInvariant: 'ledger.invariant',
  cosmeticsUnequip: 'cosmetics.unequip_lapsed',
  paymentsReconcile: 'payments.reconcile',
  subscriptionsLifecycle: 'subscriptions.lifecycle',
  relayerMonitor: 'relayer.monitor',
  achievementsAttest: 'achievements.attest',
} as const;

export interface MaintenanceOptions {
  /** BullMQ needs its own connections (`maxRetriesPerRequest: null`), not the app client. */
  connection: ConnectionOptions;
  db: Database;
  logger: Logger;
  roomSweepEveryMs: number;
  /** Receives expired rooms after commit, to tell their sockets (`room:state`). */
  publishRoomChanges?: (changes: readonly RoomChange[]) => void;
  /** Applies match starts and deadlines whose timers were lost (backstop for M4-3). */
  sweepMatches?: () => Promise<number>;
  matchSweepEveryMs?: number;
  /** Cron pattern (UTC) of the gem ledger check (Backend PRD §4.4: nightly); unset = off. */
  ledgerInvariantPattern?: string;
  /** Unequips subscription cosmetics whose pass lapsed (Backend PRD §11); unset = off. */
  unequipLapsed?: () => Promise<number>;
  unequipEveryMs?: number;
  /** Payment reconciliation (Backend PRD §10); unset when payments are off. */
  reconcilePayments?: () => Promise<Record<string, number>>;
  reconcileEveryMs?: number;
  /** Pass transitions, reminders, cache drop and unequip (Backend PRD §11); unset = off. */
  runSubscriptionLifecycle?: () => Promise<Record<string, number>>;
  subscriptionLifecycleEveryMs?: number;
  /** Attestation settle/queue/send pass (Backend PRD §12); unset = off. */
  processAttestations?: () => Promise<Record<string, number>>;
  attestationEveryMs?: number;
  /** Relayer tx monitor and balance alert (Backend PRD §13); unset when no relayer. */
  monitorRelayer?: () => Promise<Record<string, number | string>>;
  relayerMonitorEveryMs?: number;
  /** BullMQ key prefix; tests use their own. */
  prefix?: string;
  now?: () => Date;
}

export interface Maintenance {
  queue: Queue;
  worker: Worker;
  close(): Promise<void>;
}

/**
 * Registers the job schedulers (an upsert, so every worker node can run it at boot without
 * creating duplicates) and starts the processor. A scheduled job runs on exactly one node.
 */
export async function startMaintenance(options: MaintenanceOptions): Promise<Maintenance> {
  const { connection, db, logger } = options;
  const now = options.now ?? (() => new Date());
  const prefix = options.prefix === undefined ? {} : { prefix: options.prefix };
  const queue = new Queue(MAINTENANCE_QUEUE, { connection, ...prefix });
  await queue.upsertJobScheduler(
    MAINTENANCE_JOBS.roomsExpire,
    { every: options.roomSweepEveryMs },
    { name: MAINTENANCE_JOBS.roomsExpire, opts: { removeOnComplete: 100, removeOnFail: 500 } },
  );
  if (options.sweepMatches !== undefined) {
    await queue.upsertJobScheduler(
      MAINTENANCE_JOBS.matchesSweep,
      { every: options.matchSweepEveryMs ?? 10_000 },
      { name: MAINTENANCE_JOBS.matchesSweep, opts: { removeOnComplete: 100, removeOnFail: 500 } },
    );
  }

  if (options.ledgerInvariantPattern !== undefined) {
    await queue.upsertJobScheduler(
      MAINTENANCE_JOBS.ledgerInvariant,
      { pattern: options.ledgerInvariantPattern, tz: 'UTC' },
      { name: MAINTENANCE_JOBS.ledgerInvariant, opts: { removeOnComplete: 30, removeOnFail: 100 } },
    );
  }

  if (options.unequipLapsed !== undefined) {
    await queue.upsertJobScheduler(
      MAINTENANCE_JOBS.cosmeticsUnequip,
      { every: options.unequipEveryMs ?? 3_600_000 },
      {
        name: MAINTENANCE_JOBS.cosmeticsUnequip,
        opts: { removeOnComplete: 100, removeOnFail: 500 },
      },
    );
  }

  if (options.runSubscriptionLifecycle !== undefined) {
    await queue.upsertJobScheduler(
      MAINTENANCE_JOBS.subscriptionsLifecycle,
      { every: options.subscriptionLifecycleEveryMs ?? 3_600_000 },
      {
        name: MAINTENANCE_JOBS.subscriptionsLifecycle,
        opts: { removeOnComplete: 100, removeOnFail: 500 },
      },
    );
  }

  if (options.processAttestations === undefined) {
    await queue.removeJobScheduler(MAINTENANCE_JOBS.achievementsAttest);
  } else {
    await queue.upsertJobScheduler(
      MAINTENANCE_JOBS.achievementsAttest,
      { every: options.attestationEveryMs ?? 60_000 },
      {
        name: MAINTENANCE_JOBS.achievementsAttest,
        opts: { removeOnComplete: 100, removeOnFail: 500 },
      },
    );
  }

  if (options.monitorRelayer === undefined) {
    await queue.removeJobScheduler(MAINTENANCE_JOBS.relayerMonitor);
  } else {
    await queue.upsertJobScheduler(
      MAINTENANCE_JOBS.relayerMonitor,
      { every: options.relayerMonitorEveryMs ?? 30_000 },
      {
        name: MAINTENANCE_JOBS.relayerMonitor,
        opts: { removeOnComplete: 100, removeOnFail: 500 },
      },
    );
  }

  if (options.reconcilePayments === undefined) {
    // Payments switched off: a scheduler left from an earlier boot would run nothing useful.
    await queue.removeJobScheduler(MAINTENANCE_JOBS.paymentsReconcile);
  } else {
    await queue.upsertJobScheduler(
      MAINTENANCE_JOBS.paymentsReconcile,
      { every: options.reconcileEveryMs ?? 300_000 },
      {
        name: MAINTENANCE_JOBS.paymentsReconcile,
        opts: { removeOnComplete: 100, removeOnFail: 500 },
      },
    );
  }

  const worker = new Worker(
    MAINTENANCE_QUEUE,
    async (job: Job) => {
      switch (job.name) {
        case MAINTENANCE_JOBS.roomsExpire: {
          const changes = await expireIdleRooms(db, now());
          if (changes.length > 0) {
            logger.info({ expired: changes.length }, 'idle rooms expired');
            options.publishRoomChanges?.(changes);
          }
          return { expired: changes.length };
        }
        case MAINTENANCE_JOBS.matchesSweep: {
          const moved = (await options.sweepMatches?.()) ?? 0;
          if (moved > 0) logger.warn({ moved }, 'match timers caught up by the sweep');
          return { moved };
        }
        case MAINTENANCE_JOBS.ledgerInvariant: {
          const check = await checkLedgerInvariant(db);
          const found = check.discrepancies.length;
          if (found > 0) {
            // Pages (Backend PRD §13). Ids are internal UUIDs; no amounts or personal data.
            logger.error(
              {
                alert: 'ledger_invariant_failed',
                discrepancies: found,
                sample: check.discrepancies.slice(0, 5),
              },
              'gem ledger invariant failed',
            );
          } else {
            logger.info(
              { accounts: check.accounts, transactions: check.transactions },
              'gem ledger invariant holds',
            );
          }
          return {
            accounts: check.accounts,
            transactions: check.transactions,
            discrepancies: found,
          };
        }
        case MAINTENANCE_JOBS.cosmeticsUnequip: {
          const removed = (await options.unequipLapsed?.()) ?? 0;
          if (removed > 0) logger.info({ removed }, 'lapsed subscription cosmetics unequipped');
          return { removed };
        }
        case MAINTENANCE_JOBS.paymentsReconcile: {
          const result = (await options.reconcilePayments?.()) ?? {};
          if (Object.values(result).some((n) => n > 0)) logger.info(result, 'payments reconciled');
          return result;
        }
        case MAINTENANCE_JOBS.subscriptionsLifecycle: {
          const result = (await options.runSubscriptionLifecycle?.()) ?? {};
          if (Object.values(result).some((n) => n > 0)) {
            logger.info(result, 'subscription lifecycle');
          }
          return result;
        }
        case MAINTENANCE_JOBS.achievementsAttest: {
          const result = (await options.processAttestations?.()) ?? {};
          if (Object.values(result).some((n) => n > 0)) logger.info(result, 'attestations');
          if ((result['budgetBlocked'] ?? 0) > 0) {
            logger.warn('attestations waiting: relayer daily budget reached');
          }
          return result;
        }
        case MAINTENANCE_JOBS.relayerMonitor: {
          const result = (await options.monitorRelayer?.()) ?? {};
          const changed = Object.entries(result).some(
            ([k, v]) => k !== 'balanceWei' && typeof v === 'number' && v > 0,
          );
          if (changed) logger.info(result, 'relayer monitor');
          return result;
        }
        default:
          throw new Error(`unknown maintenance job ${job.name}`);
      }
    },
    { connection, concurrency: 1, ...prefix },
  );
  worker.on('failed', (job, err) => {
    logger.error({ err, job: job?.name }, 'maintenance job failed');
  });
  worker.on('error', (err) => {
    logger.warn({ err }, 'maintenance worker error');
  });

  return {
    queue,
    worker,
    close: async () => {
      await worker.close();
      await queue.close();
    },
  };
}
