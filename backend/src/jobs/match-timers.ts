import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { Logger } from 'pino';
import type { MatchService, MatchTimers } from '../modules/matches/match.service.ts';

/** Match countdown, deadline and disconnect-grace timers (Backend PRD §8). */
export const MATCH_QUEUE = 'matches';

export const MATCH_JOBS = {
  start: 'match.start',
  deadline: 'match.deadline',
  grace: 'match.grace',
} as const;

interface MatchJobData {
  matchId: string;
  playerId?: string;
}

/** BullMQ custom job ids may not contain ':'. One job per match and timer kind. */
const jobId = (kind: string, ...parts: string[]) => [kind, ...parts].join('_');

const delayUntil = (at: Date) => Math.max(0, at.getTime() - Date.now());

/**
 * Producer side: delayed jobs with deterministic ids, so scheduling twice is a no-op and the
 * processors are idempotent anyway. Used by the API (and the worker) to arm timers.
 */
export class BullMqMatchTimers implements MatchTimers {
  readonly #connection: ConnectionOptions;
  readonly #prefix: string | undefined;
  #lazy: Queue<MatchJobData> | undefined;

  /** The queue (and its Redis connection) opens on first use. */
  constructor(connection: ConnectionOptions, prefix?: string) {
    this.#connection = connection;
    this.#prefix = prefix;
  }

  get #queue(): Queue<MatchJobData> {
    this.#lazy ??= new Queue<MatchJobData>(MATCH_QUEUE, {
      connection: this.#connection,
      ...(this.#prefix === undefined ? {} : { prefix: this.#prefix }),
      defaultJobOptions: {
        attempts: 5,
        backoff: { type: 'exponential', delay: 500 },
        removeOnComplete: 1000,
        removeOnFail: 1000,
      },
    });
    return this.#lazy;
  }

  async scheduleStart(matchId: string, at: Date): Promise<void> {
    await this.#queue.add(
      MATCH_JOBS.start,
      { matchId },
      {
        jobId: jobId('start', matchId),
        delay: delayUntil(at),
      },
    );
  }

  async scheduleDeadline(matchId: string, at: Date): Promise<void> {
    await this.#queue.add(
      MATCH_JOBS.deadline,
      { matchId },
      {
        jobId: jobId('deadline', matchId),
        delay: delayUntil(at),
      },
    );
  }

  async scheduleGrace(matchId: string, playerId: string, at: Date): Promise<void> {
    // A later disconnect restarts the grace period: replace the earlier timer.
    const id = jobId('grace', matchId, playerId);
    await this.#queue.remove(id);
    await this.#queue.add(
      MATCH_JOBS.grace,
      { matchId, playerId },
      {
        jobId: id,
        delay: delayUntil(at),
        removeOnComplete: true,
      },
    );
  }

  async close(): Promise<void> {
    await this.#lazy?.close();
  }
}

/** Consumer side, run by the worker process (or the API with WORKER_IN_API). */
export function startMatchWorker(options: {
  connection: ConnectionOptions;
  matches: Pick<MatchService, 'activate' | 'expire' | 'graceExpired'>;
  logger: Logger;
  prefix?: string;
}): Worker<MatchJobData> {
  const { matches, logger } = options;
  const worker = new Worker<MatchJobData>(
    MATCH_QUEUE,
    async (job: Job<MatchJobData>) => {
      const { matchId, playerId } = job.data;
      switch (job.name) {
        case MATCH_JOBS.start:
          await matches.activate(matchId);
          return;
        case MATCH_JOBS.deadline:
          await matches.expire(matchId);
          return;
        case MATCH_JOBS.grace:
          if (playerId !== undefined) await matches.graceExpired(matchId, playerId);
          return;
        default:
          throw new Error(`unknown match job ${job.name}`);
      }
    },
    {
      connection: options.connection,
      concurrency: 8,
      ...(options.prefix === undefined ? {} : { prefix: options.prefix }),
    },
  );
  worker.on('failed', (job, err) => {
    logger.error({ err, job: job?.name }, 'match job failed');
  });
  worker.on('error', (err) => {
    logger.warn({ err }, 'match worker error');
  });
  return worker;
}
