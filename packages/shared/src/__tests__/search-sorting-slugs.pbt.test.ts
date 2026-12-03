import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  buildCardPath,
  compareSetsForGame,
  formatDisplayNumber,
  isValidCardPath,
  paginateSlice,
  parseSearchQuery,
  sortSetsForGame,
  type SetSortItem,
} from '../index';

const setItemArb: fc.Arbitrary<SetSortItem> = fc.record({
  id: fc.stringMatching(/^[a-z0-9]{1,8}$/),
  name: fc.oneof(
    fc.string({ minLength: 1, maxLength: 20 }),
    fc.constantFrom('OP-01 Romance Dawn', 'EB-01 Memorial', 'PRB-01', 'ST-01', 'FB01 Awakened Pulse', 'SB01', 'FS01'),
  ),
  slug: fc.oneof(
    fc.stringMatching(/^[a-z0-9-]{2,15}$/),
    fc.constantFrom('op-op-01', 'op-op-10', 'op-eb-01', 'op-prb-01', 'op-st-01', 'dbfw-fb01', 'dbfw-fb10'),
  ),
  release_date: fc.oneof(
    fc.constant(null),
    fc.constant('TBD'),
    fc.constant('invalid-date'),
    fc.integer({ min: 1998, max: 2027 }).map((y) => `${y}-06-15`),
  ),
  priority: fc.oneof(fc.constant(null), fc.constant(undefined), fc.integer({ min: -10, max: 100 })),
});

const gameSlugArb = fc.constantFrom('pokemon', 'one-piece', 'dbfw', 'riftbound', 'boboiboy', 'other');

describe('Search, Sorting Strict Weak Order, Pagination & Slugs (Bug Class 8)', () => {
  it('PBT: compareSetsForGame satisfies mathematical strict weak ordering (irreflexivity, antisymmetry, transitivity)', () => {
    fc.assert(
      fc.property(gameSlugArb, setItemArb, setItemArb, setItemArb, (game, a, b, c) => {
        // Irreflexivity
        expect(compareSetsForGame(a, a, game)).toBe(0);

        // Antisymmetry
        const ab = Math.sign(compareSetsForGame(a, b, game));
        const ba = Math.sign(compareSetsForGame(b, a, game));
        expect(ab).toBe(-ba);

        // Transitivity
        const bc = Math.sign(compareSetsForGame(b, c, game));
        const ac = Math.sign(compareSetsForGame(a, c, game));
        if (ab <= 0 && bc <= 0) {
          expect(ac).toBeLessThanOrEqual(0);
        }
        if (ab >= 0 && bc >= 0) {
          expect(ac).toBeGreaterThanOrEqual(0);
        }
      }),
      { numRuns: 500 },
    );
  });

  it('Regression #19: permutation invariance on mixed null-priority & release_date triples', () => {
    const A: SetSortItem = { id: 'a', name: 'A', slug: 'a', priority: 10, release_date: '2020-01-01' };
    const B: SetSortItem = { id: 'b', name: 'B', slug: 'b', priority: null, release_date: '2022-01-01' };
    const C: SetSortItem = { id: 'c', name: 'C', slug: 'c', priority: 1, release_date: '2024-01-01' };

    const perms = [
      [A, B, C],
      [A, C, B],
      [B, A, C],
      [B, C, A],
      [C, A, B],
      [C, B, A],
    ];
    const expected = sortSetsForGame(perms[0], 'other').map((x) => x.id);
    expect(expected).toEqual(['a', 'c', 'b']); // priority 10 > priority 1 > unprioritized
    for (const p of perms) {
      expect(sortSetsForGame(p, 'other').map((x) => x.id)).toEqual(expected);
    }
  });

  it('PBT: paginateSlice is complete (union of pages === full set) with zero empty-page hasMore:true gaps', () => {
    fc.assert(
      fc.property(
        fc.array(fc.integer(), { maxLength: 120 }),
        fc.integer({ min: 1, max: 35 }),
        (items, pageSize) => {
          const collected: number[] = [];
          const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
          for (let page = 1; page <= totalPages + 2; page++) {
            const res = paginateSlice(items, page, pageSize);
            if (res.slice.length === 0) {
              expect(res.hasMore).toBe(false);
            }
            collected.push(...res.slice);
          }
          expect(collected).toEqual(items);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('Regression #18: NLP parser preserves codes, fractions, multi-word rarities, and non-keyword words', () => {
    const op = parseSearchQuery('OP01-151');
    expect(op.cardNumber).toBe('OP01-151');
    expect(op.setName).toBeNull();

    const frac = parseSearchQuery('Mew 151/165');
    expect(frac.cardName).toBe('mew');
    expect(frac.cardNumber).toBe('151');
    expect(frac.setName).toBeNull();

    const sr = parseSearchQuery('Charizard secret rare');
    expect(sr.rarity).toBe('secret rare');
    expect(sr.cardName).toBe('charizard');

    const unc = parseSearchQuery('Uncommon Pikachu');
    expect(unc.rarity).toBe('uncommon');
    expect(unc.cardName).toBe('pikachu');

    const terror = parseSearchQuery('Terror');
    expect(terror.variant).toBeNull();
    expect(terror.cardName).toBe('terror');

    const keepsake = parseSearchQuery('Keepsake');
    expect(keepsake.gradingCompany).toBeNull();
    expect(keepsake.cardName).toBe('keepsake');

    const flying = parseSearchQuery('Flying Pikachu');
    expect(flying.cardName).toBe('flying pikachu');
  });

  it('PBT & Regression #16 & #20: canonical CardPath has exactly 3 clean segments and SV-P001 is preserved', () => {
    const segArb = fc.stringMatching(/^[a-z0-9][a-z0-9_-]{0,20}$/);
    fc.assert(
      fc.property(segArb, segArb, segArb, (g, s, c) => {
        const path = buildCardPath(g, s, c);
        expect(isValidCardPath(path)).toBe(true);
        expect(path.split('/')).toEqual([g, s, c]);
      }),
      { numRuns: 150 },
    );

    expect(() => buildCardPath('pokemon', 'undefined', 'sv1-001')).toThrow();
    expect(isValidCardPath('pokemon/undefined/pokemon/sv1/sv1-001')).toBe(false);

    // Regression #20: promo prefix preserved, variant suffix stripped
    expect(formatDisplayNumber('pokemon', 'SV-P001')).toBe('SV-P001');
    expect(formatDisplayNumber('one-piece', 'EB01-003_p2')).toBe('EB01-003');
  });
});
