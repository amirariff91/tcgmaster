import { numberMatchesOnBoundary, parseCardIdentity } from './card-number';

export interface MatchEvidence {
  externalUrl?: string;
  externalId?: string;
  externalTitle?: string;
  externalSet?: string;
  inStock?: boolean;
  matchedBy: 'search' | 'cached-url' | 'product-id' | 'dictionary';
}

export interface ExpectedIdentity {
  number: string;
  slug?: string;
  name?: string;
}

export type IdentityVerdict =
  | { ok: true }
  | {
      ok: false;
      reason: 'number-mismatch' | 'variant-mismatch' | 'no-evidence' | 'sold-out';
      detail: string;
    };

function urlMatchesNumber(url: string, baseNumber: string): boolean {
  if (numberMatchesOnBoundary(url, baseNumber)) return true;

  const searchableUrl = url
    .replace(/[-_][pr]\d+(?=$|[^a-z0-9])/gi, ' ')
    .replace(/[/?#=&.]/g, ' ');
  return numberMatchesOnBoundary(searchableUrl, baseNumber);
}

/**
 * Safe word-boundary name comparison for direct `product-id` listings (e.g. TCGplayer
 * product pages whose title omits the set number). Rejects single-character substring
 * leaks (`'N'` inside `'Double Colorless Energy'`) and prefix leaks (`'Mew'` inside `'Mewtwo'`).
 */
function directProductNameMatches(expectedName: string, externalTitle: string): boolean {
  const cleanExpected = expectedName.trim().toLowerCase().replace(/\s+/g, ' ');
  const cleanExt = externalTitle.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!cleanExpected || !cleanExt) return false;
  if (cleanExt === cleanExpected) return true;

  const escapedExpected = cleanExpected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Require token boundaries around the full expected card name (prevents 'N' -> 'Energy', 'Mew' -> 'Mewtwo')
  const expectedAsTokens = new RegExp(`(?<![A-Za-z0-9])${escapedExpected}(?![A-Za-z0-9])`, 'i');
  if (expectedAsTokens.test(cleanExt)) return true;

  // Reverse containment only allowed when external title is non-trivial (>= 3 chars) AND on word boundary
  if (cleanExt.length >= 3) {
    const escapedExt = cleanExt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const extAsTokens = new RegExp(`(?<![A-Za-z0-9])${escapedExt}(?![A-Za-z0-9])`, 'i');
    if (extAsTokens.test(cleanExpected)) return true;
  }

  return false;
}

// Word-boundary variant listing detector (prevents substring leaks like 'spandam', 'espeon')
export const VARIANT_LISTING_RE =
  /(?<![A-Za-z0-9])(?:parallel|alt(?:ernate)?\s*art|manga|comic\s*parallel|wanted\s*poster|special\s*card|super\s*parallel|serialized|serial\s*number|serial\s*prize)(?![A-Za-z0-9])|パラレル|コミックパラレル|シリアル|スーパーパラレル/i;

export function assertIdentity(
  expected: ExpectedIdentity,
  evidence: MatchEvidence | null | undefined,
  strict: boolean = true,
): IdentityVerdict {
  if (!evidence || Object.keys(evidence).length === 0 || !evidence.externalTitle?.trim()) {
    return {
      ok: false,
      reason: 'no-evidence',
      detail: 'Matched product evidence is missing its external title.',
    };
  }

  if (strict && evidence.inStock === false) {
    return {
      ok: false,
      reason: 'sold-out',
      detail: 'Matched product is marked sold out.',
    };
  }

  const cardIdentity = parseCardIdentity(expected.number, expected.slug);
  const baseNumber = cardIdentity.baseNumber;
  const titleMatches = numberMatchesOnBoundary(evidence.externalTitle, baseNumber);
  const urlMatches =
    (evidence.matchedBy === 'search' || evidence.matchedBy === 'dictionary') &&
    Boolean(evidence.externalUrl)
      ? urlMatchesNumber(evidence.externalUrl!, baseNumber)
      : false;

  const isDirectProductMatch =
    evidence.matchedBy === 'product-id' &&
    Boolean(expected.name && directProductNameMatches(expected.name, evidence.externalTitle));

  if (!titleMatches && !urlMatches && !isDirectProductMatch) {
    return {
      ok: false,
      reason: 'number-mismatch',
      detail: `Expected card number ${baseNumber} was not found as a token in the matched title or URL.`,
    };
  }

  const isVariant = cardIdentity.kind === 'variant';
  const textToCheck = `${evidence.externalTitle} ${evidence.externalUrl || ''}`;
  const isVariantListing = VARIANT_LISTING_RE.test(textToCheck);

  if (!isVariant && isVariantListing) {
    return {
      ok: false,
      reason: 'variant-mismatch',
      detail: `Base card ${expected.number} rejected variant external listing: "${evidence.externalTitle}"`,
    };
  }

  if (isVariant && !isVariantListing && (evidence.matchedBy === 'search' || evidence.matchedBy === 'dictionary')) {
    return {
      ok: false,
      reason: 'variant-mismatch',
      detail: `Variant card ${expected.number} rejected non-variant external listing: "${evidence.externalTitle}"`,
    };
  }

  return { ok: true };
}
