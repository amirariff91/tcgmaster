import 'dotenv/config';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  dbQuery,
  tryNormalizeGrade,
  type CanonicalGrade,
} from '@tcgmaster/shared';
import {
  decodeULIDTimestamp,
  parseSnkrdunkGradedCondition,
} from '../price-engine/snkrdunk';

type JsonRecord = Record<string, unknown>;
type ListingRecord = JsonRecord & {
  isSold?: boolean;
  priceAmount?: number | string;
  listingUID?: string;
  condition?: string;
  currency?: string;
};

type HistoricalPriceRow = {
  source: string;
  grade: string;
  price: number;
};

type GradedPrice = {
  average: number;
  sources: Record<string, number>;
};

type PriceHistoryInsert = {
  card_id: string;
  source: 'snkrdunk';
  grade: CanonicalGrade;
  grading_company_id: string | null;
  price: number;
  price_native: number;
  currency: string;
  recorded_at: string;
  price_kind: 'sold_guide';
};

type HistoricalPriceExistingRow = {
  recorded_at: string | Date;
};

type CurrentPriceRow = {
  graded_prices: Record<string, Partial<GradedPrice>> | null;
  source_prices: Record<string, unknown> | null;
  headline_cents: number | null;
  headline_source: string | null;
  headline_kind: string | null;
  headline_currency: string | null;
  headline_grade: string | null;
  computed_at: string | Date | null;
};

type QueueCard = {
  id: string;
  slug: string;
  name: string;
  snkrdunk_url: string;
  last_price_fetch: string | Date | null;
};

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'application/json',
};

const COMPANY_UUIDS: Record<string, string> = {
  psa: '74c51627-cc4b-4a82-a1c0-52b3975b47b7',
  bgs: 'cda2045f-5d78-49e7-b1c8-de04dac9888d',
  cgc: 'dce6169f-8958-4229-861b-686a4644c984',
};

const MANGA_SLUGS = [
  'op-op01-120_p2-ja', 'op-op01-120_r2-ja', 'op-op02-013_p2-ja', 'op-op02-013_r1-ja',
  'op-op03-122_p2-ja', 'op-op03-122_r1-ja', 'op-op04-083_p2-ja', 'op-op04-083_r1-ja',
  'op-op05-119_p2-ja', 'op-op05-119_r2-ja', 'op-op05-069_p2-ja', 'op-op05-069_r1-ja',
  'op-op05-074_p2-ja', 'op-op05-074_r2-ja', 'op-op06-118_p2-ja', 'op-eb01-006_p2-ja',
  'op-eb01-006_r1-ja', 'op-op07-051_p2-ja', 'op-op08-118_p2-ja', 'op-op09-119_p2-ja',
  'op-op09-093_p2-ja', 'op-op09-004_p2-ja', 'op-op09-051_p2-ja', 'op-op09-118_p2-ja',
  'op-op10-119_p2-ja', 'op-eb02-061_p2-ja', 'op-op11-118_p2-ja', 'op-op12-118_p2-ja',
  'op-op06-119_p3-ja', 'op-op13-119_p3-ja', 'op-op13-119_p1-ja', 'op-op13-120_p3-ja',
  'op-op13-120_p2-ja', 'op-op13-118_p3-ja', 'op-op13-118_p2-ja', 'op-op14-119_p2-ja',
  'op-op15-118_p2-ja', 'op-eb03-uta_p2-ja', 'op-eb04-koby_p2-ja', 'op-op16-065_p2-ja',
  'op-op16-073_p2-ja', 'op-op16-063_p2-ja',
];

function extractSnkrdunkId(url: string): string | null {
  if (!url) return null;
  const match =
    url.match(/(?:trading-cards|products|streetwears)\/(\d+)/i) || url.match(/\/(\d+)(?:\?|$)/);
  return match ? match[1] : null;
}

function companyIdForCanonicalGrade(grade: CanonicalGrade): string | null {
  if (grade.startsWith('psa')) return COMPANY_UUIDS.psa;
  if (grade.startsWith('bgs')) return COMPANY_UUIDS.bgs;
  if (grade.startsWith('cgc')) return COMPANY_UUIDS.cgc;
  return null;
}

