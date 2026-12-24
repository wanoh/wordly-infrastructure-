import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { Logger } from 'pino';
import type { Database } from '../infra/db.ts';
import { expireIdleRooms } from '../modules/matches/room.service.ts';

/** Repeating housekeeping jobs (Backend PRD §1: BullMQ, run by the `worker` process). */
export const MAINTENANCE_QUEUE = 'maintenance';

export const MAINTENANCE_JOBS = { roomsExpire: 'rooms.expire' } as const;

export interface MaintenanceOptions {
  /** BullMQ needs its own connections (`maxRetriesPerRequest: null`), not the app client. */
  connection: ConnectionOptions;
  db: Database;
  logger: Logger;
  roomSweepEveryMs: number;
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

  const worker = new Worker(
    MAINTENANCE_QUEUE,
    async (job: Job) => {
      switch (job.name) {
        case MAINTENANCE_JOBS.roomsExpire: {
          const expired = await expireIdleRooms(db, now());
          if (expired > 0) logger.info({ expired }, 'idle rooms expired');
          return { expired };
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
