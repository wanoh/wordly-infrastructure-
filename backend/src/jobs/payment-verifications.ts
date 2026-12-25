import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import type { Logger } from 'pino';
import type { VerifyOutcome } from '../modules/payments/payment-verifier.ts';
import type { PaymentVerifications } from '../modules/payments/purchase.service.ts';

/** Submitted orders waiting for on-chain verification (Backend PRD §10). */
export const PAYMENTS_QUEUE = 'payments';
export const PAYMENT_JOBS = { verify: 'payment.verify' } as const;

export const PAYMENT_VERIFY_ATTEMPTS = 45;

/** Retry delay after `attemptsMade` tries: 2 s, 4 s, … capped at 60 s. */
export const paymentRetryDelayMs = (attemptsMade: number): number =>
  Math.min(60_000, 2_000 * 2 ** Math.max(0, attemptsMade - 1));

/** Thrown so BullMQ retries the job later (no receipt yet, or not enough confirmations). */
export class PaymentPendingError extends Error {
  constructor() {
    super('payment not final yet');
    this.name = 'PaymentPendingError';
  }
}

export interface PaymentVerifyJobData {
  orderId: string;
}

/** Producer: one job per order (deterministic id), so a repeated submit is a no-op. */
export class BullMqPaymentVerifications implements PaymentVerifications {
  readonly #connection: ConnectionOptions;
  #lazy: Queue<PaymentVerifyJobData> | undefined;

  /** The queue (and its Redis connection) opens on first use. */
  constructor(connection: ConnectionOptions) {
    this.#connection = connection;
  }

  get #queue(): Queue<PaymentVerifyJobData> {
    this.#lazy ??= new Queue<PaymentVerifyJobData>(PAYMENTS_QUEUE, {
      connection: this.#connection,
      defaultJobOptions: {
        // ~40 minutes of retries (2 s doubling, capped at 60 s): past the 30 min receipt wait.
        attempts: PAYMENT_VERIFY_ATTEMPTS,
        backoff: { type: 'custom' },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      },
    });
    return this.#lazy;
  }

  async enqueue(orderId: string): Promise<void> {
    await this.#queue.add(PAYMENT_JOBS.verify, { orderId }, { jobId: `verify_${orderId}` });
  }

  async close(): Promise<void> {
    await this.#lazy?.close();
  }
}

/**
 * Consumer: runs the verifier (worker process, or the API with WORKER_IN_API). A pending
 * order is retried with the backoff above; once retries run out the reconciliation job
 * picks it up again, and the verifier sends a hash without receipt to review after
 * PAYMENT_RECEIPT_TIMEOUT_SECONDS.
 */
export function startPaymentWorker(options: {
  connection: ConnectionOptions;
  verify: (orderId: string) => Promise<VerifyOutcome>;
  logger: Logger;
}): Worker<PaymentVerifyJobData> {
  const worker = new Worker<PaymentVerifyJobData>(
    PAYMENTS_QUEUE,
    async (job: Job<PaymentVerifyJobData>) => {
      const outcome = await options.verify(job.data.orderId);
      if (outcome === 'pending') throw new PaymentPendingError();
      return { outcome };
    },
    {
      connection: options.connection,
      concurrency: 4,
      settings: { backoffStrategy: (attemptsMade: number) => paymentRetryDelayMs(attemptsMade) },
    },
  );
  worker.on('failed', (job, err) => {
    if (err instanceof PaymentPendingError || err.name === 'PaymentPendingError') return;
    options.logger.warn(
      { err, orderId: job?.data.orderId },
      'payment verification failed; retrying',
    );
  });
  worker.on('error', (err) => {
    options.logger.warn({ err }, 'payment worker error');
  });
  return worker;
}
