import {
  createPgQuery,
  dbQuery,
  getMappingsForCard,
  hasVariantKeywordToken,
  numberMatchesOnBoundary,
  parseCardIdentity,
  persistObservations,
  revalidateCardPage,
  SOURCE_CURRENCY,
  SOURCE_KIND,
  tryNormalizeGrade,
  type CanonicalGrade,
  type CardRef,
  type CurrencyCode,
  type PgQuery,
  type PriceKind,
  type PriceObservation,
  type PriceSource,
  type SourceMapping,
} from '@tcgmaster/shared';
import { syncDualEngineSales } from '../jobs/sync-tcgplayer-dual-engine';
import { altClient } from './alt/client';
import { fetchCardrushByAnchor } from './cardrush';
import { fanaticsClient } from './fanatics';
import { fetchPriceChartingByAnchor } from './pricecharting';
import { fetchSnkrdunkPrice } from './snkrdunk';
import { fetchYuyuteiByAnchor } from './yuyutei';

export interface LockstepCard {
  id: string;
  name: string;
  slug: string;
  number: string;
  rarity?: string | null;
  tcg_player_id?: string | null;
  print_run_info?: unknown;
  yuyutei_url?: string | null;
  cardrush_url?: string | null;
  pricecharting_url?: string | null;
  snkrdunk_url?: string | null;
  set_name?: string | null;
  set_slug?: string | null;
  release_date?: string | null;
  game_slug: string;
}

export interface LockstepCardResult {
  cardSlug: string;
  success: boolean;
  observationsCount: number;
  sourcesFound: string[];
  dualEngineComps: number;
  durationMs: number;
  error?: string;
}

interface HistoricalPriceInsertRow {
  card_id: string;
  source: PriceSource;
  grade: CanonicalGrade;
  price: number;
  price_native: number;
  currency: CurrencyCode;
  price_kind: PriceKind;
  recorded_at: string;
}

const SOURCE_TIMEOUT_MS = 25_000;

function withTimeout<T>(promise: Promise<T>, ms: number, sourceName: string): Promise<T | null> {
  return Promise.race([
    promise,
    new Promise<null>((resolve) => {
      setTimeout(() => {
        console.warn(`[Lockstep] Source ${sourceName} timed out after ${ms / 1000}s`);
        resolve(null);
      }, ms);
    }),
  ]);
}

/**
 * Builds confirmed mappings from URLs present on the cards table.
 */
function synthesizeCardAnchors(
  card: LockstepCard,
  existingMappings: SourceMapping[],
): SourceMapping[] {
  const mappings: SourceMapping[] = [...existingMappings];
  const sourceUrlFallbacks: Array<{ source: PriceSource; url: string | null | undefined }> = [
    { source: 'pricecharting', url: card.pricecharting_url },
    { source: 'snkrdunk', url: card.snkrdunk_url },
    { source: 'yuyutei', url: card.yuyutei_url },
    { source: 'cardrush', url: card.cardrush_url },
  ];

  for (const { source, url } of sourceUrlFallbacks) {
    if (!url) continue;
    const existingIdx = mappings.findIndex((m) => m.source === source);
    if (existingIdx === -1) {
      mappings.push({
        cardId: card.id,
        source,
        externalId: null,
        externalUrl: url,
        externalTitle: card.name,
        externalSet: card.set_name ?? null,
        confidence: 'confirmed',
        matchedBy: 'url',
        evidence: { origin: 'cards-table-anchor' },
        verifiedAt: new Date().toISOString(),
      });
    } else if (mappings[existingIdx].confidence !== 'confirmed') {
      mappings[existingIdx] = {
        ...mappings[existingIdx],
        externalUrl: url,
        confidence: 'confirmed',
        matchedBy: 'url',
      };
    }
  }

  if (card.tcg_player_id) {
    const existingTcgIdx = mappings.findIndex((m) => m.source === 'tcgplayer');
    if (existingTcgIdx === -1) {
      mappings.push({
        cardId: card.id,
        source: 'tcgplayer',
        externalId: String(card.tcg_player_id),
        externalUrl: `https://www.tcgplayer.com/product/${card.tcg_player_id}`,
        externalTitle: card.name,
        externalSet: card.set_name ?? null,
        confidence: 'confirmed',
        matchedBy: 'product-id',
        evidence: { origin: 'cards-table-tcg-id' },
        verifiedAt: new Date().toISOString(),
      });
    }
  }

  return mappings;
}

