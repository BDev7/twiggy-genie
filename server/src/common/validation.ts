import { z } from 'zod';
import { CommerceError } from './errors';

/** Parse untrusted input with a zod schema; failures become a 400 with readable issues. */
export function parseOrThrow<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) {
    const issues = r.error.issues.map((i) => `${i.path.join('.') || '(body)'}: ${i.message}`);
    throw new CommerceError('VALIDATION_ERROR', issues.join('; '), { issues });
  }
  return r.data;
}
