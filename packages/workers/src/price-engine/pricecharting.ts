import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';
import { tryNormalizeGrade, type CanonicalGrade, type MatchEvidence } from '@tcgmaster/shared';
import { getSharedBrowser } from './browser';
import { waitForSourceRateLimit } from './rate-limiter';

/** Strip punctuation/spacing so "OP16-067" and "Tsuru OP16-067" compare cleanly. */
function normalizeToken(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/**
 * Variant printings use BOTH separators in this catalogue: One Piece writes
 * "OP05-119_p4" and Dragon Ball writes "E01-08-p1".
 */
const VARIANT_SUFFIX = /[-_][pr]\d+$/i;

function titleHasNumberToken(rawTitle: string, wantedNumber: string): boolean {
  if (!wantedNumber) return false;
  return rawTitle.trim().split(/\s+/).some((t) => normalizeToken(t) === wantedNumber);
}

/** A bracketed qualifier ("[SP Gold]", "[Holo]") marks a specific printing, not the base card. */
function isQualifiedPrinting(rawTitle: string): boolean {
  return /\[[^\]]*\]/.test(rawTitle);
}

function parsePrice(text: string): number | undefined {
  const match = text.match(/([0-9.,]+)/);
  if (!match) return undefined;
  const value = parseFloat(match[1].replace(/,/g, ''));
  return Number.isNaN(value) || value <= 0 ? undefined : value;
}

function readGradedPrices($: cheerio.CheerioAPI): Record<string, number> {
  const gradedPrices: Record<string, number> = {};

  // 1. Classic table format (#full-prices tr, #price_data tr)
  $('#full-prices tr, #price_data tr').each((_, row) => {
    const label = $(row).find('td.label').text().replace(/\s+/g, ' ').trim();
    const canonical = tryNormalizeGrade(label);

    if (!canonical || canonical === 'raw' || gradedPrices[canonical] !== undefined) return;

    const price = parsePrice($(row).find('td.price').text());
    if (price !== undefined) {
      gradedPrices[canonical] = price;
    }
  });

  // 2. Modern product price grid layout (cell IDs on td/div)
  const cellMappings: Record<string, CanonicalGrade> = {
    manual_only_price: 'psa10',
    graded_price: 'psa9',
    box_only_price: 'bgs95',
    new_price: 'psa8',
  };

  for (const [cellId, gradeKey] of Object.entries(cellMappings)) {
    if (gradedPrices[gradeKey] === undefined) {
      const priceText = $(`#${cellId} span.price, #${cellId} .price, #${cellId} span.js-price`)
        .first()
        .text();
      const p = parsePrice(priceText);
      if (p !== undefined) {
        gradedPrices[gradeKey] = p;
      }
    }
  }

  return gradedPrices;
}

export interface PriceChartingResult {
  price: number;
  gradedPrices?: Record<string, number>;
  evidence: MatchEvidence;
}

export interface PriceChartingScrapedCandidate {
  title: string;
  url: string;
  price?: number;
  gradedPrices?: Record<string, number>;
}

function readProductPage(
  $: cheerio.CheerioAPI,
  externalUrl: string,
  matchedBy: MatchEvidence['matchedBy'],
  wantedNumber?: string,
): PriceChartingResult | null {
  const heading = $('h1').first().text().trim();
  // Only reject bracketed variants if we are guessing from search results.
  // If explicitly mapped (cached-url), trust the URL.
  if (
    wantedNumber &&
    matchedBy !== 'cached-url' &&
    (!titleHasNumberToken(heading, wantedNumber) || isQualifiedPrinting(heading))
  ) {
    return null;
  }

  const productPrice = parsePrice($('#used_price').find('.price').first().text());
  const externalSet = $('.console, .platform, .system, .set').first().text().trim() || undefined;
  const gradedPrices = readGradedPrices($);

  if (productPrice === undefined && Object.keys(gradedPrices).length === 0) {
    return null;
  }

  return {
    price: productPrice ?? 0,
    ...(Object.keys(gradedPrices).length > 0 ? { gradedPrices } : {}),
    evidence: {
      externalTitle: heading,
      externalUrl,
      matchedBy,
      ...(externalSet ? { externalSet } : {}),
    },
  };
}

