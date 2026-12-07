import { Redis } from 'ioredis';
import { z } from 'zod';
import { createDatabase } from '../infra/db.ts';

/** CLI environment: only what a command needs, validated like the server's (fail fast). */
export function cliDatabase() {
  const { DATABASE_URL } = z
    .object({ DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }) })
    .parse(process.env);
  return createDatabase(DATABASE_URL);
}

/** Notifies running API nodes to reload word sets. Optional: skipped without REDIS_URL. */
export async function notifyWordsPublished(channel: string): Promise<boolean> {
  const url = process.env['REDIS_URL'];
  if (url === undefined || url === '') return false;
  const redis = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1 });
  try {
    await redis.connect();
    await redis.publish(channel, String(Date.now()));
    return true;
  } finally {
    redis.disconnect();
  }
}

export function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
