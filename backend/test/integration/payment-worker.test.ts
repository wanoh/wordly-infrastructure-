import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import { describe, expect, inject, it } from 'vitest';
import {
  BullMqPaymentVerifications,
  startPaymentWorker,
} from '../../src/jobs/payment-verifications.ts';
import type { VerifyOutcome } from '../../src/modules/payments/payment-verifier.ts';

describe('payments queue', () => {
  it('retries a pending order until it is decided, and dedupes repeated submits', async () => {
    const connection = { url: inject('redisUrl'), maxRetriesPerRequest: null };
    const orderId = randomUUID();
    const calls: string[] = [];
    let done: () => void = () => undefined;
    const finished = new Promise<void>((resolve) => {
      done = resolve;
    });
    const worker = startPaymentWorker({
      connection,
      logger: pino({ level: 'silent' }),
      verify: (id): Promise<VerifyOutcome> => {
        calls.push(id);
        if (calls.length < 3) return Promise.resolve('pending');
        done();
        return Promise.resolve('fulfilled');
      },
    });
    const producer = new BullMqPaymentVerifications(connection);
    try {
      await producer.enqueue(orderId);
      await producer.enqueue(orderId);
      await finished;
      // Backoff 2 s then 4 s between the attempts.
      expect(calls).toEqual([orderId, orderId, orderId]);
    } finally {
      await worker.close();
      await producer.close();
    }
  }, 60_000);
});
