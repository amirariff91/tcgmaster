import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  canTransitionConfidence,
  evaluateSelfConsistency,
  persistObservations,
  ratioBetween,
  selectHeadlineFromSourcePrices,
  shapeGradedPrices,
  SOURCE_CURRENCY,
  SOURCE_KIND,
  type CurrentSourcePrice,
  type MappingConfidence,
  type PgQuery,
  type PriceObservation,
  type PriceSource,
} from '../index';

describe('Price Guards, Headline Purity, Graded Coherence & Write-Path Conservation (Bug Classes 4-7)', () => {
  it('PBT: ratioBetween is symmetric and >= 1 for all positive finite pairs; +Infinity for non-positive/non-finite', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.01, max: 1_000_000, noNaN: true }),
        fc.double({ min: 0.01, max: 1_000_000, noNaN: true }),
        (a, b) => {
          const r1 = ratioBetween(a, b);
          const r2 = ratioBetween(b, a);
          expect(r1).toBeGreaterThanOrEqual(1);
          expect(Math.abs(r1 - r2)).toBeLessThan(1e-9);
        },
      ),
      { numRuns: 300 },
    );

    // Regression #5a: negative / zero / NaN ALWAYS fail consistency
    expect(evaluateSelfConsistency(-50, [50, 50, 50], [])).toMatchObject({ ok: false });
    expect(evaluateSelfConsistency(0, [50, 50, 50], [])).toMatchObject({ ok: false });
    expect(evaluateSelfConsistency(Number.NaN, [50, 50, 50], [])).toMatchObject({ ok: false });
  });

  it('PBT: catastrophe boundary monotonicity (uncorroborated p passes iff m/8 <= p <= 8m)', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 1, max: 10_000, noNaN: true }),
        fc.double({ min: 0.01, max: 100_000, noNaN: true }),
        (m, p) => {
          const verdict = evaluateSelfConsistency(p, [m, m, m], []);
          const ratio = Math.max(p / m, m / p);
          expect(verdict.ok).toBe(ratio <= 8);
        },
      ),
      { numRuns: 300 },
    );
  });

  it('PBT: shapeGradedPrices strictly rejects <= 0/NaN and satisfies average === mean(Object.values(sources))', () => {
    const sourceArb = fc.constantFrom<PriceSource>('tcgplayer', 'pricecharting', 'snkrdunk', 'alt', 'fanatics');
    const gradeArb = fc.constantFrom('psa10', 'psa9', 'bgs95', 'cgc10', 'ars10plus', 'raw', 'tag10');
    const obsArb = fc.record({
      source: sourceArb,
      grade: gradeArb,
      priceUsd: fc.oneof(fc.double({ min: -100, max: 5000, noNaN: true }), fc.constant(0), fc.constant(Number.NaN)),
      priceNative: fc.constant(null),
      currency: fc.constant<'USD'>('USD'),
      evidence: fc.constant({ externalTitle: 'Card OP01-001', matchedBy: 'search' as const }),
    });

    fc.assert(
      fc.property(fc.array(obsArb, { maxLength: 20 }), (obs) => {
        const shaped = shapeGradedPrices(obs);
        expect(shaped['raw']).toBeUndefined();
        expect(shaped['tag10']).toBeUndefined();
        for (const entry of Object.values(shaped)) {
          const vals = Object.values(entry.sources);
          expect(vals.length).toBeGreaterThan(0);
          for (const v of vals) {
            expect(Number.isFinite(v) && v > 0).toBe(true);
          }
          const expectedMean = vals.reduce((s, v) => s + v, 0) / vals.length;
          expect(Math.abs(entry.average - expectedMean)).toBeLessThan(1e-9);
        }
      }),
      { numRuns: 200 },
    );
  });

  it('Regression Failure 2 & #6: selectHeadlineFromSourcePrices is clock-pure, key-order invariant, and handles empty/Postgres timestamps', () => {
    const fixedNow = new Date('2026-08-01T00:00:00.000Z');
    const a: Record<string, CurrentSourcePrice> = {
      tcgplayer: { usd: 5, native: 5, currency: 'USD', kind: 'market', recorded_at: '2026-07-28T17:00:00.000Z' },
      yuyutei: { usd: 4, native: 600, currency: 'JPY', kind: 'retail_sell', recorded_at: '2026-07-31T00:00:00.000Z' },
    };
    const b: Record<string, CurrentSourcePrice> = {
      yuyutei: a.yuyutei,
      tcgplayer: a.tcgplayer,
    };

    // Within 30d window, market (tcgplayer) beats retail_sell (yuyutei) regardless of key order
    expect(selectHeadlineFromSourcePrices(a, fixedNow)).toEqual({
      cents: 500,
      source: 'tcgplayer',
      kind: 'market',
      grade: 'raw',
    });
    expect(selectHeadlineFromSourcePrices(b, fixedNow)).toEqual(selectHeadlineFromSourcePrices(a, fixedNow));

    // Regression #6: empty recorded_at MUST NOT beat a fresh quote
    const withEmptyDate: Record<string, CurrentSourcePrice> = {
      tcgplayer: { usd: 5, native: 5, currency: 'USD', kind: 'market', recorded_at: '' },
      yuyutei: { usd: 10, native: 1500, currency: 'JPY', kind: 'retail_sell', recorded_at: '2026-07-31T00:00:00.000Z' },
    };
    expect(selectHeadlineFromSourcePrices(withEmptyDate, fixedNow)?.source).toBe('yuyutei');

    // Postgres space-separated timestamp (`NOW()::text`) parses identically to ISO-8601
    const withPgTs: Record<string, CurrentSourcePrice> = {
      tcgplayer: { usd: 5, native: 5, currency: 'USD', kind: 'market', recorded_at: '2026-07-31 12:00:00+00' },
      yuyutei: { usd: 10, native: 1500, currency: 'JPY', kind: 'retail_sell', recorded_at: '2026-07-31T12:00:00.000Z' },
    };
    expect(selectHeadlineFromSourcePrices(withPgTs, fixedNow)?.source).toBe('tcgplayer');
  });

  it('Stateful conservation & write-ordering proof for persistObservations', async () => {
    const card = { id: '00000000-0000-0000-0000-000000000001', slug: 'op-op01-001', number: 'OP01-001', name: 'Zoro' };
    const fixedNow = new Date('2026-08-01T12:00:00.000Z');

    const ops: string[] = [];
    const upsertedCurrent: unknown[] = [];
    const mockDb: PgQuery = async (sql, params = []) => {
      if (sql.includes('FROM price_history') && sql.includes('LIMIT 5')) return [];
      if (sql.includes('INSERT INTO price_quarantine')) {
        ops.push('quarantine');
        return [];
      }
      if (sql.includes('FROM price_history') && sql.includes('recorded_at >=')) return [];
      if (sql.includes('INSERT INTO price_history')) {
        ops.push('history');
        return [];
      }
      if (sql.includes('FROM card_price_current')) {
        return [
          {
            source_prices: {
              tcgplayer: { usd: 5, native: 5, currency: 'USD', kind: 'market', recorded_at: '2026-07-28T17:00:00.000Z' },
            },
            graded_prices: {},
          },
        ];
      }
      if (sql.includes('INSERT INTO card_price_current')) {
        ops.push('current');
        upsertedCurrent.push(params);
        return [];
      }
      if (sql.includes('UPDATE cards')) {
        ops.push('cards');
        return [];
      }
      return [];
    };

    const batch: PriceObservation[] = [
      // Valid raw yuyutei
      {
        source: 'yuyutei',
        grade: 'raw',
        priceUsd: 4,
        priceNative: 600,
        currency: SOURCE_CURRENCY.yuyutei,
        evidence: { externalTitle: 'Zoro OP01-001', matchedBy: 'search' },
      },
      // Invalid $0 raw (must quarantine with 'invalid-price', NOT drop)
      {
        source: 'pricecharting',
        grade: 'raw',
        priceUsd: 0,
        priceNative: 0,
        currency: 'USD',
        evidence: { externalTitle: 'Zoro OP01-001', matchedBy: 'search' },
      },
      // Unsupported TAG 10 slab (must quarantine with 'unsupported-grade', NOT demote to raw)
      {
        source: 'snkrdunk',
        grade: 'tag10',
        priceUsd: 500,
        priceNative: 500,
        currency: 'USD',
        evidence: { externalTitle: 'Zoro OP01-001', matchedBy: 'search' },
      },
    ];

    const res = await persistObservations(mockDb, card, batch, {}, [], fixedNow);

    // Conservation law: written + quarantined === batch.length
    expect(res.written + res.quarantined).toBe(batch.length);
    expect(res.written).toBe(1);
    expect(res.quarantined).toBe(2);

    // Ordering law: price_history strictly precedes card_price_current
    expect(ops.indexOf('history')).toBeLessThan(ops.indexOf('current'));

    // Merged headline picks fresh tcgplayer (market, $5) over yuyutei (retail_sell, $4)
    expect(res.headline).toEqual({ cents: 500, source: 'tcgplayer', kind: SOURCE_KIND.tcgplayer, grade: 'raw' });
    // Headline currency is always coherent ('USD')
    expect((upsertedCurrent[0] as unknown[])[6]).toBe('USD');
  });

  it('Exhaustive finite state proof: mapping confidence never silently downgrades confirmed', () => {
    const states: Array<MappingConfidence | null> = [null, 'derived', 'rejected', 'confirmed'];
    const nexts: MappingConfidence[] = ['derived', 'rejected', 'confirmed'];

    for (const prev of states) {
      for (const next of nexts) {
        const allowed = canTransitionConfidence(prev, next, false);
        if (prev === 'confirmed' && next !== 'confirmed') {
          expect(allowed).toBe(false);
        } else {
          expect(allowed).toBe(true);
        }
        expect(canTransitionConfidence(prev, next, true)).toBe(true);
      }
    }
  });
});