export async function fetchHistoricalSalesForCard(
  cardId: string,
  snkrdunkId: string,
): Promise<number> {
  const productCode = `SW---${snkrdunkId}`;
  let totalSaved = 0;
  let page = 1;
  const maxPages = 200;

  console.log(`  -> Deep Snkrdunk Sales Ingestion for product ${productCode}...`);

  while (page <= maxPages) {
    try {
      const url = `https://snkrdunk.com/en/v1/products/${productCode}/used-listings?perPage=100&page=${page}&sortType=latest&isOnlyOnSale=false`;
      const res = await fetch(url, { headers: HEADERS });

      if (!res.ok) {
        console.warn(`  ! HTTP ${res.status} fetching page ${page} for ${productCode}`);
        break;
      }

      const data = (await res.json()) as { usedListings?: unknown };
      const listings = Array.isArray(data.usedListings)
        ? data.usedListings.filter(
            (listing): listing is ListingRecord => typeof listing === 'object' && listing !== null,
          )
        : [];

      if (listings.length === 0) break;

      const soldListings = listings.filter(
        (listing) => listing.isSold === true && Number(listing.priceAmount) > 0,
      );

      const allRows = soldListings
        .map((listing): PriceHistoryInsert | null => {
          const price = Number(listing.priceAmount);
          if (!Number.isFinite(price) || price <= 0) return null;

          const recordedAt = decodeULIDTimestamp(listing.listingUID || '').toISOString();
          const condition = (listing.condition || 'A').trim();
          const isRaw = ['S', 'A', 'B', 'C', 'D'].includes(condition.toUpperCase());

          let canonicalGrade: CanonicalGrade | null;
          if (isRaw) {
            canonicalGrade = 'raw';
          } else {
            // Preserves ARS 10+ and .5 grades; skips unsupported companies (TAG/AGS/SGC)
            canonicalGrade = parseSnkrdunkGradedCondition(condition);
          }

          if (!canonicalGrade) return null;

          return {
            card_id: cardId,
            source: 'snkrdunk',
            grade: canonicalGrade,
            grading_company_id: companyIdForCanonicalGrade(canonicalGrade),
            price,
            price_native: price,
            currency: listing.currency || 'USD',
            recorded_at: recordedAt,
            price_kind: 'sold_guide',
          };
        })
        .filter((row): row is PriceHistoryInsert => row !== null);

      const sixMonthsAgo = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000).toISOString();
      const insertRows = allRows.filter((r) => r.recorded_at >= sixMonthsAgo);
      const hasOlderThan6m = allRows.some((r) => r.recorded_at < sixMonthsAgo);

      if (insertRows.length > 0) {
        const oldest = insertRows.reduce(
          (min, r) => (r.recorded_at < min ? r.recorded_at : min),
          insertRows[0].recorded_at,
        );
        const newest = insertRows.reduce(
          (max, r) => (r.recorded_at > max ? r.recorded_at : max),
          insertRows[0].recorded_at,
        );

        const existingRows = await dbQuery<HistoricalPriceExistingRow>(
          `SELECT recorded_at
           FROM price_history
           WHERE card_id = $1
             AND source = $2
             AND recorded_at >= $3
             AND recorded_at <= $4`,
          [cardId, 'snkrdunk', oldest, newest],
        );

        const existingDates = new Set(
          existingRows.map((row) =>
            row.recorded_at instanceof Date
              ? row.recorded_at.toISOString()
              : new Date(row.recorded_at).toISOString(),
          ),
        );
        const newRows = insertRows.filter((r) => !existingDates.has(r.recorded_at));

        if (newRows.length > 0) {
          try {
            await dbQuery(
              `INSERT INTO price_history (
                 card_id, source, grade, grading_company_id, price, price_native, currency, recorded_at, price_kind
               )
               SELECT card_id, source::price_source, grade, grading_company_id,
                      price, price_native, currency, recorded_at, price_kind::price_kind
               FROM jsonb_to_recordset($1::jsonb) AS rows(
                 card_id uuid,
                 source text,
                 grade text,
                 grading_company_id uuid,
                 price numeric,
                 price_native numeric,
                 currency text,
                 recorded_at timestamptz,
                 price_kind text
               )
               ON CONFLICT DO NOTHING`,
              [JSON.stringify(newRows)],
            );
            totalSaved += newRows.length;
          } catch (error) {
            console.error(
              '  ERROR inserting rows:',
              error instanceof Error ? error.message : String(error),
            );
          }
        } else {
          console.log(`  OK Caught up to existing history at page ${page}. Breaking early.`);
          break;
        }

        if (hasOlderThan6m) {
          console.log(
            `  OK Reached 6-month historical limit (180 days) at page ${page}. Completing card.`,
          );
          break;
        }
      }

      page++;
      await new Promise((r) => setTimeout(r, 400));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`  ERROR fetching page ${page}:`, message);
      break;
    }
  }

  let latestPrices: HistoricalPriceRow[] = [];
  let historyError: unknown = null;
  try {
    latestPrices = await dbQuery<HistoricalPriceRow>(
      `SELECT source, grade, price::double precision AS price
       FROM price_history
       WHERE card_id = $1 AND price > 0
       ORDER BY recorded_at DESC`,
      [cardId],
    );
  } catch (error) {
    historyError = error;
  }

  if (!historyError && latestPrices.length > 0) {
    const latestPerSourceGrade = new Map<string, HistoricalPriceRow>();
    for (const row of latestPrices) {
      const canonical = tryNormalizeGrade(row.grade);
      if (!canonical || canonical === 'raw') continue;
      const key = `${row.source}\u0000${canonical}`;
      if (!latestPerSourceGrade.has(key)) {
        latestPerSourceGrade.set(key, { ...row, grade: canonical });
      }
    }

    const grouped = new Map<string, HistoricalPriceRow[]>();
    for (const row of latestPerSourceGrade.values()) {
      const group = grouped.get(row.grade) ?? [];
      group.push(row);
      grouped.set(row.grade, group);
    }

    const freshGradedPrices: Record<string, GradedPrice> = {};
    for (const [grade, rows] of grouped.entries()) {
      const sources: Record<string, number> = {};
      for (const row of rows) {
        if (Number.isFinite(row.price) && row.price > 0) {
          sources[row.source] = row.price;
        }
      }
      const values = Object.values(sources);
      if (values.length > 0) {
        freshGradedPrices[grade] = {
          average: values.reduce((sum, v) => sum + v, 0) / values.length,
          sources,
        };
      }
    }

    const currentRows = await dbQuery<CurrentPriceRow>(
      `SELECT graded_prices, source_prices, headline_cents, headline_source,
              headline_kind, headline_currency, headline_grade, computed_at
       FROM card_price_current
       WHERE card_id = $1
       LIMIT 1`,
      [cardId],
    );
    const existingCurrent = currentRows[0] ?? null;

    const existingGraded = (existingCurrent?.graded_prices || {}) as Record<
      string,
      Partial<GradedPrice>
    >;
    const mergedGraded: Record<string, GradedPrice> = {};

    for (const [grade, entry] of Object.entries(existingGraded)) {
      const cleanSources: Record<string, number> = {};
      for (const [src, val] of Object.entries(entry?.sources ?? {})) {
        if (Number.isFinite(val) && val > 0) cleanSources[src] = val;
      }
      const values = Object.values(cleanSources);
      if (values.length > 0) {
        mergedGraded[grade] = {
          average: values.reduce((s, v) => s + v, 0) / values.length,
          sources: cleanSources,
        };
      }
    }

    for (const [grade, fresh] of Object.entries(freshGradedPrices)) {
      const sources = {
        ...(mergedGraded[grade]?.sources ?? {}),
        ...fresh.sources,
      };
      const values = Object.values(sources);
      if (values.length > 0) {
        mergedGraded[grade] = {
          average: values.reduce((sum, val) => sum + val, 0) / values.length,
          sources,
        };
      }
    }

    await dbQuery(
      `INSERT INTO card_price_current (
         card_id, source_prices, graded_prices, headline_cents, headline_source,
         headline_kind, headline_currency, headline_grade, computed_at
       )
       VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (card_id) DO UPDATE SET
         graded_prices = EXCLUDED.graded_prices`,
      [
        cardId,
        JSON.stringify(existingCurrent?.source_prices || {}),
        JSON.stringify(mergedGraded),
        existingCurrent?.headline_cents ?? null,
        existingCurrent?.headline_source ?? null,
        existingCurrent?.headline_kind ?? null,
        existingCurrent?.headline_currency ?? null,
        existingCurrent?.headline_grade ?? null,
        existingCurrent?.computed_at ?? new Date().toISOString(),
      ],
    );
  }

  await dbQuery(
    `UPDATE cards
     SET snkrdunk_fetched = TRUE,
         last_price_fetch = $1,
         curation_status = $2
     WHERE id = $3`,
    [new Date().toISOString(), 'pending', cardId],
  );

  return totalSaved;
}

