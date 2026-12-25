'use client';

import { ApiError, type ApiClient } from '@wordplay/api-client';
import type { PurchaseOrderView } from '@wordplay/schemas';
import { flushPending, removePending, type PendingSubmit, type SubmitOutcome } from './storage';

/**
 * Hands a hash to the server. A 4xx is an answer (the order already has a hash, the hash
 * was used, the order is gone): the queue entry is dropped and polling shows the outcome.
 * Network errors and 5xx keep it queued for the next flush.
 */
export async function submitHash(
  client: ApiClient,
  entry: PendingSubmit,
): Promise<{ outcome: SubmitOutcome; order: PurchaseOrderView | null }> {
  try {
    const order = await client.submitPurchase({
      params: { orderId: entry.orderId },
      body: { txHash: entry.txHash },
    });
    return { outcome: 'done', order };
  } catch (err) {
    if (err instanceof ApiError && err.status < 500 && err.status !== 429) {
      return { outcome: 'done', order: null };
    }
    return { outcome: 'retry', order: null };
  }
}

function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** Retries every hash this device sent that the server has not taken yet. */
export async function flushPendingSubmits(client: ApiClient): Promise<void> {
  const storage = localStore();
  if (!storage) return;
  await flushPending(storage, async (entry) => (await submitHash(client, entry)).outcome);
}

export function dropPending(orderId: string): void {
  const storage = localStore();
  if (storage) removePending(storage, orderId);
}

export { localStore };
