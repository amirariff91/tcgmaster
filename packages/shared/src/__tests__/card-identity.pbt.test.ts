import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  assertIdentity,
  numberMatchesOnBoundary,
  parseCardIdentity,
  parseCardNumber,
} from '../index';

const baseCodeArb = fc
  .tuple(
    fc.stringMatching(/^[A-Z]{2,4}$/),
    fc.integer({ min: 1, max: 99 }).map((n) => String(n).padStart(2, '0')),
    fc.integer({ min: 1, max: 999 }).map((n) => String(n).padStart(3, '0')),
  )
  .map(([prefix, setNum, cardNum]) => `${prefix}${setNum}-${cardNum}`);

const multiHyphenCodeArb = fc
  .tuple(
    fc.stringMatching(/^[A-Z]{2}$/),
    fc.stringMatching(/^[A-Z]{2}\d{2}$/),
    fc.integer({ min: 1, max: 999 }).map((n) => String(n).padStart(3, '0')),
  )
  .map(([g, s, n]) => `${g}-${s}-${n}`);

const variantSuffixArb = fc.oneof(
  fc.integer({ min: 1, max: 9 }).map((n) => `p${n}`),
  fc.integer({ min: 1, max: 9 }).map((n) => `r${n}`),
);

describe('Card Number & Identity Invariants (Bug Classes 1 & 2)', () => {
  it('PBT: boundary matcher NEVER matches when extended by leading or trailing alphanumerics', () => {
    fc.assert(
      fc.property(
        baseCodeArb,
        fc.stringMatching(/^[A-Za-z0-9]{1,4}$/),
        (base, ext) => {
          expect(numberMatchesOnBoundary(`${base}${ext}`, base)).toBe(false);
          expect(numberMatchesOnBoundary(`${ext}${base}`, base)).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('PBT: boundary matcher ALWAYS matches surrounded by CJK brackets or punctuation delimiters', () => {
    const delimiters = fc.constantFrom(' ', '[', ']', '【', '】', '{', '}', '「', '」', '/', '(', ')', ',', '#');
    fc.assert(
      fc.property(baseCodeArb, delimiters, delimiters, (base, left, right) => {
        expect(numberMatchesOnBoundary(`モンキー${left}${base}${right}ルフィ`, base)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  it('PBT: parseCardNumber & parseCardIdentity preserve base + suffix for single-hyphen, multi-hyphen, and fractional codes', () => {
    fc.assert(
      fc.property(
        fc.oneof(baseCodeArb, multiHyphenCodeArb),
        variantSuffixArb,
        fc.constantFrom('_', '-'),
        (base, suffix, sep) => {
          const raw = `  ${base}${sep}${suffix}  `;
          const parsed = parseCardNumber(raw);
          expect(parsed.base).toBe(base);
          expect(parsed.suffix).toBe(suffix);

          const id = parseCardIdentity(raw);
          expect(id.kind).toBe('variant');
          expect(id.baseNumber).toBe(base);
          if (id.kind === 'variant') {
            expect(id.suffix).toBe(suffix);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it('Regression #2: multi-hyphen OP-EB01-041_p1 and slash 054/198_p1 and padded strings', () => {
    expect(parseCardNumber('OP-EB01-041_p1')).toEqual({ base: 'OP-EB01-041', suffix: 'p1' });
    expect(parseCardNumber('054/198_p1')).toEqual({ base: '054/198', suffix: 'p1' });
    expect(parseCardNumber('  054  ')).toEqual({ base: '054', suffix: null });

    const verdict = assertIdentity(
      { number: 'OP-EB01-041_p1', name: 'Uta' },
      { externalTitle: 'Uta OP-EB01-041 [Parallel]', matchedBy: 'search' },
    );
    expect(verdict).toEqual({ ok: true });
  });

  it('Regression #7: product-id match rejects single-letter/prefix substring collisions ("N" vs "Energy", "Mew" vs "Mewtwo")', () => {
    expect(
      assertIdentity(
        { number: '101', name: 'N' },
        { externalTitle: 'Double Colorless Energy', matchedBy: 'product-id' },
      ),
    ).toMatchObject({ ok: false, reason: 'number-mismatch' });

    expect(
      assertIdentity(
        { number: '151', name: 'Mew' },
        { externalTitle: 'Mewtwo ex', matchedBy: 'product-id' },
      ),
    ).toMatchObject({ ok: false, reason: 'number-mismatch' });

    expect(
      assertIdentity(
        { number: '001', name: 'Ace' },
        { externalTitle: 'Palace Guard', matchedBy: 'product-id' },
      ),
    ).toMatchObject({ ok: false, reason: 'number-mismatch' });

    // Legitimate exact/token product-id matches still pass
    expect(
      assertIdentity(
        { number: '101', name: 'N' },
        { externalTitle: 'N (Full Art)', matchedBy: 'product-id' },
      ),
    ).toEqual({ ok: true });

    expect(
      assertIdentity(
        { number: '151', name: 'Mew' },
        { externalTitle: 'Mew ex', matchedBy: 'product-id' },
      ),
    ).toEqual({ ok: true });
  });
});
