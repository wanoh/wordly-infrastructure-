import type { Response } from 'express';
import type { z } from 'zod';

/**
 * Send a JSON body that conforms to its shared schema. Validation runs outside production
 * (Backend PRD §5) so contract drift fails tests instead of reaching clients.
 */
export function sendJson<S extends z.ZodType>(
  res: Response,
  schema: S,
  body: z.input<S>,
  status = 200,
): void {
  const validate = (res.app.get('validateResponses') as boolean | undefined) ?? true;
  res.status(status).json(validate ? schema.parse(body) : body);
}
