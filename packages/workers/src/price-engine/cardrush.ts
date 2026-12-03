import * as cheerio from 'cheerio';
import { parseCardNumber, type MatchEvidence } from '@tcgmaster/shared';
import { waitForSourceRateLimit } from './rate-limiter';

// JPY to USD conversion rate — update periodically (~157 as of mid-2026).
const JPY_TO_USD = 157;

export interface CardrushResult {
  priceUsd: number | null;
  imageUrl: string | null;
  url: string | null;
  evidence: MatchEvidence;
}

function emptyEvidence(matchedBy: MatchEvidence['matchedBy']): MatchEvidence {
  return { matchedBy };
}

export async function fetchCardrushByAnchor(
  url: string,
): Promise<{ price: number; url: string; evidence: MatchEvidence } | null> {
  if (!url.startsWith('http') || !url.includes('/product/')) {
    throw new Error(`Cardrush anchor must contain /product/: ${url}`);
  }
  return fetchCardrushPrice(url);
}

export async function fetchCardrushData(cardNumber: string): Promise<CardrushResult> {
  try {
    await waitForSourceRateLimit('cardrush');

    // Exact Cardrush product URL
    if (cardNumber.startsWith('http') && cardNumber.includes('/product/')) {
      const response = await fetch(cardNumber, {
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      if (!response.ok) {
        return {
          priceUsd: null,
          imageUrl: null,
          url: null,
          evidence: emptyEvidence('cached-url'),
        };
      }

      const html = await response.text();
      const $ = cheerio.load(html);

      const priceText = $('.figure').text().trim() || $('.price').text().trim();
      const imageSrc = $('.item_img img').attr('src') || $('img').attr('src');
      const pageText = $('body').text().replace(/\s+/g, ' ');
      const externalTitle =
        $('h1').first().text().trim() ||
        $('.card-product-name, .product-name, .item-name, .name').first().text().trim();
      const soldOut =
        $('.soldout, .sold-out, .sold_out, [class*="soldout"], [class*="sold-out"]').length > 0 ||
        /売り切れ|在庫なし|SOLD\s*OUT/i.test(pageText);

      if (priceText) {
        const match = priceText.match(/([0-9,]+)円/);
        if (match) {
          const jpyPrice = parseFloat(match[1].replace(/,/g, ''));
          if (Number.isFinite(jpyPrice) && jpyPrice > 0) {
            const usdPrice = Math.round((jpyPrice / JPY_TO_USD) * 100) / 100;
            const fullImg = imageSrc
              ? imageSrc.startsWith('http')
                ? imageSrc
                : `https://www.cardrush-db.jp${imageSrc}`
              : null;
            return {
              priceUsd: usdPrice,
              imageUrl: fullImg,
              url: cardNumber,
              evidence: {
                externalUrl: cardNumber,
                externalTitle,
                inStock: soldOut ? false : undefined,
                matchedBy: 'cached-url',
              },
            };
          }
        }
      }
      return {
        priceUsd: null,
        imageUrl: null,
        url: null,
        evidence: emptyEvidence('cached-url'),
      };
    }

    const parsedCardNumber = parseCardNumber(cardNumber);
    const baseNumber = parsedCardNumber.base;
    const suffix = parsedCardNumber.suffix ?? '';

    const searchUrl = `https://www.cardrush-db.jp/product-list?keyword=${encodeURIComponent(baseNumber)}`;
    const response = await fetch(searchUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      },
    });

    if (!response.ok) {
      return { priceUsd: null, imageUrl: null, url: null, evidence: emptyEvidence('search') };
    }

    const html = await response.text();
    const $ = cheerio.load(html);

    let lowestPrice: number | null = null;
    let bestImage: string | null = null;
    let bestUrl: string | null = null;
    let bestEvidence: MatchEvidence | null = null;

    $('.item_data').each((_, el) => {
      const title = $(el).find('.name').text().trim() || $(el).find('a').text().trim();
      const url = $(el).find('a').attr('href');
      const rowHtml = $(el).html() ?? '';
      const inStock = !/soldout|sold-out|売り切れ|在庫なし|SOLD\s*OUT/i.test(
        `${rowHtml} ${title}`,
      );

      if (title.includes('〔状態') || title.includes('PSA')) {
        return;
      }

      if (!title.includes(`{${baseNumber}}`)) {
        return;
      }

      const isSuperParallel =
        title.includes('スーパーパラレル') ||
        title.includes('スペシャル') ||
        title.includes('コミック') ||
        title.includes('トレジャー') ||
        title.includes('フラッグシップ') ||
        title.includes('シリアル');
      const isRegularParallel = title.includes('パラレル') || title.includes('パラ');
      const isParallel = isSuperParallel || isRegularParallel;

      if (suffix === 'p2' || suffix === 'p3' || suffix === 'p4') {
        if (!isSuperParallel) return;
      } else if (suffix === 'p1' || suffix.startsWith('p') || suffix === 'alt') {
        if (!isRegularParallel) return;
        if (isSuperParallel) return;
      } else if (isParallel) {
        return;
      }

      const priceText = $(el).find('.price').text().trim() || $(el).find('.figure').text().trim();
      const imageSrc = $(el).find('img').attr('src');

      if (priceText) {
        const match = priceText.match(/([0-9,]+)円/);
        if (match) {
          const jpyPrice = parseFloat(match[1].replace(/,/g, ''));
          if (Number.isFinite(jpyPrice) && jpyPrice > 0) {
            const usdPrice = Math.round((jpyPrice / JPY_TO_USD) * 100) / 100;

            if (lowestPrice === null || usdPrice < lowestPrice) {
              lowestPrice = usdPrice;
              if (url) {
                bestUrl = url.startsWith('http') ? url : `https://www.cardrush-db.jp${url}`;
              }
              bestEvidence = {
                externalUrl: bestUrl ?? undefined,
                externalTitle: title,
                inStock: inStock ? undefined : false,
                matchedBy: 'search',
              };
              if (imageSrc) {
                bestImage = imageSrc.startsWith('http')
                  ? imageSrc
                  : `https://www.cardrush-db.jp${imageSrc}`;
              }
            }
          }
        }
      }
    });

    return {
      priceUsd: lowestPrice,
      imageUrl: bestImage,
      url: bestUrl,
      evidence: bestEvidence ?? emptyEvidence('search'),
    };
  } catch (err) {
    console.error(`Cardrush fetch error for ${cardNumber}:`, err);
  }
  return { priceUsd: null, imageUrl: null, url: null, evidence: emptyEvidence('search') };
}

export async function fetchCardrushPrice(
  cardNumber: string,
): Promise<{ price: number; url: string; evidence: MatchEvidence } | null> {
  const result = await fetchCardrushData(cardNumber);
  if (result.priceUsd !== null && result.priceUsd > 0 && result.url !== null) {
    return { price: result.priceUsd, url: result.url, evidence: result.evidence };
  }
  return null;
}