async function run(): Promise<void> {
  console.log('Starting Continuous 24/7 Rolling Snkrdunk Historical Trade Ingestion Engine...');

  while (true) {
    try {
      let cards: QueueCard[] = [];
      try {
        cards = await dbQuery<QueueCard>(
          `SELECT id, slug, name, snkrdunk_url, last_price_fetch
           FROM cards
           WHERE snkrdunk_url IS NOT NULL
             AND slug = ANY($1::text[])
             AND snkrdunk_fetched = FALSE
           ORDER BY last_price_fetch ASC NULLS FIRST
           LIMIT 50`,
          [MANGA_SLUGS],
        );

        if (cards.length === 0) {
          cards = await dbQuery<QueueCard>(
            `SELECT id, slug, name, snkrdunk_url, last_price_fetch
             FROM cards
             WHERE snkrdunk_url IS NOT NULL
               AND slug LIKE 'op-%-ja'
               AND snkrdunk_fetched = FALSE
             ORDER BY last_price_fetch ASC NULLS FIRST
             LIMIT 50`,
          );
        }

        if (cards.length === 0) {
          cards = await dbQuery<QueueCard>(
            `SELECT id, slug, name, snkrdunk_url, last_price_fetch
             FROM cards
             WHERE snkrdunk_url IS NOT NULL
               AND snkrdunk_fetched = FALSE
             ORDER BY last_price_fetch ASC NULLS FIRST
             LIMIT 50`,
          );
        }

        if (cards.length === 0) {
          cards = await dbQuery<QueueCard>(
            `SELECT id, slug, name, snkrdunk_url, last_price_fetch
             FROM cards
             WHERE snkrdunk_url IS NOT NULL
             ORDER BY last_price_fetch ASC NULLS FIRST
             LIMIT 50`,
          );
        }
      } catch (error) {
        console.error('Error querying cards queue:', error);
        await new Promise((r) => setTimeout(r, 30_000));
        continue;
      }

      if (cards.length === 0) {
        console.log('Queue empty. Retrying in 15 seconds...');
        await new Promise((r) => setTimeout(r, 15_000));
        continue;
      }

      console.log(
        `Processing continuous batch of ${cards.length} cards for Snkrdunk historical trade backfill...`,
      );

      for (const card of cards) {
        const snkrdunkId = extractSnkrdunkId(card.snkrdunk_url);
        if (!snkrdunkId) {
          await dbQuery(`UPDATE cards SET last_price_fetch = $1 WHERE id = $2`, [
            new Date().toISOString(),
            card.id,
          ]);
          continue;
        }

        console.log(`Ingesting ${card.slug} (${card.name}) [Snkrdunk ID: ${snkrdunkId}]...`);
        const savedCount = await fetchHistoricalSalesForCard(card.id, snkrdunkId);
        console.log(`  OK Saved ${savedCount} historical Snkrdunk trades for ${card.slug}`);

        await new Promise((r) => setTimeout(r, 600));
      }

      console.log('Batch complete. Recirculating to next batch in 5s...');
      await new Promise((r) => setTimeout(r, 5000));
    } catch (loopErr: unknown) {
      console.error('Unexpected error in worker loop:', loopErr);
      await new Promise((r) => setTimeout(r, 15_000));
    }
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isMain) {
  run().catch((err) => {
    console.error('Fatal Snkrdunk Historical worker error:', err);
    process.exit(1);
  });
}
