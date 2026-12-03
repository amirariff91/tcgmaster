import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  calculatePriceChange24h,
  calculateTrendingScore,
  CANONICAL_ORIGIN,
  convertPrice,
  evaluateAlertTrigger,
  formatCompactCurrency,
  parsePositivePriceCents,
  safeRedirect,
  SUPPORTED_CURRENCIES,
  verifyCronSecret,
  type ExchangeRates,
} from '../index';

describe('Currency, Trending, Alerts & Security Invariants (Bug Classes 9 & 10)', () => {
  it('PBT: convertPrice never collapses to 0 on corrupt rate=0 and formatCompactCurrency is finite & sign-symmetric', () => {
    const currArb = fc.constantFrom(...SUPPORTED_CURRENCIES);
    fc.assert(
      fc.property(fc.double({ min: 0.01, max: 50_000_000, noNaN: true }), currArb, (usd, curr) => {
        const corruptRates: ExchangeRates = {
          base: 'USD',
          date: '2026-12-03',
          rates: { USD: 1, EUR: 0, GBP: -1, JPY: Number.NaN, CAD: 0, AUD: 0, MYR: 0 },
        };
        const conv = convertPrice(usd, curr, corruptRates);
        expect(Number.isFinite(conv.amount)).toBe(true);
        expect(conv.amount).toBeGreaterThan(0);
        expect(conv.formatted).not.toBe('N/A');

        const posCompact = formatCompactCurrency(usd, curr);
        const negCompact = formatCompactCurrency(-usd, curr);
        expect(posCompact).not.toContain('Infinity');
        expect(posCompact).not.toContain('NaN');
        if (usd >= 1000) {
          expect(negCompact).toBe(`-${posCompact}`);
        }
      }),
      { numRuns: 200 },
    );

    expect(formatCompactCurrency(-2500, 'USD')).toBe('-$2.5K');
    expect(formatCompactCurrency(Number.POSITIVE_INFINITY, 'USD')).toBe('N/A');
  });

  it('Regression #14a-b: calculatePriceChange24h is order-independent & not masked by newer graded tick; trending score always finite in [0, 1]', () => {
    const ticks = [
      { price: 10, recorded_at: '2026-12-02T05:00:00Z', source: 'tcgplayer', grade: 'raw' },
      { price: 15, recorded_at: '2026-12-03T05:00:00Z', source: 'tcgplayer', grade: 'raw' },
      { price: 200, recorded_at: '2026-12-03T06:00:00Z', source: 'alt', grade: 'psa10' },
    ];
    expect(calculatePriceChange24h(ticks)).toBe(50);
    expect(calculatePriceChange24h([...ticks].reverse())).toBe(50);

    fc.assert(
      fc.property(
        fc.oneof(fc.double(), fc.constant(null), fc.constant(Number.NaN), fc.constant(Number.POSITIVE_INFINITY)),
        fc.oneof(fc.double(), fc.constant(null), fc.constant(Number.NaN)),
        fc.oneof(fc.double(), fc.constant(null), fc.constant(Number.NaN)),
        fc.oneof(fc.double(), fc.constant(null), fc.constant(Number.NaN)),
        (p24, p7, s24, c24) => {
          const score = calculateTrendingScore(p24, p7, s24, c24);
          expect(Number.isFinite(score)).toBe(true);
          expect(score).toBeGreaterThanOrEqual(0);
          expect(score).toBeLessThanOrEqual(1);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('PBT & Regression #12b: evaluateAlertTrigger never divides by zero or produces NaN/Infinity', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.double(), fc.constant(0), fc.constant(null)),
        fc.oneof(fc.double(), fc.constant(0), fc.constant(null)),
        fc.double({ min: -10, max: 200 }),
        fc.constantFrom<'up' | 'down' | 'both'>('up', 'down', 'both'),
        (baselinePrice, currentPrice, thresholdPercent, direction) => {
          const res = evaluateAlertTrigger({ baselinePrice, currentPrice, thresholdPercent, direction });
          if (res.percentChange !== null) {
            expect(Number.isFinite(res.percentChange)).toBe(true);
          }
          if (!baselinePrice || baselinePrice <= 0 || !currentPrice || currentPrice <= 0) {
            expect(res.triggered).toBe(false);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it('PBT & Regression #21: safeRedirect ALWAYS preserves CANONICAL_ORIGIN over arbitrary adversarial strings', () => {
    const adversarial = [
      '/\\evil.com',
      '//evil.com',
      '///evil.com',
      '/%09/evil.com',
      'https://evil.com',
      'javascript:alert(1)',
      ' /\\evil.com',
      '/collection\r\nSet-Cookie: a=b',
      '\\evil.com',
    ];
    for (const payload of adversarial) {
      const safe = safeRedirect(payload);
      expect(new URL(safe, CANONICAL_ORIGIN).origin).toBe(CANONICAL_ORIGIN);
      expect(safe.startsWith('/') && !safe.startsWith('//')).toBe(true);
    }

    fc.assert(
      fc.property(fc.string(), (raw) => {
        const safe = safeRedirect(raw);
        const resolved = new URL(safe, CANONICAL_ORIGIN);
        expect(resolved.origin).toBe(CANONICAL_ORIGIN);
        expect(resolved.protocol).toBe('https:');
        expect(safe.startsWith('/')).toBe(true);
        expect(safe.startsWith('//')).toBe(false);
      }),
      { numRuns: 500 },
    );
  });

  it('Regression #23: verifyCronSecret is constant-time and parsePositivePriceCents rejects negatives & ranges', () => {
    expect(verifyCronSecret('Bearer super-secret', 'super-secret')).toBe(true);
    expect(verifyCronSecret('Bearer wrong', 'super-secret')).toBe(false);
    expect(verifyCronSecret(null, 'super-secret')).toBe(false);
    expect(verifyCronSecret('Bearer ', '')).toBe(false);

    expect(parsePositivePriceCents('-50')).toBeNull();
    expect(parsePositivePriceCents('$10-$20')).toBeNull();
    expect(parsePositivePriceCents('0')).toBeNull();
    expect(parsePositivePriceCents('$12.50')).toBe(1250);
    expect(parsePositivePriceCents('1,299.99')).toBe(129999);
  });
});