/**
 * Single batched INSERT for all historical comps collected across SnkrDunk, ALT, and Fanatics,
 * replacing 50+ sequential single-row round-trips per card.
 */
async function batchInsertHistoricalPrices(
  db: PgQuery,
  rows: readonly HistoricalPriceInsertRow[],
): Promise<number> {
  const validRows = rows.filter((row) => Number.isFinite(row.price) && row.price > 0);
  if (validRows.length === 0) return 0;

  await db(
    `INSERT INTO price_history (
       card_id, source, grade, price, price_native, currency, price_kind, recorded_at
     )
     SELECT card_id, source, grade, price, price_native, currency, price_kind, recorded_at
     FROM jsonb_to_recordset($1::jsonb) AS rows(
       card_id uuid,
       source price_source,
       grade text,
       price numeric,
       price_native numeric,
       currency text,
       price_kind price_kind,
       recorded_at timestamptz
     )
     ON CONFLICT DO NOTHING`,
    [JSON.stringify(validRows)],
  );

  return validRows.length;
}

export async function fetchLockstepCardBySlug(slug: string): Promise<LockstepCard | null> {
  const rows = await dbQuery<LockstepCard>(
    `SELECT
       c.id, c.name, c.slug, c.number, c.rarity, c.tcg_player_id, c.print_run_info,
       c.yuyutei_url, c.cardrush_url, c.pricecharting_url, c.snkrdunk_url,
       s.name AS set_name, s.slug AS set_slug, s.release_date,
       g.slug AS game_slug
     FROM cards c
     JOIN sets s ON s.id = c.set_id
     JOIN games g ON g.id = s.game_id
     WHERE c.slug = $1
     LIMIT 1`,
    [slug],
  );
  return rows[0] ?? null;
}

/**
 * Synchronously orchestrates all scrapers for ONE single card.
 * Gathers daily prices, graded prices, and historical comps in parallel.
 */
