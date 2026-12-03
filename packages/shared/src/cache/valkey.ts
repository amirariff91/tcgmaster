/**
 * 2-tier fail-open cache (In-Process LRU + Co-located Self-Hosted Valkey/Redis via TCP)
 * + Cloudflare Edge Cache Purge helper.
 *
 * Replaces external Upstash HTTP REST round-trips (30-150ms) and eliminates unhandled
 * 500s on cache outage and blocking `KEYS *` scans.
 */

import Redis from 'ioredis';
import { LRUCache } from 'lru-cache';

export const CACHE_KEYS = {
  card: (id: string) => `card:${id}`,
  cardPrices: (id: string) => `prices:${id}`,
  games: () => 'api:games:v2',
  sets: (game: string, lang: string) => `api:sets:v2:${game}:${lang}`,
  search: (hash: string) => `api:search:v2:${hash}`,
  searchTrending: () => 'api:search:trending:v2',
  artistsHub: () => 'artists:hub:summary:v2',
  decksHub: () => 'decks:hub:summary:v2',
} as const;

export const CACHE_TTL = {
  card: 3600,
  games: 3600,
  sets: 1800,
  search: 300,
  artists: 3600,
  decks: 300,
} as const;

interface LruEntry {
  value: unknown;
  expiresAt: number;
}

const lru = new LRUCache<string, LruEntry>({
  max: 2000,
  ttl: 5 * 60 * 1000, // 5 min default max in-process retention
});

let _valkey: Redis | null = null;
let _valkeyDisabled = false;

export function getValkeyClient(): Redis | null {
  if (_valkeyDisabled) return null;
  const redisUrl = process.env.REDIS_URL?.trim();
  if (!redisUrl) return null;

  if (!_valkey) {
    _valkey = new Redis(redisUrl, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      commandTimeout: 1500,
      enableOfflineQueue: false,
      retryStrategy(times) {
        if (times > 5) return 30_000;
        return Math.min(times * 250, 3000);
      },
    });
    _valkey.on('error', (err) => {
      if (process.env.NODE_ENV !== 'test') {
        console.warn('[valkey] transient error (failing open):', err.message);
      }
    });
  }
  return _valkey;
}

export async function cacheGet<T>(key: string): Promise<T | null> {
  // Tier 1: Sub-millisecond in-process LRU
  const mem = lru.get(key);
  if (mem && mem.expiresAt > Date.now()) {
    return mem.value as T;
  }

  // Tier 2: Co-located Valkey TCP (<0.5ms), strictly fail-open
  const client = getValkeyClient();
  if (!client) return null;

  try {
    const raw = await client.get(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as T;
    lru.set(key, { value: parsed, expiresAt: Date.now() + 60_000 });
    return parsed;
  } catch {
    return null;
  }
}

export async function cacheSet<T>(key: string, value: T, ttlSeconds: number): Promise<void> {
  const safeTtl = Math.max(1, Math.floor(ttlSeconds));
  lru.set(key, {
    value,
    expiresAt: Date.now() + Math.min(safeTtl, 300) * 1000,
  });

  const client = getValkeyClient();
  if (!client) return;

  try {
    await client.set(key, JSON.stringify(value), 'EX', safeTtl);
  } catch {
    // Fail open: cache write error must never fail a user request
  }
}

export async function cacheDel(...keys: string[]): Promise<void> {
  if (keys.length === 0) return;
  for (const key of keys) {
    lru.delete(key);
  }

  const client = getValkeyClient();
  if (!client) return;

  try {
    await client.del(...keys);
  } catch {
    // Fail open
  }
}

export function clearMemoryCache(): void {
  lru.clear();
}

export async function cachedFetch<T>(
  key: string,
  ttlSeconds: number,
  fetcher: () => Promise<T>,
  validate?: (raw: unknown) => T | null,
): Promise<T> {
  const hit = await cacheGet<unknown>(key);
  if (hit !== null) {
    if (!validate) return hit as T;
    const valid = validate(hit);
    if (valid !== null) return valid;
  }
  const fresh = await fetcher();
  await cacheSet(key, fresh, ttlSeconds);
  return fresh;
}

/**
 * Purge exact URLs from Cloudflare's edge cache (no-op if creds unset).
 */
export async function purgeCloudflareUrls(urls: string[]): Promise<{ ok: boolean; purged: number }> {
  const zoneId = process.env.CLOUDFLARE_ZONE_ID?.trim();
  const token = process.env.CLOUDFLARE_PURGE_TOKEN?.trim();
  if (!zoneId || !token || urls.length === 0) {
    return { ok: true, purged: 0 };
  }

  const uniqueUrls = [...new Set(urls.filter((u) => /^https?:\/\//.test(u)))];
  if (uniqueUrls.length === 0) return { ok: true, purged: 0 };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${zoneId}/purge_cache`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ files: uniqueUrls.slice(0, 30) }),
      signal: controller.signal,
    });
    return { ok: res.ok, purged: res.ok ? Math.min(uniqueUrls.length, 30) : 0 };
  } catch {
    return { ok: false, purged: 0 };
  } finally {
    clearTimeout(timeout);
  }
}

/** Disable Valkey connections explicitly (for isolated unit tests). */
export function disableValkeyForTests(): void {
  _valkeyDisabled = true;
}
