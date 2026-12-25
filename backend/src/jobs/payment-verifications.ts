import { Queue, type ConnectionOptions } from 'bullmq';
import type { PaymentVerifications } from '../modules/payments/purchase.service.ts';

/** Submitted orders waiting for on-chain verification (processor: M5-5). */
export const PAYMENTS_QUEUE = 'payments';
export const PAYMENT_JOBS = { verify: 'payment.verify' } as const;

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
        attempts: 10,
        backoff: { type: 'exponential', delay: 2_000 },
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
