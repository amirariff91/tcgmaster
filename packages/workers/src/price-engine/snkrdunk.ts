import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';
import {
  hasVariantKeywordToken,
  tryNormalizeGrade,
  type CanonicalGrade,
  type MatchEvidence,
} from '@tcgmaster/shared';
import { getSharedBrowser } from './browser';
import { waitForSourceRateLimit } from './rate-limiter';

export interface SnkrdunkHistoricalSale {
  price: number;
  grade: CanonicalGrade;
  recordedAt: string;
  source: 'snkrdunk';
  conditionTier?: string;
}

export interface SnkrdunkPriceResult {
  price: number;
  gradedPrices?: Record<string, number>;
  historicalSales?: SnkrdunkHistoricalSale[];
  url: string;
  conditionTier?: string | null;
  evidence: MatchEvidence;
}

const SP_OR_WANTED_TOKEN_RE =
  /(?<![A-Za-z0-9])(?:sp|special\s+card|wanted(?:\s+poster)?)(?![A-Za-z0-9])/i;

export function decodeULIDTimestamp(ulid: string): Date {
  const CrockfordBase32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const timePart = ulid.toUpperCase().slice(0, 10);
  if (timePart.length < 10) return new Date();
  let time = 0;
  for (let i = 0; i < 10; i++) {
    const charIndex = CrockfordBase32.indexOf(timePart[i]);
    if (charIndex === -1) return new Date();
    time = time * 32 + charIndex;
  }
  return new Date(time);
}

/**
 * Strictly parse a SnkrDunk graded slab condition string into a closed `CanonicalGrade`.
 * - Preserves `'+'` on `ARS 10+` (`ars10plus`) and decimal `.5` on `9.5`/`8.5`.
 * - Returns `null` for unsupported grading companies (TAG, AGS, SGC) or invalid inputs
 *   so callers SKIP them instead of silently demoting graded slabs to `'raw'`.
 */
export function parseSnkrdunkGradedCondition(rawCondition: string): CanonicalGrade | null {
  const condition = rawCondition.trim();
  if (!condition) return null;

  // Raw single-letter condition tiers (S/A/B/C/D) are handled separately by callers
  if (/^[SABCD]$/i.test(condition)) return null;

  const normalized = condition.replace(/\s+/g, ' ').trim();

  // Check special 10 sub-tiers BEFORE generic tryNormalizeGrade so reversed label orders
  // seen on SnkrDunk ("BGS Black Label 10", "CGC Pristine 10") never collapse to bgs10/cgc10.
  if (
    /^bgs\b/i.test(normalized) &&
    /\bblack\s*label\b/i.test(normalized) &&
    /(?<![0-9.])10(?:\.0)?(?![0-9.])/.test(normalized)
  ) {
    return 'bgs10bl';
  }
  if (
    /^cgc\b/i.test(normalized) &&
    /\b(?:pristine|perfect)\b/i.test(normalized) &&
    /(?<![0-9.])10(?:\.0)?(?![0-9.])/.test(normalized)
  ) {
    return 'cgc10p';
  }

  const direct = tryNormalizeGrade(normalized);
  if (direct && direct !== 'raw') return direct;

  // Supported grading companies only (PSA, BGS, CGC, ARS) — preserve '+' and '.5'
  const match = normalized.match(/^(PSA|BGS|CGC|ARS)\b.*?(\d+(?:\.\d+)?\+?)(?=$|[^0-9.+])/i);
  if (!match) return null;

  const company = match[1].toLowerCase();
  const numericToken = match[2];
  const parsed = tryNormalizeGrade(`${company} ${numericToken}`);
  return parsed && parsed !== 'raw' ? parsed : null;
}

