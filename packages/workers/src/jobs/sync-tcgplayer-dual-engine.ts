import 'dotenv/config';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from '@tcgmaster/shared';

interface InfiniteHistoryVariant {
  variant: string;
  marketPrice: string;
  averageSalesPrice: string;
  quantity: string;
}

interface InfiniteHistoryItem {
  date: string; // YYYY-MM-DD
  variants: InfiniteHistoryVariant[];
}

interface LatestSaleItem {
  condition?: string;
  variant?: string;
  language?: string;
  quantity?: number;
  purchasePrice?: number;
  shippingPrice?: number;
  orderDate?: string;
}

interface HistoryRowToInsert {
  card_id: string;
  price: number;
  recorded_at: string;
}

/**
 * Fetches recent completed sales transactions from TCGPlayer's latestsales API.
 */
export async function fetchLatestCompletedSales(
  productId: string | number,
): Promise<LatestSaleItem[]> {
  try {
    const res = await fetch(`https://mpapi.tcgplayer.com/v2/product/${productId}/latestsales`, {
      method: 'POST',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
        Origin: 'https://www.tcgplayer.com',
        Referer: 'https://www.tcgplayer.com/',
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({}),
    });

    if (!res.ok) {
      console.warn(`[latestsales] HTTP ${res.status} for product ${productId}`);
      return [];
    }
    const data = (await res.json()) as { data?: LatestSaleItem[] };
    return data.data || [];
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[latestsales] Error for product ${productId}:`, message);
    return [];
  }
}

/**
 * Fetches 6-month historical sales records from TCGPlayer's Infinite API.
 */
export async function fetchAnnualHistory(
  productId: string | number,
): Promise<InfiniteHistoryItem[]> {
  try {
    const res = await fetch(
      `https://infinite-api.tcgplayer.com/price/history/${productId}?range=semi-annual`,
      {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          Accept: 'application/json',
        },
      },
    );

    if (!res.ok) return [];
    const data = (await res.json()) as { result?: InfiniteHistoryItem[] };
    return data.result || [];
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[infinite-api] Error for product ${productId}:`, message);
    return [];
  }
}

/**
 * Dual-Engine sync for a card:
 * 1. Evaluates existing `tcgplayer` price_history against verified sales.
 * 2. If fantasy ask spikes or variant pollution exist, atomically moves existing tcgplayer
 *    history into `price_quarantine` via `SELECT quarantine_and_move_history(...)` (NO DELETE DATA).
 * 3. Batch-inserts verified 6-month market history + most recent completed sale into `price_history`.
 * 4. Optionally updates `card_price_current` headline (when not deferred to lockstep orchestrator).
 */
export async function syncDualEngineSales(
  cardId: string,
  externalId: string | number,
  options: { maxReasonablePrice?: number; skipCurrentPriceUpdate?: boolean } = {
    maxReasonablePrice: 80_000,
    skipCurrentPriceUpdate: false,
  },
) {
  const prodId = externalId.toString();
  const maxPrice = options.maxReasonablePrice ?? 80_000;

  const [existingHist, cardMetaRes, latestSales, annualHistory] = await Promise.all([
    pool.query<{ id: string; price: string | number }>(
      `SELECT id, price FROM price_history WHERE card_id = $1 AND source = 'tcgplayer'`,
      [cardId],
    ),
    pool.query<{ name: string | null; rarity: string | null }>(
      `SELECT name, rarity FROM cards WHERE id = $1`,
      [cardId],
    ),
    fetchLatestCompletedSales(prodId),
    fetchAnnualHistory(prodId),
  ]);

  const cardRarity = (cardMetaRes.rows[0]?.rarity || '').toLowerCase();
  const cardName = (cardMetaRes.rows[0]?.name || '').toLowerCase();
  const isBaseHolo =
    cardRarity.includes('holo') ||
    cardRarity.includes('secret') ||
    cardRarity.includes('ultra') ||
    cardName.includes('shining') ||
    cardName.includes('crystal');

  annualHistory.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  let latestHistoryPrice: number | null = null;
  const rowsToInsert: HistoryRowToInsert[] = [];

  for (const item of annualHistory) {
    if (!item.variants || item.variants.length === 0) continue;
    const variant = isBaseHolo
      ? item.variants.find((v) => v.variant === 'Foil' || v.variant === 'Holofoil') ||
        item.variants.find((v) => v.variant !== 'Reverse Holofoil') ||
        item.variants[0]
      : item.variants.find((v) => v.variant === 'Normal') ||
        item.variants.find((v) => v.variant !== 'Reverse Holofoil') ||
        item.variants[0];

    const avgSale = parseFloat(variant.averageSalesPrice || '0');
    const market = parseFloat(variant.marketPrice || '0');
    const pr = avgSale > 0 ? avgSale : market;

    if (Number.isFinite(pr) && pr > 0 && pr < maxPrice) {
      latestHistoryPrice = pr;
      rowsToInsert.push({
        card_id: cardId,
        price: pr,
        recorded_at: `${item.date}T12:00:00Z`,
      });
    }
  }

  const targetVariantName = isBaseHolo ? 'Foil' : 'Normal';
  const nmTargetSale = latestSales.find(
    (s) =>
      s.condition === 'Near Mint' &&
      s.variant === targetVariantName &&
      s.purchasePrice &&
      s.purchasePrice > 0,
  );
  const anyTargetSale = latestSales.find(
    (s) => s.variant === targetVariantName && s.purchasePrice && s.purchasePrice > 0,
  );
  const bestSale =
    nmTargetSale ||
    anyTargetSale ||
    latestSales.find((s) => s.purchasePrice && s.purchasePrice > 0);

  let latestSalePrice: number | null = null;
  if (
    bestSale &&
    bestSale.purchasePrice &&
    Number.isFinite(bestSale.purchasePrice) &&
    bestSale.purchasePrice > 0 &&
    bestSale.purchasePrice < maxPrice
  ) {
    latestSalePrice = bestSale.purchasePrice;
    rowsToInsert.push({
      card_id: cardId,
      price: latestSalePrice,
      recorded_at: bestSale.orderDate || new Date().toISOString(),
    });
  }

  const truePrice = latestSalePrice || latestHistoryPrice;

  // Atomically quarantine poisoned legacy tcgplayer history via Postgres RPC BEFORE inserting
  // fresh verified history so NO DELETE DATA is strictly preserved and new rows stay intact.
  if (truePrice && truePrice > 0 && existingHist.rows.length > 0) {
    let hasVariantPollution = false;
    let hasExtremeAsk = false;
    let worstPrice = 0;

    for (const r of existingHist.rows) {
      const p = typeof r.price === 'number' ? r.price : parseFloat(r.price);
      if (!Number.isFinite(p)) continue;

      const isExtremeAsk = p > truePrice * 1.4 && p > 500;
      const isVariantPollution = !isBaseHolo && p > truePrice * 1.4 && p - truePrice > 5;

      if (isVariantPollution) hasVariantPollution = true;
      if (isExtremeAsk) hasExtremeAsk = true;
      if ((isExtremeAsk || isVariantPollution) && p > worstPrice) worstPrice = p;
    }

    if (hasVariantPollution || hasExtremeAsk) {
      const reason = hasVariantPollution ? 'corrupted-variant-aggregation' : 'ratio-vs-median';
      const notes = hasVariantPollution
        ? `mismatched reverse foil variant price ($${worstPrice}) vs verified $${truePrice}; replaced by dual-engine sales history`
        : `fantasy listing spike ($${worstPrice}) vs verified $${truePrice}; replaced by dual-engine sales history`;

      console.log(
        `[QUARANTINE] Card ${cardId}: invoking quarantine_and_move_history (reason=${reason}, worst=$${worstPrice}, true=$${truePrice})`,
      );
      await pool.query(
        `SELECT quarantine_and_move_history($1::uuid, 'tcgplayer'::price_source, $2::text, $3::text)`,
        [cardId, reason, notes],
      );
    }
  }

  // Single batched INSERT for all verified dual-engine history points
  let insertedHistoryCount = 0;
  if (rowsToInsert.length > 0) {
    await pool.query(
      `INSERT INTO price_history (
         card_id, source, grade, price, price_native, currency, price_kind, recorded_at
       )
       SELECT card_id, 'tcgplayer'::price_source, 'raw', price, price, 'USD', 'market'::price_kind, recorded_at
       FROM jsonb_to_recordset($1::jsonb) AS rows(
         card_id uuid,
         price numeric,
         recorded_at timestamptz
       )
       ON CONFLICT DO NOTHING`,
      [JSON.stringify(rowsToInsert)],
    );
    insertedHistoryCount = rowsToInsert.length;
  }

  // Update current headline when run standalone (cards.price_cache_ttl mirrored by DB trigger)
  if (!options.skipCurrentPriceUpdate) {
    if (truePrice && truePrice > 0) {
      const headlineCents = Math.round(truePrice * 100);
      await pool.query(
        `INSERT INTO card_price_current (
           card_id, headline_cents, headline_source, headline_kind, headline_currency, headline_grade, source_prices, computed_at
         )
         VALUES (
           $1, $2, 'tcgplayer', 'market', 'USD', 'raw',
           jsonb_build_object('tcgplayer', jsonb_build_object('usd', $3::numeric, 'native', $3::numeric, 'currency', 'USD', 'kind', 'market', 'recorded_at', NOW()::text)),
           NOW()
         )
         ON CONFLICT (card_id)
         DO UPDATE SET
           headline_cents = EXCLUDED.headline_cents,
           headline_source = EXCLUDED.headline_source,
           headline_kind = EXCLUDED.headline_kind,
           headline_currency = EXCLUDED.headline_currency,
           headline_grade = EXCLUDED.headline_grade,
           source_prices = jsonb_set(
             COALESCE(card_price_current.source_prices, '{}'::jsonb),
             '{tcgplayer}',
             jsonb_build_object('usd', $3::numeric, 'native', $3::numeric, 'currency', 'USD', 'kind', 'market', 'recorded_at', NOW()::text)::jsonb
           ),
           computed_at = NOW()`,
        [cardId, headlineCents, truePrice],
      );
      await pool.query(`UPDATE cards SET last_price_fetch = NOW() WHERE id = $1`, [cardId]);
    } else {
      await pool.query(
        `UPDATE card_price_current
         SET headline_cents = NULL,
             headline_source = NULL,
             headline_kind = NULL,
             headline_currency = NULL,
             headline_grade = NULL,
             source_prices = source_prices - 'tcgplayer',
             computed_at = NOW()
         WHERE card_id = $1 AND headline_source = 'tcgplayer'`,
        [cardId],
      );
    }
  }

  return {
    latestSalePrice,
    latestHistoryPrice,
    finalPrice: truePrice,
    insertedHistoryCount,
    salesCount: latestSales.length,
  };
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isMain) {
  async function run(): Promise<void> {
    console.log(
      'Running dual-engine sync for target cards and scan for listing price traps...',
    );

    const targetCards = [
      { slug: 'op-op05-119_p2', externalId: '527026', title: 'Monkey.D.Luffy (Manga)' },
      { slug: 'op-op09-118_p2', externalId: '597065', title: 'Gol.D.Roger (Manga)' },
      { slug: 'op-op02-013_r1', externalId: '587709', title: 'Portgas.D.Ace (OP02-013 Reprint)' },
      { slug: 'op-op13-119', externalId: '657405', title: 'Portgas.D.Ace (119)' },
      { slug: 'op-op13-119_p1', externalId: '657408', title: 'Portgas.D.Ace (119) (Parallel)' },
      {
        slug: 'op-op13-119_p2',
        externalId: '657407',
        title: 'Portgas.D.Ace (119) (Super Alternate Art)',
      },
      {
        slug: 'op-op13-119_p3',
        externalId: '657406',
        title: 'Portgas.D.Ace (119) (Red Super Alternate Art)',
      },
      {
        slug: 'op-op13-119_p4',
        externalId: '657409',
        title: 'Portgas.D.Ace (119) (Wanted Poster)',
      },
    ];

    for (const t of targetCards) {
      const cardRes = await pool.query<{ id: string }>(`SELECT id FROM cards WHERE slug = $1`, [
        t.slug,
      ]);
      const cardId = cardRes.rows[0]?.id;
      if (!cardId) continue;

      await pool.query(
        `INSERT INTO card_source_mapping (card_id, source, external_id, external_url, external_title, confidence, matched_by, updated_at)
         VALUES ($1, 'tcgplayer', $2, $3, $4, 'confirmed', 'manual', NOW())
         ON CONFLICT (card_id, source)
         DO UPDATE SET external_id = EXCLUDED.external_id,
                       external_url = EXCLUDED.external_url,
                       external_title = EXCLUDED.external_title,
                       confidence = 'confirmed',
                       matched_by = 'manual',
                       updated_at = NOW()`,
        [cardId, t.externalId, `https://www.tcgplayer.com/product/${t.externalId}`, t.title],
      );

      const result = await syncDualEngineSales(cardId, t.externalId);
      console.log(
        `[TARGET FIXED] ${t.slug} (Prod ${t.externalId}): Final $${result.finalPrice} (Sale: $${result.latestSalePrice}, History: $${result.latestHistoryPrice}, ${result.insertedHistoryCount} points)`,
      );
    }

    const highCards = await pool.query<{
      id: string;
      slug: string;
      headline_cents: number;
      external_id: string;
    }>(
      `SELECT c.id, c.slug, cp.headline_cents, csm.external_id
       FROM card_price_current cp
       JOIN cards c ON c.id = cp.card_id
       JOIN card_source_mapping csm ON c.id = csm.card_id AND csm.source = 'tcgplayer'
       WHERE c.slug LIKE 'op-%' AND c.slug NOT LIKE '%-ja'
         AND cp.headline_source = 'tcgplayer'
         AND cp.headline_cents >= 100000`,
    );

    console.log(`Scanning ${highCards.rows.length} high-value cards for listing traps...`);
    for (const c of highCards.rows) {
      const res = await syncDualEngineSales(c.id, c.external_id);
      console.log(`[SCAN CHECK] ${c.slug}: Final $${res.finalPrice}`);
    }

    console.log('Dual-engine sync complete!');
    process.exit(0);
  }

  run().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