export async function fetchPriceChartingByAnchor(
  productUrl: string,
): Promise<PriceChartingResult | null> {
  let page: Awaited<ReturnType<Awaited<ReturnType<typeof getSharedBrowser>>['newPage']>> | undefined;

  try {
    await waitForSourceRateLimit('pricecharting');

    const browser = await getSharedBrowser();
    page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(productUrl, { waitUntil: 'networkidle2', timeout: 60000 });
    await new Promise((r) => setTimeout(r, 1000));

    const html = await page.content();
    return readProductPage(cheerio.load(html), productUrl, 'cached-url');
  } catch (err) {
    console.error(`PriceCharting anchor fetch error for ${productUrl}:`, err);
  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
  return null;
}

export async function searchPriceChartingCandidates(
  query: string,
): Promise<PriceChartingScrapedCandidate[]> {
  let page: Awaited<ReturnType<Awaited<ReturnType<typeof getSharedBrowser>>['newPage']>> | undefined;

  try {
    await waitForSourceRateLimit('pricecharting');

    const searchUrl = `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(query.trim())}`;
    const browser = await getSharedBrowser();
    page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(searchUrl, { waitUntil: 'networkidle2', timeout: 60000 });
    await new Promise((r) => setTimeout(r, 1000));

    const html = await page.content();
    const $ = cheerio.load(html);
    const results = $('table#games_table tbody tr');
    const pageUrl = page.url();

    if (results.length === 0) {
      const title = $('h1').first().text().trim();
      const price = parsePrice($('#used_price').find('.price').first().text());
      const gradedPrices = readGradedPrices($);

      return [
        {
          title,
          url: pageUrl,
          ...(price !== undefined ? { price } : {}),
          ...(Object.keys(gradedPrices).length > 0 ? { gradedPrices } : {}),
        },
      ];
    }

    return results.toArray().map((row) => {
      const title = $(row).find('td.title a').text().trim();
      const href = $(row).find('td.title a').attr('href');
      const url = href ? new URL(href, pageUrl).toString() : pageUrl;
      const price = parsePrice($(row).find('td.price.used_price span.js-price').text());
      const psa10Price = parsePrice($(row).find('td.price.grade10_price span.js-price').text());

      return {
        title,
        url,
        ...(price !== undefined ? { price } : {}),
        ...(psa10Price !== undefined ? { gradedPrices: { psa10: psa10Price } } : {}),
      };
    });
  } catch (err) {
    console.error(`PriceCharting candidate search error for ${query}:`, err);
  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }

  return [];
}

export async function fetchPriceChartingPrice(query: string): Promise<PriceChartingResult | null> {
  let page: Awaited<ReturnType<Awaited<ReturnType<typeof getSharedBrowser>>['newPage']>> | undefined;

  const [numberToken = '', ...restTokens] = query.trim().split(/\s+/);
  const isVariant = VARIANT_SUFFIX.test(numberToken);
  if (isVariant) return null;

  const baseQuery = [numberToken, ...restTokens].join(' ');

  try {
    await waitForSourceRateLimit('pricecharting');

    const searchUrl = `https://www.pricecharting.com/search-products?type=prices&q=${encodeURIComponent(baseQuery)}`;

    const browser = await getSharedBrowser();
    page = await browser.newPage();

    await page.setViewport({ width: 1280, height: 800 });
    await page.goto(searchUrl, { waitUntil: 'networkidle2', timeout: 60000 });
    await new Promise((r) => setTimeout(r, 1000));

    const html = await page.content();
    const $ = cheerio.load(html);

    let selectedResult: Element | null = null;
    const results = $('table#games_table tbody tr');
    const wantedNumber = normalizeToken(numberToken);

    if (results.length === 0) {
      return readProductPage(cheerio.load(html), page.url(), 'search', wantedNumber);
    }

    results.each((_, el) => {
      if (selectedResult) return;
      const rawTitle = $(el).find('td.title a').text().trim();

      if (!titleHasNumberToken(rawTitle, wantedNumber)) return;
      if (isQualifiedPrinting(rawTitle)) return;

      selectedResult = el;
    });

    if (!selectedResult) return null;

    let rawPrice: number | undefined;
    const gradedPrices: Record<string, number> = {};

    const priceText = $(selectedResult).find('td.price.used_price span.js-price').text();
    if (priceText) {
      const p = parsePrice(priceText);
      if (p !== undefined) rawPrice = p;
    }

    const psaText = $(selectedResult).find('td.price.grade10_price span.js-price').text();
    if (psaText) {
      const p = parsePrice(psaText);
      if (p !== undefined) gradedPrices.psa10 = p;
    }

    if (rawPrice !== undefined) {
      const rawTitle = $(selectedResult).find('td.title a').text().trim();
      const href = $(selectedResult).find('td.title a').attr('href');
      const externalSet =
        $(selectedResult).find('td.console, td.platform, td.system, td.set').text().trim() ||
        undefined;
      const externalUrl = href
        ? new URL(href, 'https://www.pricecharting.com').toString()
        : undefined;
      return {
        price: rawPrice,
        ...(Object.keys(gradedPrices).length > 0 ? { gradedPrices } : {}),
        evidence: {
          externalTitle: rawTitle,
          externalUrl,
          externalSet,
          matchedBy: 'search',
        },
      };
    }
  } catch (err) {
    console.error(`PriceCharting fetch error for ${query}:`, err);
  } finally {
    if (page) {
      await page.close().catch(() => {});
    }
  }
  return null;
}
