import { hasVariantKeywordToken, parseCardNumber, type MatchEvidence } from '@tcgmaster/shared';

const DEFAULT_CATEGORY_ID = 68; // One Piece

interface TcgExtendedData {
  name: string;
  value: string;
}

interface TcgProduct {
  productId: number;
  name: string;
  extendedData?: TcgExtendedData[];
}

interface TcgGroup {
  groupId: number;
  name: string;
  abbreviation?: string;
}

interface TcgPrice {
  productId: number;
  marketPrice?: number;
}

const cachedGroups: Record<number, TcgGroup[]> = {};
const cachedProducts: Record<number, TcgProduct[]> = {};
const cachedPrices: Record<number, TcgPrice[]> = {};

const EXTRA_VARIANT_TOKEN_RE = /(?<![A-Za-z0-9])(?:treasure(?:\s+(?:rare|cup))?|serial)(?![A-Za-z0-9])/i;

/**
 * Word-boundary variant detector replacing fragile `.includes('sp')` substring checks
 * that previously false-rejected base cards like "Spandam", "Espeon", or "Spiritomb".
 */
export function isVariantProductName(name: string): boolean {
  if (!name) return false;
  return hasVariantKeywordToken(name) || EXTRA_VARIANT_TOKEN_RE.test(name);
}

