import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Constant-time bearer secret check (timing-safe even when lengths differ).
 */
export function verifyCronSecret(
  authHeader: string | null | undefined,
  expectedSecret: string | undefined = process.env.CRON_SECRET,
): boolean {
  if (!authHeader || !expectedSecret) return false;
  const expected = `Bearer ${expectedSecret}`;
  const a = createHash('sha256').update(authHeader).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}
