import { beforeEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  AltClient,
  FailedImageTracker,
  FanaticsClient,
  isVariantProductName,
  parseSnkrdunkGradedCondition,
  reserveLocally,
  resetLocalRateLimiterForTests,
  type RateLimitSource,
} from '../index';

function mockJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Scraper Resilience Formal Invariants (Bug Class 11)', () => {
  beforeEach(() => {
    resetLocalRateLimiterForTests();
  });

  it('PBT: FanaticsClient.search strictly terminates in <= 2 Algolia HTTP attempts under persistent 401/403', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 40 }),
        fc.constantFrom(401, 403),
        fc.constantFrom(401, 403),
        fc.constantFrom<'Live' | 'Sold' | undefined>('Live', 'Sold', undefined),
        async (query, firstStatus, secondStatus, statusFilter) => {
          let searchCalls = 0;
          let keyMints = 0;

          const mockedFetch: typeof fetch = async (input) => {
            const url = typeof input === 'string' ? input : input.toString();
            if (url.includes('fanaticscollect.com/graphql')) {
              keyMints++;
              return mockJsonResponse(200, {
                data: {
                  collectSearchKeyV2: {
                    key: `mock-key-${keyMints}`,
                    validUntil: new Date(Date.now() + 3600_000).toISOString(),
                  },
                },
              });
            }
            searchCalls++;
            const status = searchCalls === 1 ? firstStatus : secondStatus;
            return new Response('Unauthorized', { status });
          };

          const client = new FanaticsClient({ fetchFn: mockedFetch });

          await expect(
            client.search({ query, status: statusFilter }),
          ).rejects.toThrow(/Fanatics Algolia search failed/);

          expect(searchCalls).toBeLessThanOrEqual(2);
          expect(searchCalls).toBe(2);
          expect(keyMints).toBeLessThanOrEqual(2);
        },
      ),
      { numRuns: 50 },
    );
  });

  it('PBT: FanaticsClient.search succeeds on single retry when 401/403 is followed by 200', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 30 }),
        fc.constantFrom(401, 403),
        async (query, firstStatus) => {
          let searchCalls = 0;
          let keyCalls = 0;

          const client = new FanaticsClient({
            getSearchKeyFn: async () => `key-${++keyCalls}`,
            fetchFn: async () => {
              searchCalls++;
              if (searchCalls === 1) {
                return new Response('Expired key', { status: firstStatus });
              }
              return mockJsonResponse(200, {
                results: [
                  {
                    nbHits: 1,
                    page: 0,
                    nbPages: 1,
                    hitsPerPage: 20,
                    hits: [
                      {
                        listingId: 42,
                        listingUuid: 'uuid-42',
                        title: `Card ${query}`,
                        currentPrice: 125,
                        marketplace: 'FIXED',
                        status: 'Sold',
                      },
                    ],
                  },
                ],
              });
            },
          });

          const res = await client.search({ query });
          expect(searchCalls).toBe(2);
          expect(keyCalls).toBe(2);
          expect(res.nbHits).toBe(1);
          expect(res.hits).toHaveLength(1);
        },
      ),
      { numRuns: 30 },
    );
  });

  it('PBT: AltClient.searchPokemon and searchUniversal strictly terminate in <= 2 HTTP attempts under persistent 401/403', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 40 }),
        fc.constantFrom(401, 403),
        fc.constantFrom(401, 403),
        async (query, firstStatus, secondStatus) => {
          let pokemonFetchCalls = 0;
          let pokemonHarvestCalls = 0;

          const pokemonClient = new AltClient({
            harvestApiKeyFn: async () => ({
              key: `alt-key-${++pokemonHarvestCalls}`,
              expiresAt: Math.floor(Date.now() / 1000) + 3600,
            }),
            fetchFn: async () => {
              pokemonFetchCalls++;
              const status = pokemonFetchCalls === 1 ? firstStatus : secondStatus;
              return new Response('Unauthorized', { status });
            },
          });

          await expect(pokemonClient.searchPokemon({ query })).rejects.toThrow(
            /Alt Typesense query failed/,
          );
          expect(pokemonFetchCalls).toBeLessThanOrEqual(2);
          expect(pokemonFetchCalls).toBe(2);
          expect(pokemonHarvestCalls).toBeLessThanOrEqual(2);

          let universalFetchCalls = 0;
          let universalHarvestCalls = 0;

          const universalClient = new AltClient({
            harvestApiKeyFn: async () => ({
              key: `alt-uni-key-${++universalHarvestCalls}`,
              expiresAt: Math.floor(Date.now() / 1000) + 3600,
            }),
            fetchFn: async () => {
              universalFetchCalls++;
              const status = universalFetchCalls === 1 ? firstStatus : secondStatus;
              return new Response('Unauthorized', { status });
            },
          });

          const universalRes = await universalClient.searchUniversal({ query });
          expect(universalRes).toEqual({ found: 0, hits: [] });
          expect(universalFetchCalls).toBeLessThanOrEqual(2);
          expect(universalFetchCalls).toBe(2);
          expect(universalHarvestCalls).toBeLessThanOrEqual(2);
        },
      ),
      { numRuns: 50 },
    );
  });

  it('PBT: AltClient succeeds on single retry when transient 401/403 is followed by 200', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 30 }),
        fc.constantFrom(401, 403),
        async (query, firstStatus) => {
          let fetchCalls = 0;
          let harvestCalls = 0;

          const client = new AltClient({
            harvestApiKeyFn: async () => ({
              key: `fresh-key-${++harvestCalls}`,
              expiresAt: Math.floor(Date.now() / 1000) + 3600,
            }),
            fetchFn: async () => {
              fetchCalls++;
              if (fetchCalls === 1) {
                return new Response('Expired token', { status: firstStatus });
              }
              return mockJsonResponse(200, {
                results: [{ found: 1, hits: [] }],
              });
            },
          });

          const result = await client.searchUniversal({ query });
          expect(fetchCalls).toBe(2);
          expect(harvestCalls).toBe(2);
          expect(result.found).toBe(1);
        },
      ),
      { numRuns: 30 },
    );
  });

  it('PBT: reserveLocally enforces >= intervalMs spacing across concurrent and staggered calls', () => {
    const sources: RateLimitSource[] = ['pricecharting', 'yuyutei', 'snkrdunk', 'cardrush'];

    fc.assert(
      fc.property(
        fc.constantFrom(...sources),
        fc.integer({ min: 1, max: 60_000 }),
        fc.integer({ min: 1_000_000, max: 2_000_000_000 }),
        fc.array(fc.integer({ min: 0, max: 120_000 }), { minLength: 2, maxLength: 30 }),
        (source, intervalMs, baseTime, deltas) => {
          resetLocalRateLimiterForTests();

          // Build a monotonically non-decreasing sequence of call timestamps (delta=0 simulates concurrency)
          let currentTime = baseTime;
          const fireInstants: number[] = [];

          for (const delta of deltas) {
            currentTime += delta;
            const delay = reserveLocally(source, intervalMs, currentTime);
            expect(Number.isFinite(delay)).toBe(true);
            expect(delay).toBeGreaterThanOrEqual(0);
            const fireAt = currentTime + delay;
            expect(fireAt).toBeGreaterThanOrEqual(currentTime);
            fireInstants.push(fireAt);
          }

          for (let i = 1; i < fireInstants.length; i++) {
            expect(fireInstants[i] - fireInstants[i - 1]).toBeGreaterThanOrEqual(intervalMs);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('reserveLocally isolates distinct sources and spaces concurrent bursts cleanly', async () => {
    resetLocalRateLimiterForTests();
    const now = 1_700_000_000_000;
    const intervalMs = 5_000;

    // Simulate 5 concurrent callers hitting the same source at the exact same instant
    const delays = await Promise.all(
      Array.from({ length: 5 }, () => Promise.resolve(reserveLocally('pricecharting', intervalMs, now))),
    );
    expect(delays).toEqual([0, 5_000, 10_000, 15_000, 20_000]);

    // A separate source at the same instant is unaffected (delay = 0)
    expect(reserveLocally('snkrdunk', intervalMs, now)).toBe(0);
    expect(reserveLocally('yuyutei', intervalMs, now)).toBe(0);
    expect(reserveLocally('cardrush', intervalMs, now)).toBe(0);
  });

  it('Regression: SnkrDunk grade parser preserves ARS 10+ and .5 grades while skipping unsupported slabs', () => {
    expect(parseSnkrdunkGradedCondition('ARS 10+')).toBe('ars10plus');
    expect(parseSnkrdunkGradedCondition('ARS10+')).toBe('ars10plus');
    expect(parseSnkrdunkGradedCondition('ARS 10')).toBe('ars10');
    expect(parseSnkrdunkGradedCondition('BGS 9.5')).toBe('bgs95');
    expect(parseSnkrdunkGradedCondition('BGS 8.5')).toBe('bgs85');
    expect(parseSnkrdunkGradedCondition('CGC 9.5')).toBe('cgc95');
    expect(parseSnkrdunkGradedCondition('CGC 8.5')).toBe('cgc85');
    expect(parseSnkrdunkGradedCondition('BGS 10 Black Label')).toBe('bgs10bl');
    expect(parseSnkrdunkGradedCondition('BGS Black Label 10')).toBe('bgs10bl');
    expect(parseSnkrdunkGradedCondition('CGC Pristine 10')).toBe('cgc10p');
    expect(parseSnkrdunkGradedCondition('PSA 10 GEM MINT')).toBe('psa10');

    // Unsupported grading companies MUST return null (skipped, NEVER demoted to 'raw')
    expect(parseSnkrdunkGradedCondition('TAG 10')).toBeNull();
    expect(parseSnkrdunkGradedCondition('AGS 10')).toBeNull();
    expect(parseSnkrdunkGradedCondition('SGC 10')).toBeNull();
    expect(parseSnkrdunkGradedCondition('SGC 9.5')).toBeNull();
  });

  it('Regression: TCGCSV variant check uses word-boundary tokens (Spandam/Espeon/Spiritomb pass)', () => {
    expect(isVariantProductName('Spandam')).toBe(false);
    expect(isVariantProductName('Espeon V')).toBe(false);
    expect(isVariantProductName('Spiritomb')).toBe(false);
    expect(isVariantProductName('Wisp')).toBe(false);

    expect(isVariantProductName('Boa Hancock [SP]')).toBe(true);
    expect(isVariantProductName('Monkey.D.Luffy (SP Card)')).toBe(true);
    expect(isVariantProductName('Roronoa Zoro (Alternate Art)')).toBe(true);
    expect(isVariantProductName('Shanks (Manga)')).toBe(true);
    expect(isVariantProductName('Nami (Treasure Rare)')).toBe(true);
  });

  it('Regression: FailedImageTracker applies bounded exponential backoff and clears on success', () => {
    const tracker = new FailedImageTracker();
    const t0 = 1_700_000_000_000;

    const s1 = tracker.recordFailure('card-1', t0);
    expect(s1.attempts).toBe(1);
    expect(s1.nextRetryAt).toBe(t0 + 60_000);
    expect(tracker.isCoolingDown('card-1', t0 + 30_000)).toBe(true);
    expect(tracker.getSkipIds(t0 + 30_000)).toEqual(['card-1']);
    expect(tracker.isCoolingDown('card-1', t0 + 60_001)).toBe(false);

    const s2 = tracker.recordFailure('card-1', t0 + 60_001);
    expect(s2.attempts).toBe(2);
    expect(s2.nextRetryAt - (t0 + 60_001)).toBe(120_000);

    tracker.recordSuccess('card-1');
    expect(tracker.isCoolingDown('card-1', t0 + 60_002)).toBe(false);
    expect(tracker.getSkipIds(t0 + 60_002)).toEqual([]);
  });
});