async function getGroups(categoryId: number): Promise<TcgGroup[]> {
  if (cachedGroups[categoryId]) return cachedGroups[categoryId];
  const res = await fetch(`https://tcgcsv.com/tcgplayer/${categoryId}/groups`, {
    headers: { 'User-Agent': 'curl/8.4.0' },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { results?: TcgGroup[] };
  cachedGroups[categoryId] = data.results || [];
  return cachedGroups[categoryId];
}

async function getProducts(categoryId: number, groupId: number): Promise<TcgProduct[]> {
  if (cachedProducts[groupId]) return cachedProducts[groupId];
  const res = await fetch(`https://tcgcsv.com/tcgplayer/${categoryId}/${groupId}/products`, {
    headers: { 'User-Agent': 'curl/8.4.0' },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { results?: TcgProduct[] };
  cachedProducts[groupId] = data.results || [];
  return cachedProducts[groupId];
}

async function getPrices(categoryId: number, groupId: number): Promise<TcgPrice[]> {
  if (cachedPrices[groupId]) return cachedPrices[groupId];
  const res = await fetch(`https://tcgcsv.com/tcgplayer/${categoryId}/${groupId}/prices`, {
    headers: { 'User-Agent': 'curl/8.4.0' },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as { results?: TcgPrice[] };
  cachedPrices[groupId] = data.results || [];
  return cachedPrices[groupId];
}

function matchVariant(
  products: TcgProduct[],
  baseNumber: string,
  suffix: string,
): TcgProduct | null {
  const matchedNumber = products.filter((p) => {
    const numData = p.extendedData?.find((d) => d.name === 'Number');
    return numData && numData.value === baseNumber;
  });

  if (matchedNumber.length === 0) return null;
  if (matchedNumber.length === 1 && !suffix) {
    return isVariantProductName(matchedNumber[0].name) ? null : matchedNumber[0];
  }

  // Never guess variants (suffixed cards must use explicit confirmed mappings)
  if (suffix) {
    return null;
  }

  // Base version strict fallback (only when no variant suffix)
  for (const p of matchedNumber) {
    if (!isVariantProductName(p.name)) {
      return p;
    }
  }

  return null;
}

export interface EnglishPriceResult {
  price: number;
  tcgProductId: number;
  tcgProductName: string;
  evidence: MatchEvidence;
}

function productEvidence(
  product: TcgProduct,
  matchedBy: MatchEvidence['matchedBy'],
  externalSet?: string,
): MatchEvidence {
  const numberData = product.extendedData?.find((data) => data.name === 'Number');
  const productNumber = numberData?.value ? String(numberData.value) : '';
  return {
    externalId: product.productId ? String(product.productId) : undefined,
    externalTitle: [product.name, productNumber].filter(Boolean).join(' '),
    externalSet,
    matchedBy,
  };
}

export async function fetchEnglishPrice(
  query: string,
  setName?: string,
  existingTcgProductId?: string,
  categoryId: number = DEFAULT_CATEGORY_ID,
): Promise<EnglishPriceResult | null> {
  try {
    const groups = await getGroups(categoryId);

    // 1. Direct fetch if existing product ID is known
    if (existingTcgProductId) {
      const numericId = parseInt(existingTcgProductId, 10);
      if (!Number.isNaN(numericId)) {
        let foundGroupId: number | null = null;
        let productMatch: TcgProduct | null = null;
        let productGroupName: string | undefined;

        for (const g of groups) {
          const products = await getProducts(categoryId, g.groupId);
          const p = products.find((item) => item.productId === numericId);
          if (p) {
            foundGroupId = g.groupId;
            productMatch = p;
            productGroupName = g.name;
            break;
          }
        }

        if (foundGroupId && productMatch) {
          const prices = await getPrices(categoryId, foundGroupId);
          const priceData = prices.find((item) => item.productId === numericId);
          if (priceData && priceData.marketPrice && priceData.marketPrice > 0) {
            return {
              price: priceData.marketPrice,
              tcgProductId: numericId,
              tcgProductName: productMatch.name,
              evidence: productEvidence(productMatch, 'product-id', productGroupName),
            };
          }
          return null;
        }
      }
    }

    const parsedQuery = parseCardNumber(query);
    const baseQuery = parsedQuery.base;
    const suffix = parsedQuery.suffix ?? '';

    let groupMatch: TcgGroup | null = null;

    if (setName) {
      const GROUP_ALIASES: Record<string, string> = {
        'the best': 'premium booster -the best-',
        'one piece card the best': 'premium booster -the best-',
      };

      const cleanSetName =
        setName.split(':').pop()?.trim().toLowerCase() || setName.toLowerCase();
      const aliasedName = GROUP_ALIASES[cleanSetName] || cleanSetName;

      groupMatch =
        groups.find(
          (g) =>
            aliasedName.includes(g.name.toLowerCase()) ||
            g.name.toLowerCase().includes(aliasedName),
        ) ?? null;
    }

    if (!groupMatch) {
      const prefixMatch = baseQuery.match(/^([A-Z]+[0-9]+)-/);
      if (prefixMatch) {
        const abbr = prefixMatch[1];
        groupMatch =
          groups.find((g) => g.abbreviation === abbr || g.abbreviation?.includes(abbr)) ?? null;
      }
    }

    let product: TcgProduct | null = null;
    let foundGroupId: number | null = null;

    if (groupMatch) {
      const products = await getProducts(categoryId, groupMatch.groupId);
      product = matchVariant(products, baseQuery, suffix);
      if (product) foundGroupId = groupMatch.groupId;
    }

    if (!product && !groupMatch) {
      for (const g of groups) {
        const products = await getProducts(categoryId, g.groupId);
        product = matchVariant(products, baseQuery, suffix);
        if (product) {
          foundGroupId = g.groupId;
          groupMatch = g;
          break;
        }
      }
    }

    if (!product || !foundGroupId) return null;

    const prices = await getPrices(categoryId, foundGroupId);
    const priceData = prices.find((item) => item.productId === product.productId);

    if (priceData && priceData.marketPrice && priceData.marketPrice > 0) {
      return {
        price: priceData.marketPrice,
        tcgProductId: product.productId,
        tcgProductName: product.name,
        evidence: productEvidence(product, 'search', groupMatch?.name),
      };
    }
  } catch (err) {
    console.error(`TCGCSV fetch error for ${query}:`, err);
  }
  return null;
}

export async function fetchTcgplayerByAnchor(
  externalId: string,
  categoryId: number = DEFAULT_CATEGORY_ID,
): Promise<EnglishPriceResult | null> {
  if (!externalId.trim()) throw new Error('TCGPlayer anchor must be a non-empty product ID');
  return fetchEnglishPrice('', undefined, externalId, categoryId);
}
