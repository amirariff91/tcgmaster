import { getValkeyClient } from '@tcgmaster/shared';

export type RateLimitSource = 'pricecharting' | 'yuyutei' | 'snkrdunk' | 'cardrush';

const SAFE_MODE = process.env.SAFE_MODE === '1';
const DEFAULT_INTERVAL_MS = SAFE_MODE ? 40_000 : 17_000;
const VALKEY_TIMEOUT_MS = 2_000;

const SOURCE_ENV_KEYS: Record<RateLimitSource, string> = {
  pricecharting: 'SCRAPER_RATE_LIMIT_PRICECHARTING_MS',
  yuyutei: 'SCRAPER_RATE_LIMIT_YUYUTEI_MS',
  snkrdunk: 'SCRAPER_RATE_LIMIT_SNKRDUNK_MS',
  cardrush: 'SCRAPER_RATE_LIMIT_CARDRUSH_MS',
};

function getConfiguredInterval(source: RateLimitSource): number {
  const configuredValue = Number(process.env[SOURCE_ENV_KEYS[source]]);
  if (Number.isFinite(configuredValue) && configuredValue > 0) {
    return configuredValue;
  }
  return DEFAULT_INTERVAL_MS;
}

const SOURCE_INTERVALS_MS: Record<RateLimitSource, number> = {
  pricecharting: getConfiguredInterval('pricecharting'),
  yuyutei: getConfiguredInterval('yuyutei'),
  snkrdunk: getConfiguredInterval('snkrdunk'),
  cardrush: getConfiguredInterval('cardrush'),
};

// Atomic Valkey/Redis Lua script reserving the next slot for a source and returning
// how many milliseconds the caller must wait. Uses server TIME so reservations stay
// consistent across multi-process workers even with skewed host clocks.
const DISTRIBUTED_RATE_LIMIT_LUA = `
  local nowParts = redis.call('TIME')
  local now = tonumber(nowParts[1]) * 1000 + math.floor(tonumber(nowParts[2]) / 1000)
  local interval = tonumber(ARGV[1])
  local lastReservation = tonumber(redis.call('GET', KEYS[1]))
  local nextReservation = now

  if lastReservation then
    nextReservation = math.max(now, lastReservation + interval)
  end

  local ttl = (nextReservation - now) + (interval * 2)
  redis.call('SET', KEYS[1], tostring(nextReservation), 'PX', math.ceil(ttl))
  return nextReservation - now
`;

const localNextAvailableAt = new Map<RateLimitSource, number>();
let valkeyWarningLogged = false;

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error('Valkey rate limiter timed out')),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

/**
 * In-process fail-open slot reservation.
 * Invariant: across any sequence of concurrent or staggered calls for the same source
 * with positive `intervalMs`, consecutive fire instants (`nowMs + delay`) are always
 * separated by at least `intervalMs`.
 */
export function reserveLocally(
  source: RateLimitSource,
  intervalMs: number,
  nowMs: number = Date.now(),
): number {
  const safeInterval =
    Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : DEFAULT_INTERVAL_MS;
  const prevNextAvailable = localNextAvailableAt.get(source) ?? 0;
  const nextAvailableAt = Math.max(nowMs, prevNextAvailable);
  localNextAvailableAt.set(source, nextAvailableAt + safeInterval);
  return Math.max(0, nextAvailableAt - nowMs);
}

/** Reset local reservation state (for isolated unit / property-based tests). */
export function resetLocalRateLimiterForTests(): void {
  localNextAvailableAt.clear();
  valkeyWarningLogged = false;
}

function logValkeyFallback(error: unknown): void {
  if (valkeyWarningLogged) return;
  valkeyWarningLogged = true;
  const message = error instanceof Error ? error.message : String(error);
  console.warn(`[scraper-rate-limit] Valkey unavailable; using local fallback: ${message}`);
}

export function getSourceRateLimitIntervalMs(source: RateLimitSource): number {
  return SOURCE_INTERVALS_MS[source];
}

export async function waitForSourceRateLimit(source: RateLimitSource): Promise<void> {
  const intervalMs = getSourceRateLimitIntervalMs(source);
  const client = getValkeyClient();

  if (!client) {
    await sleep(reserveLocally(source, intervalMs));
    return;
  }

  try {
    if (client.status === 'wait') {
      await withTimeout(client.connect(), VALKEY_TIMEOUT_MS);
    }

    const rawDelay = await withTimeout(
      client.eval(
        DISTRIBUTED_RATE_LIMIT_LUA,
        1,
        `scraper:rate-limit:${source}`,
        String(intervalMs),
      ),
      VALKEY_TIMEOUT_MS,
    );

    const delayMs = Number(rawDelay);
    if (!Number.isFinite(delayMs)) {
      throw new Error('Valkey returned an invalid rate-limit delay');
    }

    // Mirror reservation locally so a mid-run Valkey restart never lets this process
    // fire back-to-back without spacing.
    const reservationAt = Date.now() + Math.max(0, delayMs);
    localNextAvailableAt.set(
      source,
      Math.max(localNextAvailableAt.get(source) ?? 0, reservationAt + intervalMs),
    );
    await sleep(Math.max(0, delayMs));
  } catch (error) {
    logValkeyFallback(error);
    await sleep(reserveLocally(source, intervalMs));
  }
}