export async function processCardLockstep(
  card: LockstepCard,
  db: PgQuery = createPgQuery(),
): Promise<LockstepCardResult> {
  const startTime = Date.now();
  const cardRef: CardRef = {
    id: card.id,
    slug: card.slug,
    name: card.name,
    number: card.number,
  };

  const cardIdentity = parseCardIdentity(card.number, card.slug);
  const isVariant = cardIdentity.kind === 'variant';
  const baseNum = cardIdentity.baseNumber;

  // 1. Gather all existing and synthesized mappings
  const storedMappings = await getMappingsForCard(db, card.id);
  const mappings = synthesizeCardAnchors(card, storedMappings);

  const observations: PriceObservation[] = [];
  const historicalBatchRows: HistoricalPriceInsertRow[] = [];
  const cardUpdates: Record<string, unknown> = {};
  const successfulSources: string[] = [];
  let dualEngineComps = 0;

  // 2. Prepare parallel scraper promises for this specific card
  const scraperTasks: Array<Promise<void>> = [];

  // A. Yuyutei (Japanese cards)
  const yuyuteiMapping = mappings.find((m) => m.source === 'yuyutei');
  if (yuyuteiMapping?.externalUrl && (!isVariant || yuyuteiMapping.confidence === 'confirmed')) {
    scraperTasks.push(
      (async () => {
        const res = await withTimeout(
          fetchYuyuteiByAnchor(yuyuteiMapping.externalUrl!),
          SOURCE_TIMEOUT_MS,
          'yuyutei',
        );
        if (res && Number.isFinite(res.price) && res.price > 0) {
          observations.push({
            source: 'yuyutei',
            grade: 'raw',
            priceUsd: res.price,
            priceNative: null,
            currency: SOURCE_CURRENCY.yuyutei,
            evidence: res.evidence,
          });
          successfulSources.push('yuyutei');
        }
      })(),
    );
  }

  // B. PriceCharting (All games)
  const pcMapping = mappings.find((m) => m.source === 'pricecharting');
  if (pcMapping?.externalUrl && (!isVariant || pcMapping.confidence === 'confirmed')) {
    scraperTasks.push(
      (async () => {
        const res = await withTimeout(
          fetchPriceChartingByAnchor(pcMapping.externalUrl!),
          SOURCE_TIMEOUT_MS,
          'pricecharting',
        );
        if (res) {
          let addedAny = false;
          // Only push raw observation when raw price > 0 (never emit priceUsd: 0 on graded-only pages)
          if (Number.isFinite(res.price) && res.price > 0) {
            observations.push({
              source: 'pricecharting',
              grade: 'raw',
              priceUsd: res.price,
              priceNative: res.price,
              currency: SOURCE_CURRENCY.pricecharting,
              evidence: res.evidence,
            });
            addedAny = true;
          }

          if (res.gradedPrices) {
            for (const [gradeKey, gradedVal] of Object.entries(res.gradedPrices)) {
              const canonicalGrade = tryNormalizeGrade(gradeKey);
              if (
                canonicalGrade &&
                canonicalGrade !== 'raw' &&
                Number.isFinite(gradedVal) &&
                gradedVal > 0
              ) {
                observations.push({
                  source: 'pricecharting',
                  grade: canonicalGrade,
                  priceUsd: gradedVal,
                  priceNative: gradedVal,
                  currency: SOURCE_CURRENCY.pricecharting,
                  evidence: res.evidence,
                });
                addedAny = true;
              }
            }
          }

          if (addedAny) {
            successfulSources.push('pricecharting');
          }
        }
      })(),
    );
  }

  // C. Snkrdunk (Japanese cards)
  const snkrMapping = mappings.find((m) => m.source === 'snkrdunk');
  if (snkrMapping?.externalUrl && snkrMapping.confidence === 'confirmed') {
    scraperTasks.push(
      (async () => {
        const res = await withTimeout(
          fetchSnkrdunkPrice(snkrMapping.externalUrl!),
          SOURCE_TIMEOUT_MS,
          'snkrdunk',
        );
        if (res) {
          let addedAny = false;
          if (Number.isFinite(res.price) && res.price > 0) {
            observations.push({
              source: 'snkrdunk',
              grade: 'raw',
              priceUsd: res.price,
              priceNative: res.price,
              currency: SOURCE_CURRENCY.snkrdunk,
              evidence: res.evidence,
            });
            addedAny = true;
          }
          if (res.gradedPrices) {
            for (const [gradeKey, gradedVal] of Object.entries(res.gradedPrices)) {
              const canonicalGrade = tryNormalizeGrade(gradeKey);
              if (
                canonicalGrade &&
                canonicalGrade !== 'raw' &&
                Number.isFinite(gradedVal) &&
                gradedVal > 0
              ) {
                observations.push({
                  source: 'snkrdunk',
                  grade: canonicalGrade,
                  priceUsd: gradedVal,
                  priceNative: gradedVal,
                  currency: SOURCE_CURRENCY.snkrdunk,
                  evidence: res.evidence,
                });
                addedAny = true;
              }
            }
          }

          if (res.historicalSales && res.historicalSales.length > 0) {
            for (const sale of res.historicalSales) {
              const canonicalGrade = tryNormalizeGrade(sale.grade);
              if (!canonicalGrade || !Number.isFinite(sale.price) || sale.price <= 0) continue;
              historicalBatchRows.push({
                card_id: card.id,
                source: 'snkrdunk',
                grade: canonicalGrade,
                price: sale.price,
                price_native: sale.price,
                currency: SOURCE_CURRENCY.snkrdunk,
                price_kind: SOURCE_KIND.snkrdunk,
                recorded_at: sale.recordedAt,
              });
            }
            addedAny = true;
          }

          if (addedAny) {
            successfulSources.push('snkrdunk');
          }
        }
      })(),
    );
  }

  // D. Cardrush (DBFW & Japanese sets)
  const cardrushMapping = mappings.find((m) => m.source === 'cardrush');
  if (cardrushMapping?.externalUrl && cardrushMapping.confidence === 'confirmed') {
    scraperTasks.push(
      (async () => {
        const res = await withTimeout(
          fetchCardrushByAnchor(cardrushMapping.externalUrl!),
          SOURCE_TIMEOUT_MS,
          'cardrush',
        );
        if (res && Number.isFinite(res.price) && res.price > 0) {
          observations.push({
            source: 'cardrush',
            grade: 'raw',
            priceUsd: res.price,
            priceNative: null,
            currency: SOURCE_CURRENCY.cardrush,
            evidence: res.evidence,
          });
          successfulSources.push('cardrush');
        }
      })(),
    );
  }

  // E. TCGPlayer English/Global daily & historical sync
  const tcgMapping = mappings.find((m) => m.source === 'tcgplayer');
  const tcgProductId = tcgMapping?.externalId || card.tcg_player_id;
  if (tcgProductId) {
    scraperTasks.push(
      (async () => {
        try {
          const deRes = await syncDualEngineSales(card.id, tcgProductId, {
            skipCurrentPriceUpdate: true,
          });
          if (deRes.finalPrice && Number.isFinite(deRes.finalPrice) && deRes.finalPrice > 0) {
            observations.push({
              source: 'tcgplayer',
              grade: 'raw',
              priceUsd: deRes.finalPrice,
              priceNative: deRes.finalPrice,
              currency: SOURCE_CURRENCY.tcgplayer,
              evidence: {
                matchedBy: 'product-id',
                externalId: String(tcgProductId),
                externalTitle: card.name,
              },
            });
            successfulSources.push('tcgplayer');
            dualEngineComps += deRes.insertedHistoryCount;
          }
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : String(err);
          console.warn(`[Lockstep] TCGPlayer error for ${card.slug}:`, message);
        }
      })(),
    );
  }

  // F. ALT (alt.xyz) Graded Multi-Year Sales Comps (One Piece, Pokemon & DBFW)
  const altMapping = mappings.find((m) => m.source === 'alt');
  const shouldQueryAlt =
    altMapping?.externalId ||
    isVariant ||
    /manga|special|secret|sr|sec|holo|scr|spr/i.test(card.rarity || card.name) ||
    card.game_slug === 'pokemon';
  if (shouldQueryAlt) {
    scraperTasks.push(
      (async () => {
        try {
          let assetId =
            altMapping?.externalId ||
            (altMapping?.externalUrl?.includes('/itm/')
              ? altMapping.externalUrl.split('/itm/')[1].split('?')[0]
              : null);

          if (!assetId) {
            const cleanCardName = card.name
              .replace(/\(.*\)/g, '')
              .replace(/ ex| vstar| vmax| gx/gi, '')
              .trim();
            const category =
              card.game_slug === 'pokemon'
                ? 'POKEMON_CARDS'
                : card.game_slug === 'one-piece'
                  ? 'ONE_PIECE_CARDS'
                  : undefined;

            const searchRes = await altClient.searchUniversal({
              query: `${cleanCardName} ${baseNum}`,
              category,
              perPage: 5,
            });

            // Strict boundary match + variant symmetry (rejects substring collisions and variant leaks)
            const hit = searchRes.hits.find((h) => {
              const docNum = (h.document.cardNumber || '').trim();
              const docTitle = `${h.document.name || ''} ${h.document.itemName || ''}`.trim();
              const hasNumberToken =
                docNum.toLowerCase() === baseNum.toLowerCase() ||
                numberMatchesOnBoundary(docTitle, baseNum);
              if (!hasNumberToken) return false;
              const hitIsVariant = hasVariantKeywordToken(docTitle);
              return isVariant === hitIsVariant;
            });

            if (hit?.document.assetId) {
              assetId = hit.document.assetId;
            }
          }

          if (assetId) {
            const txs = await altClient.fetchMarketTransactions(assetId, 30);
            if (txs.length > 0) {
              let altComps = 0;
              const sixMonthsAgo = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000);

              for (const tx of txs) {
                const p = typeof tx.price === 'number' ? tx.price : parseFloat(tx.price);
                if (!Number.isFinite(p) || p <= 0) continue;

                const txDate = new Date(tx.date);
                if (Number.isNaN(txDate.getTime()) || txDate < sixMonthsAgo) continue;

                const company = (tx.attributes?.gradingCompany || '').trim();
                const num = (tx.attributes?.gradeNumber || '').replace(/\.0$/, '').trim();
                const rawGrade = `${company} ${num}`.trim() || 'raw';
                const canonicalGrade = tryNormalizeGrade(rawGrade);
                if (!canonicalGrade) continue;

                historicalBatchRows.push({
                  card_id: card.id,
                  source: 'alt',
                  grade: canonicalGrade,
                  price: p,
                  price_native: p,
                  currency: SOURCE_CURRENCY.alt,
                  price_kind: SOURCE_KIND.alt,
                  recorded_at: `${tx.date}T12:00:00Z`,
                });
                altComps++;
              }

              if (altComps > 0) {
                successfulSources.push('alt');
              }
            }
          }
        } catch {
          // Non-blocking background enrichment
        }
      })(),
    );
  }

  // G. Fanatics Collect Graded Sales Comps (Pokemon / One Piece high-value & variants)
  const isHighValueOrGrail =
    card.game_slug === 'pokemon' ||
    isVariant ||
    /manga|special|secret|sr|sec/i.test(card.rarity || card.name);
  if (isHighValueOrGrail) {
    scraperTasks.push(
      (async () => {
        try {
          const cleanCardName = card.name
            .replace(/\(.*\)/g, '')
            .replace(/ ex| vstar| vmax| gx/gi, '')
            .trim();
          const searchRes = await withTimeout(
            fanaticsClient.search({
              query: `${cleanCardName} ${baseNum}`.replace(/[#\/]/g, ' ').trim(),
              status: 'Sold',
              hitsPerPage: 20,
            }),
            15_000,
            'fanatics',
          );

          if (searchRes && searchRes.hits.length > 0) {
            const sixMonthsAgo = Math.floor((Date.now() - 180 * 24 * 60 * 60 * 1000) / 1000);
            let fanaticsComps = 0;

            for (const hit of searchRes.hits) {
              if (
                !hit.soldDate ||
                hit.soldDate < sixMonthsAgo ||
                !Number.isFinite(hit.currentPrice) ||
                hit.currentPrice <= 0
              ) {
                continue;
              }

              const titleLower = hit.title.toLowerCase();
              if (!titleLower.includes(cleanCardName.toLowerCase())) continue;

              // Fixed De Morgan bug: strictly require card number on token boundary
              const hasNumberToken = numberMatchesOnBoundary(hit.title, baseNum);
              if (!hasNumberToken) continue;

              // Enforce variant symmetry so base cards never absorb Parallel/Manga/SP comps
              const hitIsVariant = hasVariantKeywordToken(
                `${hit.title} ${hit.subtitle || ''}`,
              );
              if (isVariant !== hitIsVariant) continue;

              const rawGradeString =
                `${hit.gradingService || ''} ${hit.grade || ''}`.trim() || 'raw';
              const canonicalGrade = tryNormalizeGrade(rawGradeString);
              if (!canonicalGrade) continue;

              historicalBatchRows.push({
                card_id: card.id,
                source: 'fanatics',
                grade: canonicalGrade,
                price: hit.currentPrice,
                price_native: hit.currentPrice,
                currency: SOURCE_CURRENCY.fanatics,
                price_kind: SOURCE_KIND.fanatics,
                recorded_at: new Date(hit.soldDate * 1000).toISOString(),
              });
              fanaticsComps++;
            }

            if (fanaticsComps > 0) {
              successfulSources.push('fanatics');
            }
          }
        } catch {
          // Non-critical background enrichment
        }
      })(),
    );
  }

  // 3. BARRIER WAIT: Wait for all scrapers to complete for this card
  await Promise.allSettled(scraperTasks);

  // 4. Single batched historical insert for SnkrDunk + ALT + Fanatics comps
  if (historicalBatchRows.length > 0) {
    try {
      dualEngineComps += await batchInsertHistoricalPrices(db, historicalBatchRows);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[Lockstep] Batched historical insert failed for ${card.slug}:`, message);
    }
  }

  // 5. Unified Persistence: Save daily observations and sync headline
  //    (cards.price_cache_ttl is automatically synced by Postgres trigger mirror_headline_to_ttl)
  if (observations.length > 0) {
    await persistObservations(db, cardRef, observations, cardUpdates, mappings);

    // 6. Revalidate frontend cache ONLY when observations were persisted
    if (card.set_slug) {
      await revalidateCardPage(card.game_slug, card.set_slug, card.slug);
    }
  } else {
    // Advance last_price_fetch so the card rotates cleanly through the queue
    await db(`UPDATE cards SET last_price_fetch = NOW() WHERE id = $1`, [card.id]);
  }

  const durationMs = Date.now() - startTime;
  return {
    cardSlug: card.slug,
    success: true,
    observationsCount: observations.length,
    sourcesFound: successfulSources,
    dualEngineComps,
    durationMs,
  };
}
