import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  CANONICAL_GRADES,
  CANONICAL_GRADE_SET,
  getGradeColor,
  gradeKeyCandidates,
  lookupGraded,
  normalizeGrade,
  tryNormalizeGrade,
} from '../index';

describe('Grade Vocabulary Formal Invariants (Bug Class 3)', () => {
  it('PBT: normalizeGrade is strictly idempotent, closed in CANONICAL_GRADES, and <= 10 chars (VARCHAR(10))', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.integer({ min: -1000, max: 1_000_000 }),
          fc.double(),
          fc.constant(null),
          fc.constant(undefined),
          fc.constantFrom(...CANONICAL_GRADES, 'ARS 10+', 'ars-10plus', 'tag10', 'sgc10', 'psa1000', '1234567890'),
        ),
        (input) => {
          const g1 = normalizeGrade(input as string | number | null | undefined);
          const g2 = normalizeGrade(g1);
          expect(CANONICAL_GRADE_SET.has(g1)).toBe(true);
          expect(g1.length).toBeLessThanOrEqual(10);
          expect(g2).toBe(g1);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('Exhaustive roundtrip: EVERY CanonicalGrade and EVERY gradeKeyCandidates alias normalizes & looks up identically', () => {
    for (const g of CANONICAL_GRADES) {
      expect(g.length).toBeLessThanOrEqual(10);
      expect(tryNormalizeGrade(g)).toBe(g);
      expect(normalizeGrade(g)).toBe(g);

      for (const alias of gradeKeyCandidates(g)) {
        expect(tryNormalizeGrade(alias)).toBe(g);
        expect(lookupGraded({ [alias]: 123.45 }, g)).toBe(123.45);
      }
    }
  });

  it('Regression #11a-d: ARS 10+ idempotency, unsupported graded slabs return null (not raw), and getGradeColor works on psa10', () => {
    // 11a: idempotency on ARS 10+
    const once = normalizeGrade('ARS 10+');
    expect(once).toBe('ars10plus');
    expect(normalizeGrade(once)).toBe('ars10plus');
    expect(tryNormalizeGrade('ars-10plus')).toBe('ars10plus');

    // 11b: domain escape & unsupported companies NEVER demote to 'raw' via tryNormalizeGrade
    expect(tryNormalizeGrade('psa1000')).toBeNull();
    expect(tryNormalizeGrade('1234567890')).toBeNull();
    expect(tryNormalizeGrade('tag10')).toBeNull();
    expect(tryNormalizeGrade('sgc10')).toBeNull();
    expect(tryNormalizeGrade('ags10')).toBeNull();
    expect(tryNormalizeGrade('PSA 10 GEM MINT')).toBe('psa10');
    expect(tryNormalizeGrade('BGS 10 Black Label')).toBe('bgs10bl');

    // 11d: getGradeColor on canonical grades
    expect(getGradeColor('psa10')).toBe('text-emerald-500');
    expect(getGradeColor('ars10plus')).toBe('text-emerald-500');
    expect(getGradeColor('bgs95')).toBe('text-green-500');
    expect(getGradeColor('raw')).toBe('text-gray-500');
  });
});
