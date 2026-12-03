import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  classifyCandidate,
  hasVariantKeywordToken,
  selectPriceChartingCandidate,
  type QualifierMeaning,
} from '../index';

const QUALIFIER_MAP = new Map<string, QualifierMeaning>([
  ['foil', 'base_printing'],
  ['holo', 'base_printing'],
  ['sp gold', 'distinct_printing'],
  ['alternate art', 'distinct_printing'],
  ['manga', 'distinct_printing'],
  ['comic parallel', 'distinct_printing'],
  ['wanted poster', 'distinct_printing'],
  ['treasure rare', 'distinct_printing'],
]);

describe('Resolver Logic: Exhaustive Finite Truth-Table & PBTs (Bug Class 1)', () => {
  it('Regression Failure 1: distinct_printing qualifier ("sp gold") returns distinct-printing, NOT shadowed by keyword check', () => {
    const res = classifyCandidate({
      card: { number: 'OP-EB01-041', slug: 'op-eb01-041-ja', name: 'Uta' },
      evidence: {
        externalTitle: 'Uta [SP Gold] OP-EB01-041',
        externalUrl: 'https://www.pricecharting.com/game/one-piece-japanese-extra-booster/uta-sp-gold-op-eb01-041',
        matchedBy: 'search',
      },
      qualifierMap: QUALIFIER_MAP,
      source: 'pricecharting',
    });
    expect(res).toEqual({ action: 'reject', reason: 'distinct-printing:sp gold' });
  });

  it('Regression #1: base cards containing "sp" substring (Spandam, Espeon, Spiritomb, Spoink, Spinda, Vespiquen) are ACCEPTED', () => {
    const trickyBaseNames = [
      'Spandam',
      'Espeon',
      'Espurr',
      'Spiritomb',
      'Spoink',
      'Spinda',
      'Vespiquen',
      'Espathra',
      'Whisper',
      'Spark',
      'Especially',
    ];

    for (const name of trickyBaseNames) {
      expect(hasVariantKeywordToken(`${name} OP03-086`)).toBe(false);
      const res = classifyCandidate({
        card: { number: 'OP03-086', slug: `op-op03-086`, name },
        evidence: {
          externalTitle: `${name} OP03-086`,
          externalUrl: `https://www.pricecharting.com/game/one-piece-card-game/${name.toLowerCase()}-op03-086`,
          matchedBy: 'search',
        },
        qualifierMap: QUALIFIER_MAP,
        source: 'pricecharting',
      });
      expect(res.action).toBe('accept');
    }
  });

  it('PBT: arbitrary base card names with embedded "sp" never trigger false variant rejection', () => {
    fc.assert(
      fc.property(
        fc.stringMatching(/^[A-Za-z]{1,6}$/),
        fc.stringMatching(/^[A-Za-z]{1,6}$/),
        (pre, post) => {
          const word = `${pre}sp${post}`; // e.g. 'aspb', 'espeon' — 'sp' inside a word
          const res = classifyCandidate({
            card: { number: 'OP03-086', slug: 'op-op03-086', name: word },
            evidence: {
              externalTitle: `${word} OP03-086`,
              externalUrl: `https://www.pricecharting.com/game/one-piece-card-game/${word.toLowerCase()}-op03-086`,
              matchedBy: 'search',
            },
            qualifierMap: QUALIFIER_MAP,
            source: 'pricecharting',
          });
          expect(res.action).toBe('accept');
        },
      ),
      { numRuns: 150 },
    );
  });

  it('Exhaustive finite truth-table over qualifierMap x {base, variant} x {ja, en}', () => {
    const langs = [
      { cardSuffix: '-ja', setPath: 'one-piece-japanese-romance-dawn', expectedLangOk: true },
      { cardSuffix: '', setPath: 'one-piece-romance-dawn', expectedLangOk: true },
      { cardSuffix: '-ja', setPath: 'one-piece-romance-dawn', expectedLangOk: false },
      { cardSuffix: '', setPath: 'one-piece-japanese-romance-dawn', expectedLangOk: false },
    ];

    for (const [qualifier, meaning] of QUALIFIER_MAP.entries()) {
      for (const isVariant of [false, true]) {
        for (const lang of langs) {
          const card = isVariant
            ? { number: 'OP01-001_p1', slug: `op-op01-001_p1${lang.cardSuffix}`, name: 'Zoro' }
            : { number: 'OP01-001', slug: `op-op01-001${lang.cardSuffix}`, name: 'Zoro' };

          const res = classifyCandidate({
            card,
            evidence: {
              externalTitle: `Zoro [${qualifier}] OP01-001`,
              externalUrl: `https://www.pricecharting.com/game/${lang.setPath}/zoro-op01-001`,
              matchedBy: 'search',
            },
            qualifierMap: QUALIFIER_MAP,
            source: 'pricecharting',
          });

          if (!lang.expectedLangOk) {
            // Language mismatch must NEVER accept
            expect(res.action).not.toBe('accept');
          } else if (!isVariant && meaning === 'distinct_printing') {
            // Base card must NEVER accept a distinct_printing qualifier
            expect(res.action).not.toBe('accept');
          } else if (isVariant && meaning === 'base_printing') {
            // Variant card must NEVER accept a base_printing listing without variant keyword
            expect(res.action).not.toBe('accept');
          }
        }
      }
    }
  });

  it('Regression #3: tied English accepted candidates return nomatch("ambiguous-match") and never fall through to unrelated rejects', () => {
    const selection = selectPriceChartingCandidate({
      card: { number: 'OP01-001', slug: 'op-op01-001', name: 'Zoro' },
      candidates: [
        { title: 'Zoro OP01-001', url: 'https://www.pricecharting.com/game/one-piece-romance-dawn/zoro-op01-001' },
        { title: 'Roronoa Zoro OP01-001', url: 'https://www.pricecharting.com/game/one-piece-romance-dawn/roronoa-zoro-op01-001' },
        { title: 'Zoro [SP Gold] OP01-001', url: 'https://www.pricecharting.com/game/one-piece-romance-dawn/zoro-sp-op01-001' },
      ],
      qualifierMap: QUALIFIER_MAP,
    });

    expect(selection.action).toBe('nomatch');
    expect(selection.reason).toBe('ambiguous-match');
  });
});