export async function fetchSnkrdunkPrice(
  query: string,
  setName?: string,
): Promise<SnkrdunkPriceResult | null> {
  let page: Awaited<ReturnType<Awaited<ReturnType<typeof getSharedBrowser>>['newPage']>> | undefined;
  try {
    void setName;
    await waitForSourceRateLimit('snkrdunk');

    let rawQuery = query;
    const isUrl = rawQuery.startsWith('http');
    const isVariant = rawQuery.includes('_');

    if (isVariant && !isUrl) {
      console.log(`[SnkrDunk] Refusing to guess variant for query: ${rawQuery}`);
      return null;
    }

    // Direct SnkrDunk product URL path
    if (isUrl && rawQuery.includes('/trading-cards/')) {
      const match = rawQuery.match(/\/trading-cards\/(\d+)/);
      if (!match) return null;

      const productId = match[1];
      const productCode = `SW---${productId}`;
      const HEADERS = {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'application/json',
      };

      const prodRes = await fetch(`https://snkrdunk.com/en/v1/products/${productCode}`, {
        headers: HEADERS,
      });
      const prodData = prodRes.ok
        ? ((await prodRes.json()) as { product?: { name?: string } })
        : {};
      const externalTitle = prodData?.product?.name || 'Snkrdunk Card';

      const listingsRes = await fetch(
        `https://snkrdunk.com/en/v1/products/${productCode}/used-listings?perPage=100&page=1&sortType=latest&isOnlyOnSale=false`,
        { headers: HEADERS },
      );
      if (!listingsRes.ok) return null;

      const listingsData = (await listingsRes.json()) as {
        usedListings?: Array<{
          id?: number | string;
          listingUID?: string;
          condition?: string;
          priceAmount?: number | string;
          isSold?: boolean;
        }>;
      };
      const listings = Array.isArray(listingsData?.usedListings)
        ? listingsData.usedListings
        : [];

      const gradedPrices: Record<string, number> = {};
      const seenSoldGrades = new Set<CanonicalGrade>();
      const rawSoldByTier: Record<string, number> = {};
      const rawAskByTier: Record<string, number> = {};

      const sixMonthsAgo = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);
      const historicalSales: SnkrdunkHistoricalSale[] = [];

      for (const listing of listings) {
        if (typeof listing !== 'object' || listing === null) continue;
        const condition = (listing.condition || 'A').trim();
        const price = Number(listing.priceAmount);
        if (!Number.isFinite(price) || price <= 0) continue;

        const saleDate = listing.listingUID ? decodeULIDTimestamp(listing.listingUID) : null;
        const isWithin6M = saleDate ? saleDate >= sixMonthsAgo : true;
        const isRawCondition = ['S', 'A', 'B', 'C', 'D'].includes(condition.toUpperCase());

        if (isRawCondition) {
          const tier = condition.toUpperCase();
          if (listing.isSold) {
            if (rawSoldByTier[tier] === undefined) {
              rawSoldByTier[tier] = price;
            }
            if (isWithin6M && (tier === 'A' || tier === 'S')) {
              historicalSales.push({
                price,
                grade: 'raw',
                recordedAt: (saleDate || new Date()).toISOString(),
                source: 'snkrdunk',
                conditionTier: tier,
              });
            }
          } else {
            if (rawAskByTier[tier] === undefined || price < rawAskByTier[tier]) {
              rawAskByTier[tier] = price;
            }
          }
        } else {
          // Strict canonical grade parsing: preserves ARS 10+ and .5 grades,
          // skips unsupported companies (TAG/AGS/SGC) instead of demoting to 'raw'.
          const parsedGrade = parseSnkrdunkGradedCondition(condition);
          if (!parsedGrade) continue;

          if (listing.isSold) {
            if (!seenSoldGrades.has(parsedGrade)) {
              seenSoldGrades.add(parsedGrade);
              gradedPrices[parsedGrade] = price;
            }
            if (isWithin6M) {
              historicalSales.push({
                price,
                grade: parsedGrade,
                recordedAt: (saleDate || new Date()).toISOString(),
                source: 'snkrdunk',
                conditionTier: condition,
              });
            }
          } else if (!seenSoldGrades.has(parsedGrade)) {
            if (!gradedPrices[parsedGrade] || price < gradedPrices[parsedGrade]) {
              gradedPrices[parsedGrade] = price;
            }
          }
        }
      }

      let headlinePrice: number | undefined;
      let usedConditionTier: string | undefined;
      const priorityTiers = ['A', 'S', 'B', 'C', 'D'];

      for (const tier of priorityTiers) {
        if (rawSoldByTier[tier] !== undefined) {
          headlinePrice = rawSoldByTier[tier];
          usedConditionTier = tier;
          break;
        }
      }

      if (headlinePrice === undefined) {
        for (const tier of priorityTiers) {
          if (rawAskByTier[tier] !== undefined) {
            headlinePrice = rawAskByTier[tier];
            usedConditionTier = `${tier}-ask`;
            break;
          }
        }
      }

      if (headlinePrice !== undefined || Object.keys(gradedPrices).length > 0) {
        return {
          price: headlinePrice ?? 0,
          ...(Object.keys(gradedPrices).length > 0 ? { gradedPrices } : {}),
          ...(historicalSales.length > 0 ? { historicalSales } : {}),
          url: rawQuery,
          conditionTier: usedConditionTier ?? null,
          evidence: {
            externalUrl: rawQuery,
            externalTitle,
            matchedBy: 'cached-url',
          },
        };
      }
      return null;
    }

    // Search query path
    if (rawQuery.startsWith('http')) {
      try {
        const urlObj = new URL(rawQuery);
        const keyword = urlObj.searchParams.get('keyword');
        if (keyword) {
          rawQuery = keyword;
        }
      } catch {
        // ignore invalid URL
      }
    }

    let suffix = '';
    let baseQuery = rawQuery;
    if (rawQuery.includes('_')) {
      [baseQuery, suffix] = rawQuery.split('_');
    }

    const searchUrl = `https://snkrdunk.com/en/search/result?keyword=${encodeURIComponent(baseQuery)}`;

    const browser = await getSharedBrowser();
    page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });

    await page.goto(searchUrl, { waitUntil: 'networkidle2', timeout: 30000 });
    await new Promise((r) => setTimeout(r, 2000));

    const html = await page.content();
    const $ = cheerio.load(html);

    let selectedResult: Element | null = null;
    let selectedUrl = '';
    let selectedTitle = '';
    const results = $('.product__item-textarea');

    results.each((_, el) => {
      if (selectedResult) return;
      const rawTitle = $(el).find('.product__item-name').text().trim();
      const text = rawTitle.toLowerCase();

      // Exclude English/Chinese/Korean cards
      if (text.includes('[en]') || text.includes('[cn]') || text.includes('[kr]')) return;

      const isParallel =
        text.includes('parallel') || text.includes('-p') || text.includes('alt art');
      const isReprint = text.includes('prb') || text.includes('the best');
      const isManga =
        text.includes('manga') ||
        text.includes('comic') ||
        text.includes('serial') ||
        text.includes('treasure') ||
        text.includes('flagship');
      const isSpOrWanted = SP_OR_WANTED_TOKEN_RE.test(rawTitle);
      const isVariantToken = hasVariantKeywordToken(rawTitle);

      if (suffix === 'p2' || suffix === 'p3' || suffix === 'p4') {
        if (isManga) selectedResult = el;
      } else if (suffix === 'p7' || suffix === 'p8') {
        if (isSpOrWanted) {
          if (suffix === 'p8') {
            if (text.includes('gold')) selectedResult = el;
          } else if (!text.includes('gold')) {
            selectedResult = el;
          }
        }
      } else if (suffix === 'p6') {
        if (text.includes('silver')) selectedResult = el;
      } else if (suffix === 'p1' || suffix.startsWith('p') || suffix === 'alt') {
        if (isParallel && !isManga && !isSpOrWanted) {
          selectedResult = el;
        }
      } else if (suffix.startsWith('r')) {
        if (isReprint) {
          if (suffix === 'r2' && isManga) selectedResult = el;
          else if (suffix === 'r1' && !isManga) selectedResult = el;
          else selectedResult = el;
        }
      } else {
        if (!isVariantToken && !isParallel && !isManga && !isReprint && !isSpOrWanted) {
          selectedResult = el;
        }
      }

      if (selectedResult) {
        selectedTitle = rawTitle;
        const link = $(el).closest('a').attr('href');
        if (link) selectedUrl = 'https://snkrdunk.com' + link;
      }
    });

    if (!selectedResult) return null;

    const priceText = $(selectedResult).find('.product__item-price').text();
    if (priceText) {
      const match = priceText.match(/([0-9.,]+)/);
      if (match) {
        const price = parseFloat(match[1].replace(/,/g, ''));
        if (!Number.isNaN(price) && price > 0) {
          return {
            price,
            url: selectedUrl || searchUrl,
            evidence: {
              externalUrl: selectedUrl || searchUrl,
              externalTitle: selectedTitle,
              matchedBy: 'search',
            },
          };
        }
      }
    }
  } catch (err) {
    console.error(`Snkrdunk fetch error for ${query}:`, err);
  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
  return null;
}
