import * as cheerio from 'cheerio';
import type { Element } from 'domhandler';
import { parseCardNumber, type MatchEvidence } from '@tcgmaster/shared';
import { waitForSourceRateLimit } from './rate-limiter';

// JPY to USD conversion rate — update periodically (~157 as of mid-2026).
const JPY_TO_USD = 157;

export interface JapanesePriceResult {
  price: number;
  url: string;
  evidence: MatchEvidence;
}

export async function fetchYuyuteiByAnchor(url: string): Promise<JapanesePriceResult | null> {
  if (!url.startsWith('http') || !url.includes('/sell/opc/card/')) {
    throw new Error(`Yuyutei anchor must contain /sell/opc/card/: ${url}`);
  }
  return fetchJapanesePrice(url);
}

export async function fetchJapanesePrice(
  query: string,
  setName?: string,
): Promise<JapanesePriceResult | null> {
  try {
    void setName;
    await waitForSourceRateLimit('yuyutei');

    let rawQuery = query;
    const isUrl = rawQuery.startsWith('http');
    const isVariant = !isUrl && parseCardNumber(rawQuery).suffix !== null;

    if (isVariant && !isUrl) {
      console.log(`[Yuyutei] Refusing to guess variant for query: ${rawQuery}`);
      return null;
    }

    // Exact Yuyutei product URL
    if (isUrl && rawQuery.includes('/sell/opc/card/')) {
      const response = await fetch(rawQuery, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
        },
      });
      if (!response.ok) return null;

      const html = await response.text();
      const $ = cheerio.load(html);

      const priceText = $('.lhs.mt-0').text() || $('body').text().replace(/\s+/g, ' ');
      const match = priceText.match(/([0-9,]+)\s*円/);
      if (match) {
        const priceJpy = parseInt(match[1].replace(/,/g, ''), 10);
        if (!Number.isFinite(priceJpy) || priceJpy <= 0) return null;

        const pageText = $('body').text().replace(/\s+/g, ' ');
        const soldOut =
          $('.soldout, .sold-out, .sold_out, [class*="soldout"], [class*="sold-out"]').length >
            0 || /売り切れ|在庫なし|在庫\s*[:：]\s*[×✕]|SOLD\s*OUT/i.test(pageText);
        const numberBadge = pageText.match(/[A-Za-z0-9]{2,5}-\d{2,3}/)?.[0] ?? '';
        const heading =
          $('h1').first().text().trim() ||
          $('.card-product-name, .product-name, .card-name, .item-name').first().text().trim();
        const externalTitle = `${heading} ${numberBadge}`.trim();

        return {
          price: parseFloat((priceJpy / JPY_TO_USD).toFixed(2)),
          url: rawQuery,
          evidence: {
            externalUrl: rawQuery,
            externalTitle,
            inStock: soldOut ? false : undefined,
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
        const searchWord = urlObj.searchParams.get('search_word');
        if (searchWord) {
          rawQuery = searchWord;
        }
      } catch {
        // ignore invalid URL
      }
    }

    const parsedQuery = parseCardNumber(rawQuery);
    const baseQuery = parsedQuery.base;
    const suffix = parsedQuery.suffix ?? '';

    const searchUrl = `https://yuyu-tei.jp/sell/opc/s/search?search_word=${encodeURIComponent(baseQuery)}`;
    const response = await fetch(searchUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      },
    });

    if (!response.ok) return null;

    const html = await response.text();
    const $ = cheerio.load(html);

    let selectedProduct: Element | null = null;
    let selectedUrl = '';

    $('.card-product').each((_, el) => {
      if (selectedProduct) return;

      const text = $(el).text().trim();

      if (suffix === 'p2' || suffix === 'p3' || suffix === 'p4') {
        if (
          text.includes('スーパーパラレル') ||
          text.includes('スペシャル') ||
          text.includes('コミック') ||
          text.includes('トレジャー') ||
          text.includes('フラッグシップ') ||
          text.includes('シリアル')
        ) {
          selectedProduct = el;
        }
      } else if (suffix === 'p7' || suffix === 'p8') {
        if (text.includes('スペシャル') || text.includes('手配書')) {
          if (suffix === 'p8') {
            if (text.includes('ゴールド') || text.includes('金')) selectedProduct = el;
          } else if (!text.includes('ゴールド') && !text.includes('金')) {
            selectedProduct = el;
          }
        }
      } else if (suffix === 'p6') {
        if (text.includes('銀パラレル') || (text.includes('銀') && text.includes('パラレル'))) {
          selectedProduct = el;
        }
      } else if (suffix === 'p1' || suffix.startsWith('p')) {
        if (
          text.includes('パラレル') &&
          !text.includes('スーパーパラレル') &&
          !text.includes('(PRB)') &&
          !text.includes('スペシャル') &&
          !text.includes('トレジャー') &&
          !text.includes('手配書')
        ) {
          selectedProduct = el;
        }
      } else if (suffix.startsWith('r')) {
        if (text.includes('(PRB)')) {
          if (suffix === 'r2' && text.includes('スーパーパラレル')) selectedProduct = el;
          else if (suffix === 'r1' && !text.includes('スーパーパラレル')) selectedProduct = el;
          else selectedProduct = el;
        }
      } else if (!text.includes('パラレル') && !text.includes('(PRB)')) {
        selectedProduct = el;
      }

      if (selectedProduct) {
        const link = $(el).find('a').attr('href');
        if (link) {
          selectedUrl = link.startsWith('http') ? link : 'https://yuyu-tei.jp' + link;
        }
      }
    });

    if (!selectedProduct) return null;

    const priceText = $(selectedProduct).text().replace(/\s+/g, ' ');
    const match = priceText.match(/([0-9,]+)\s*円/);
    if (match) {
      const priceJpy = parseInt(match[1].replace(/,/g, ''), 10);
      if (!Number.isFinite(priceJpy) || priceJpy <= 0) return null;

      const rowText = $(selectedProduct).text().replace(/\s+/g, ' ');
      const rowHtml = $(selectedProduct).html() ?? '';
      const soldOut =
        /soldout|sold-out|売り切れ|在庫なし|在庫\s*[:：]\s*[×✕]|SOLD\s*OUT/i.test(
          `${rowHtml} ${rowText}`,
        );
      const externalTitle =
        (rowText.length > 0 ? rowText.slice(0, 200) : '').trim() ||
        $(selectedProduct).find('.name').text().trim() ||
        $(selectedProduct).find('a').first().text().trim();

      return {
        price: parseFloat((priceJpy / JPY_TO_USD).toFixed(2)),
        url: selectedUrl || searchUrl,
        evidence: {
          externalUrl: selectedUrl || searchUrl,
          externalTitle,
          inStock: soldOut ? false : undefined,
          matchedBy: 'search',
        },
      };
    }
  } catch (err) {
    console.error(`Yuyutei fetch error for ${query}:`, err);
  }
  return null;
}
