import 'dotenv/config';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import {
  dbQuery,
  tryNormalizeGrade,
  type CanonicalGrade,
} from '@tcgmaster/shared';
import { getSharedBrowser } from '../price-engine/browser';

type HistoricalPriceRow = {
  source: string;
  grade: string;
  price: number;
  recorded_at: string;
};

type GradedPrice = {
  average: number;
  sources: Record<string, number>;
};

type QueueCard = {
  id: string;
  name: string;
  slug: string;
  number: string;
  pricecharting_url: string;
  last_price_fetch: string | Date | null;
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

type HistoricalPriceExistingRow = {
  recorded_at: string | Date;
  grade: string;
};

interface PriceHistoryInsertRow {
  card_id: string;
  source: 'pricecharting';
  grade: CanonicalGrade;
  grading_company_id: string | null;
  price: number;
  price_native: number;
  currency: 'USD';
  price_kind: 'sold_guide';
  recorded_at: string;
}

const SLEEP_MS = 10_000;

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

const GRADE_CONTAINER_CONFIG: Record<
  string,
  { grade: CanonicalGrade; companyId: string | null }
> = {
  'completed-auctions-used': { grade: 'raw', companyId: null },
  'completed-auctions-manual-only': {
    grade: 'psa10',
    companyId: '74c51627-cc4b-4a82-a1c0-52b3975b47b7',
  },
  'completed-auctions-graded': {
    grade: 'psa9',
    companyId: '74c51627-cc4b-4a82-a1c0-52b3975b47b7',
  },
  'completed-auctions-new': {
    grade: 'psa8',
    companyId: '74c51627-cc4b-4a82-a1c0-52b3975b47b7',
  },
  'completed-auctions-cib': {
    grade: 'psa7',
    companyId: '74c51627-cc4b-4a82-a1c0-52b3975b47b7',
  },
  'completed-auctions-box-only': {
    grade: 'bgs95',
    companyId: 'cda2045f-5d78-49e7-b1c8-de04dac9888d',
  },
  'completed-auctions-loose-and-box': {
    grade: 'bgs10',
    companyId: 'cda2045f-5d78-49e7-b1c8-de04dac9888d',
  },
  'completed-auctions-grade-twenty': {
    grade: 'bgs10bl',
    companyId: 'cda2045f-5d78-49e7-b1c8-de04dac9888d',
  },
  'completed-auctions-grade-nineteen': {
    grade: 'cgc10',
    companyId: 'dce6169f-8958-4229-861b-686a4644c984',
  },
};

async function run(): Promise<void> {
  console.log(`Starting Continuous Historical PriceCharting Worker [SLEEP=${SLEEP_MS}ms]...`);

  while (true) {
    let cards: QueueCard[] = [];
    try {
      cards = await dbQuery<QueueCard>(
        `SELECT id, name, slug, number, pricecharting_url, last_price_fetch
         FROM cards
         WHERE pricecharting_url IS NOT NULL
           AND slug = ANY($1::text[])
           AND pc_fetched = FALSE
         ORDER BY last_price_fetch ASC NULLS FIRST
         LIMIT 1`,
        [MANGA_SLUGS],
      );

      if (cards.length === 0) {
        cards = await dbQuery<QueueCard>(
          `SELECT id, name, slug, number, pricecharting_url, last_price_fetch
           FROM cards
           WHERE pricecharting_url IS NOT NULL
             AND slug LIKE 'op-%-ja'
             AND pc_fetched = FALSE
           ORDER BY last_price_fetch ASC NULLS FIRST
           LIMIT 1`,
        );
      }

      if (cards.length === 0) {
        cards = await dbQuery<QueueCard>(
          `SELECT id, name, slug, number, pricecharting_url, last_price_fetch
           FROM cards
           WHERE pricecharting_url IS NOT NULL
             AND (slug LIKE 'op-%-en' OR slug LIKE 'fb%' OR slug LIKE 'fs%' OR slug LIKE 'pokemon-%' OR slug LIKE 'riftbound-%')
             AND pc_fetched = FALSE
           ORDER BY last_price_fetch ASC NULLS FIRST
           LIMIT 1`,
        );
      }

      if (cards.length === 0) {
        cards = await dbQuery<QueueCard>(
          `SELECT id, name, slug, number, pricecharting_url, last_price_fetch
           FROM cards
           WHERE pricecharting_url IS NOT NULL
           ORDER BY last_price_fetch ASC NULLS FIRST
           LIMIT 1`,
        );
      }
    } catch (e) {
      console.error('Error fetching queue:', e);
    }

    if (cards.length === 0) {
      console.log('No cards found with PriceCharting URL. Sleeping...');
      await new Promise((r) => setTimeout(r, SLEEP_MS));
      continue;
    }

    const card = cards[0];
    const pcQueryOrUrl = card.pricecharting_url;
    const cardId = card.id;

    console.log(`\nIngesting ${card.slug} (${card.name}) [PC URL: ${pcQueryOrUrl}]...`);

    let page: Awaited<ReturnType<Awaited<ReturnType<typeof getSharedBrowser>>['newPage']>> | undefined;
    try {
      const browser = await getSharedBrowser();
      page = await browser.newPage();
      await page.setViewport({ width: 1280, height: 800 });
      await page.setUserAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
      );

      console.log(`  -> Loading ${pcQueryOrUrl}...`);
      await page.goto(pcQueryOrUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });

      try {
        await page.waitForSelector('table.hoverable-striped', { timeout: 15_000 });
      } catch {
        console.log('  ! Timeout waiting for table (Cloudflare block?).');
      }

      const html = await page.content();
      const $ = cheerio.load(html);

      const insertRows: PriceHistoryInsertRow[] = [];
      const sixMonthsAgoMs = Date.now() - 180 * 24 * 60 * 60 * 1000;

      for (const [containerClass, conf] of Object.entries(GRADE_CONTAINER_CONFIG)) {
        const rows = $(`.tab-frame .${containerClass} table tbody tr`);
        rows.each((_, r) => {
          const dateStr = $(r).find('td.date').text().trim();
          const priceText = $(r).find('span.js-price').text().trim();
          if (!dateStr || !priceText) return;
          const date = new Date(dateStr);
          if (Number.isNaN(date.getTime()) || date.getTime() < sixMonthsAgoMs) return;

          const match = priceText.match(/([0-9.,]+)/);
          if (!match) return;
          const price = parseFloat(match[1].replace(/,/g, ''));
          if (!Number.isFinite(price) || price <= 0) return;

          insertRows.push({
            card_id: cardId,
            source: 'pricecharting',
            grade: conf.grade,
            grading_company_id: conf.companyId,
            price,
            price_native: price,
            currency: 'USD',
            price_kind: 'sold_guide',
            recorded_at: date.toISOString(),
          });
        });
      }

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
          `SELECT recorded_at, grade
           FROM price_history
           WHERE card_id = $1
             AND source = $2
             AND recorded_at >= $3
             AND recorded_at <= $4`,
          [cardId, 'pricecharting', oldest, newest],
        );

        const existingKeys = new Set(
          existingRows.map((r) => {
            const d =
              r.recorded_at instanceof Date
                ? r.recorded_at.toISOString()
                : new Date(r.recorded_at).toISOString();
            return `${r.grade}-${d}`;
          }),
        );
        const newRows = insertRows.filter((r) => !existingKeys.has(`${r.grade}-${r.recorded_at}`));

        if (newRows.length > 0) {
          try {
            await dbQuery(
              `INSERT INTO price_history (
                 card_id, source, grade, grading_company_id, price, price_native, currency, price_kind, recorded_at
               )
               SELECT card_id, source::price_source, grade, grading_company_id,
                      price, price_native, currency, price_kind::price_kind, recorded_at
               FROM jsonb_to_recordset($1::jsonb) AS rows(
                 card_id uuid,
                 source text,
                 grade text,
                 grading_company_id uuid,
                 price numeric,
                 price_native numeric,
                 currency text,
                 price_kind text,
                 recorded_at timestamptz
               )
               ON CONFLICT DO NOTHING`,
              [JSON.stringify(newRows)],
            );
            console.log(`  OK Saved ${newRows.length} historical PriceCharting trades.`);

            const latestPrices = await dbQuery<HistoricalPriceRow>(
              `SELECT source, grade, price::double precision AS price, recorded_at
               FROM price_history
               WHERE card_id = $1 AND price > 0
               ORDER BY recorded_at DESC`,
              [cardId],
            );

            if (latestPrices.length > 0) {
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
          } catch (insertError: unknown) {
            const message =
              insertError instanceof Error ? insertError.message : String(insertError);
            console.error('  ERROR inserting rows:', message);
          }
        } else {
          console.log('  OK Saved 0 historical PriceCharting trades (caught up to history).');
        }
      }

      await dbQuery(
        `UPDATE cards SET pc_fetched = TRUE, last_price_fetch = $1, curation_status = $2 WHERE id = $3`,
        [new Date().toISOString(), 'pending', cardId],
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`  ERROR: ${message}`);
    } finally {
      if (page) await page.close().catch(() => {});
    }

    const jitter = Math.floor(Math.random() * 4000) - 2000;
    const actualSleep = Math.max(6000, SLEEP_MS + jitter);
    console.log(
      `Sleeping for ${(actualSleep / 1000).toFixed(1)}s to avoid bot detection...`,
    );
    await new Promise((r) => setTimeout(r, actualSleep));
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isMain) {
  run().catch((err) => {
    console.error('Fatal Historical PC worker error:', err);
    process.exit(1);
  });
}
