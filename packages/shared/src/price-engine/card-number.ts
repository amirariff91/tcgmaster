import type { BaseCardNumber, CardIdentity, VariantSuffix } from '../domain/types';

export interface ParsedCardNumber {
  base: string;
  suffix: string | null;
}

// Explicit variant suffix at end: _p1, -p2, _r1, -r3, _alt, _sp, etc.
const EXPLICIT_VARIANT_SUFFIX = /^(.+?)[-_]((?:p\d+|r\d+|alt\d*|sp\d*))$/i;

// Standard code with arbitrary trailing suffix after code: OP01-001_p1, OP-EB01-041_p1, FB01-001-alt, 054/198_p1
const STRUCTURED_CARD_NUMBER = /^([A-Za-z0-9]+(?:-[A-Za-z0-9]+)*-\d+|\d+\/\d+)(?:[-_]([A-Za-z0-9]+))?$/;

const VARIANT_SUFFIX_PATTERN = /^(p\d+|r\d+|alt\d*|sp\d*)$/i;

/**
 * Parses a card number into its trimmed base number and normalized lowercase suffix.
 * Handles:
 *  - Single-hyphen codes: `OP05-119_p2` -> `{ base: 'OP05-119', suffix: 'p2' }`
 *  - Multi-hyphen codes:  `OP-EB01-041_p1` -> `{ base: 'OP-EB01-041', suffix: 'p1' }`
 *  - Fractional numbers:  `054/198_p1` -> `{ base: '054/198', suffix: 'p1' }`
 *  - Whitespace-padded:   `  054  ` -> `{ base: '054', suffix: null }`
 */
export function parseCardNumber(raw: string): ParsedCardNumber {
  const trimmed = raw.trim();
  if (!trimmed) return { base: '', suffix: null };

  const explicit = trimmed.match(EXPLICIT_VARIANT_SUFFIX);
  if (explicit && explicit[1].length > 0) {
    return {
      base: explicit[1],
      suffix: explicit[2].toLowerCase(),
    };
  }

  const structured = trimmed.match(STRUCTURED_CARD_NUMBER);
  if (structured) {
    return {
      base: structured[1],
      suffix: structured[2] ? structured[2].toLowerCase() : null,
    };
  }

  return { base: trimmed, suffix: null };
}

/**
 * Single canonical algebraic parser separating base vs variant cards.
 * Also inspects optional slug when number itself omits the variant suffix (e.g. `op-op05-119_p2-ja`).
 */
export function parseCardIdentity(number: string, slug?: string): CardIdentity {
  const parsed = parseCardNumber(number);
  if (parsed.suffix && VARIANT_SUFFIX_PATTERN.test(parsed.suffix)) {
    return {
      kind: 'variant',
      baseNumber: parsed.base as BaseCardNumber,
      suffix: parsed.suffix as VariantSuffix,
    };
  }

  if (slug) {
    const slugMatch = slug.match(/[-_](p\d+|r\d+)(?=$|[-_](?:ja|en)$)/i);
    if (slugMatch) {
      return {
        kind: 'variant',
        baseNumber: parsed.base as BaseCardNumber,
        suffix: slugMatch[1].toLowerCase() as VariantSuffix,
      };
    }
  }

  return {
    kind: 'base',
    baseNumber: parsed.base as BaseCardNumber,
  };
}

/**
 * Boundary = any non-alphanumeric character or string edge.
 * Works with CJK brackets (`「【L☆】{FB03-078}」`) while rejecting prefix/extension
 * collisions (`OP01-001` inside `OP01-0010` or `XOP01-001`).
 */
export function numberMatchesOnBoundary(text: string, baseNumber: string): boolean {
  const cleanBase = baseNumber.trim();
  if (!cleanBase || !text) return false;

  const escaped = cleanBase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const boundary = new RegExp(`(?<![A-Za-z0-9])${escaped}(?![A-Za-z0-9])`, 'i');
  return boundary.test(text);
}
