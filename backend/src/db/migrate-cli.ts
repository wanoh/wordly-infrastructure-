import { z } from 'zod';
import { runMigrations } from './migrate.ts';

const { DATABASE_URL } = z
  .object({ DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }) })
  .parse(process.env);

await runMigrations(DATABASE_URL);
process.stdout.write('migrations applied\n');
