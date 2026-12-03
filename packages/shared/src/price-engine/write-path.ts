import type { PgQuery } from '../db/client';
import type { CurrencyCode, PriceKind, PriceSource, QuarantineReason } from '../domain/types';
import { tryNormalizeGrade, type CanonicalGrade } from '../pricing/grades';
import { parseTimestampMs } from '../pricing/price-labels';
import { parseCardIdentity } from './card-number';
import { checkSelfConsistency } from './guards';
import { assertIdentity, type MatchEvidence } from './identity';
import { markForReverification, type SourceMapping, upsertMapping } from './mapping';

export type { PriceSource, PriceKind, CurrencyCode };

export const SOURCE_KIND: Record<PriceSource, PriceKind> = {
  tcgplayer: 'market',
  pricecharting: 'sold_guide',
  yuyutei: 'retail_sell',
  cardrush: 'lowest_listing',
  snkrdunk: 'sold_guide',
  cardmarket: 'market',
  carousell_my: 'sold_guide',
  monsta_official: 'retail_sell',
  alt: 'market',
  fanatics: 'lowest_listing',
  tcgrepublic: 'retail_sell',
  ebay: 'sold_guide',
};

export const SOURCE_CURRENCY: Record<PriceSource, CurrencyCode> = {
  tcgplayer: 'USD',
  pricecharting: 'USD',
  yuyutei: 'JPY',
  cardrush: 'JPY',
  snkrdunk: 'USD',
  cardmarket: 'EUR',
  carousell_my: 'MYR',
  monsta_official: 'MYR',
  alt: 'USD',
  fanatics: 'USD',
  tcgrepublic: 'USD',
  ebay: 'USD',
};

export const SOURCE_SCOPED_UPDATE_COLUMNS: Record<string, PriceSource> = {
  tcg_player_id: 'tcgplayer',
  print_run_info: 'tcgplayer',
};

export interface PriceObservation {
  source: PriceSource;
  grade: CanonicalGrade | string;
  priceUsd: number;
  priceNative: number | null;
  currency: CurrencyCode;
  evidence: MatchEvidence;
  recordedAt?: string;
}

export interface CardRef {
  id: string;
  slug: string;
  number: string;
  name: string;
}

export interface Headline {
  cents: number;
  source: PriceSource;
  kind: PriceKind;
  grade: CanonicalGrade;
}

const HEADLINE_KIND_PREFERENCE: readonly PriceKind[] = [
  'market',
  'sold_guide',
  'retail_sell',
  'lowest_listing',
  'marketplace_ask',
];

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export function selectHeadline(obs: readonly PriceObservation[]): Headline | null {
  const rawObservations = obs.filter(
    (observation) =>
      tryNormalizeGrade(observation.grade) === 'raw' &&
      Number.isFinite(observation.priceUsd) &&
      observation.priceUsd > 0,
  );

  for (const kind of HEADLINE_KIND_PREFERENCE) {
    const candidates = rawObservations.filter((observation) => SOURCE_KIND[observation.source] === kind);
    if (candidates.length === 0) continue;

    // Deterministic tiebreak by source name when prices are equal (key-order invariant)
    const winner = candidates.reduce((best, candidate) => {
      if (candidate.priceUsd !== best.priceUsd) {
        return candidate.priceUsd < best.priceUsd ? candidate : best;
      }
      return candidate.source < best.source ? candidate : best;
    });

    const cents = Math.round(winner.priceUsd * 100);
    if (cents <= 0) continue;

    return {
      cents,
      source: winner.source,
      kind,
      grade: 'raw',
    };
  }

  return null;
}

export interface GradedPrice {
  average: number;
  sources: Record<string, number>;
}

export type GradedPrices = Record<string, GradedPrice>;

export interface CurrentSourcePrice {
  usd: number;
  native: number | null;
  currency: CurrencyCode;
  kind: PriceKind;
  recorded_at: string;
}

function isPriceSource(value: string): value is PriceSource {
  return Object.prototype.hasOwnProperty.call(SOURCE_KIND, value);
}

/**
 * Pure, clock-injected headline selector.
 * Invariants:
 *  - Deterministic & independent of object key order.
 *  - Parses ISO UTC, timezone offsets, and Postgres `NOW()::text` space timestamps identically.
 *  - Missing/unparseable `recorded_at` is treated as stale whenever ANY fresh quote exists.
 */
export function selectHeadlineFromSourcePrices(
  sourcePrices: Record<string, CurrentSourcePrice>,
  now: Date = new Date(),
): Headline | null {
  const cutoffMs = now.getTime() - THIRTY_DAYS_MS;

  const parsedEntries = Object.entries(sourcePrices).flatMap(([source, price]) => {
    if (!isPriceSource(source) || !price || !Number.isFinite(price.usd) || price.usd <= 0) {
      return [];
    }
    const resolvedKind = price.kind || SOURCE_KIND[source] || 'market';
    if (!HEADLINE_KIND_PREFERENCE.includes(resolvedKind)) return [];

    const tsMs = parseTimestampMs(price.recorded_at);
    const isFresh = tsMs !== null && tsMs >= cutoffMs;

    return [{ source, usd: price.usd, kind: resolvedKind, isFresh }];
  });

  const hasFresh = parsedEntries.some((entry) => entry.isFresh);
  const candidates = hasFresh
    ? parsedEntries.filter((entry) => entry.isFresh)
    : parsedEntries;

  for (const kind of HEADLINE_KIND_PREFERENCE) {
    const kindCandidates = candidates.filter((candidate) => candidate.kind === kind);
    if (kindCandidates.length === 0) continue;

    const winner = kindCandidates.reduce((best, candidate) => {
      if (candidate.usd !== best.usd) {
        return candidate.usd < best.usd ? candidate : best;
      }
      return candidate.source < best.source ? candidate : best;
    });

    const cents = Math.round(winner.usd * 100);
    if (cents <= 0) continue;

    return {
      cents,
      source: winner.source,
      kind,
      grade: 'raw',
    };
  }

  return null;
}

export interface CurrentPriceRow {
  card_id: string;
  source_prices: Record<string, CurrentSourcePrice>;
  graded_prices: GradedPrices;
  headline_cents: number | null;
  headline_source: PriceSource | null;
  headline_kind: PriceKind | null;
  headline_currency: CurrencyCode | null;
  headline_grade: CanonicalGrade | null;
  computed_at: string;
}

/**
 * Deduplicates per (grade, source) BEFORE computing average, and strictly rejects
 * non-positive / non-finite / unsupported-grade observations.
 * Invariant: ∀ grade: graded[grade].average === mean(Object.values(graded[grade].sources))
 */
export function shapeGradedPrices(obs: readonly PriceObservation[]): GradedPrices {
  const grouped = new Map<CanonicalGrade, Record<string, number>>();

  for (const observation of obs) {
    if (!Number.isFinite(observation.priceUsd) || observation.priceUsd <= 0) continue;
    const grade = tryNormalizeGrade(observation.grade);
    if (!grade || grade === 'raw') continue;

    const sources = grouped.get(grade) ?? {};
    sources[observation.source] = observation.priceUsd;
    grouped.set(grade, sources);
  }

  return Object.fromEntries(
    [...grouped.entries()]
      .filter(([, sources]) => Object.keys(sources).length > 0)
      .map(([grade, sources]) => {
        const values = Object.values(sources);
        const average = values.reduce((sum, v) => sum + v, 0) / values.length;
        return [grade, { average, sources }];
      }),
  );
}

function mergeGradedPrices(existing: GradedPrices, fresh: GradedPrices): GradedPrices {
  const merged: GradedPrices = {};

  for (const [grade, entry] of Object.entries(existing)) {
    const cleanSources: Record<string, number> = {};
    for (const [src, val] of Object.entries(entry?.sources ?? {})) {
      if (Number.isFinite(val) && val > 0) cleanSources[src] = val;
    }
    const vals = Object.values(cleanSources);
    if (vals.length > 0) {
      merged[grade] = {
        average: vals.reduce((s, v) => s + v, 0) / vals.length,
        sources: cleanSources,
      };
    }
  }

  for (const [grade, freshGrade] of Object.entries(fresh)) {
    const sources: Record<string, number> = {
      ...(merged[grade]?.sources ?? {}),
      ...freshGrade.sources,
    };
    const values = Object.values(sources).filter((v) => Number.isFinite(v) && v > 0);
    if (values.length > 0) {
      merged[grade] = {
        average: values.reduce((sum, value) => sum + value, 0) / values.length,
        sources,
      };
    }
  }

  return merged;
}

export function shapeCurrentRow(
  cardId: string,
  acceptedObs: readonly PriceObservation[],
  headline: Headline | null,
  recordedAt: string,
): CurrentPriceRow {
  const sourcePrices: Record<string, CurrentSourcePrice> = {};

  for (const observation of acceptedObs) {
    if (
      tryNormalizeGrade(observation.grade) !== 'raw' ||
      !Number.isFinite(observation.priceUsd) ||
      observation.priceUsd <= 0
    ) {
      continue;
    }

    sourcePrices[observation.source] = {
      usd: observation.priceUsd,
      native: observation.priceNative,
      currency: observation.currency,
      kind: SOURCE_KIND[observation.source],
      recorded_at: observation.recordedAt ?? recordedAt,
    };
  }

  return {
    card_id: cardId,
    source_prices: sourcePrices,
    graded_prices: shapeGradedPrices(acceptedObs),
    headline_cents: headline?.cents ?? null,
    headline_source: headline?.source ?? null,
    headline_kind: headline?.kind ?? null,
    // headline_cents is ALWAYS USD cents; native currency stays inside source_prices[src].currency
    headline_currency: headline ? 'USD' : null,
    headline_grade: headline?.grade ?? null,
    computed_at: recordedAt,
  };
}

function writeFailure(card: CardRef, operation: string, error: unknown): never {
  const detail =
    error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : String(error);
  throw new Error(`[price-engine] ${card.slug}: ${operation} failed: ${detail}`);
}

async function queryDb<T>(
  db: PgQuery,
  card: CardRef,
  operation: string,
  text: string,
  params: readonly unknown[] = [],
): Promise<T[]> {
  try {
    return (await db(text, params)) as T[];
  } catch (error) {
    writeFailure(card, operation, error);
  }
}

export interface PersistResult {
  written: number;
  quarantined: number;
  historyRows: number;
  headline: Headline | null;
}

function quarantineEvidence(
  card: CardRef,
  observation: PriceObservation,
  details: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    expected: { number: card.number, name: card.name },
    expectedNumber: card.number,
    matched: observation.evidence ?? null,
    ...(observation.evidence ?? {}),
    ...details,
  };
}

function normalizeSetForDrift(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

function hasSetDrift(
  observation: PriceObservation,
  mapping: SourceMapping | undefined,
): boolean {
  const storedSet = mapping?.externalSet?.trim();
  const fetchedSet = observation.evidence?.externalSet?.trim();
  if (!storedSet || !fetchedSet) return false;
  return normalizeSetForDrift(storedSet) !== normalizeSetForDrift(fetchedSet);
}

interface QuarantineRow {
  card_id: string;
  source: PriceSource;
  grade: CanonicalGrade;
  price: number;
  price_native: number | null;
  currency: CurrencyCode;
  price_kind: PriceKind;
  reason: QuarantineReason;
  evidence: Record<string, unknown>;
}

/**
 * Conservation invariant: `result.written + result.quarantined === obs.length` (no silent drops).
 * Ordering invariant: `price_history` insert strictly precedes `card_price_current` upsert.
 * Clock purity: pass `now` explicitly in tests (defaults to `new Date()` in prod).
 */
export async function persistObservations(
  db: PgQuery,
  card: CardRef,
  obs: readonly PriceObservation[],
  extraUpdates: Record<string, unknown> = {},
  mappings: readonly SourceMapping[] = [],
  now: Date = new Date(),
): Promise<PersistResult> {
  const recordedAt = now.toISOString();
  const acceptedObservations: PriceObservation[] = [];
  const quarantineRows: QuarantineRow[] = [];
  const mappingsBySource = new Map(mappings.map((mapping) => [mapping.source, mapping]));

  const normalizedGrades = obs.map((observation) => tryNormalizeGrade(observation.grade));
  const identityVerdicts = obs.map((observation) => {
    if (observation.source === 'carousell_my' || observation.source === 'monsta_official') {
      return { ok: true as const };
    }
    return assertIdentity(
      { number: card.number, slug: card.slug, name: card.name },
      observation.evidence,
      observation.source !== 'yuyutei',
    );
  });

  const identityApprovedObservations = obs.filter((observation, index) => (
    normalizedGrades[index] !== null &&
    Number.isFinite(observation.priceUsd) &&
    observation.priceUsd > 0 &&
    identityVerdicts[index]?.ok === true &&
    (observation.evidence?.inStock !== false ||
      observation.source === 'yuyutei' ||
      observation.source === 'carousell_my') &&
    !hasSetDrift(observation, mappingsBySource.get(observation.source))
  ));

  const isVariant =
    parseCardIdentity(card.number, card.slug).kind === 'variant' ||
    /\b(?:manga|parallel|special\s+card|wanted)\b/i.test(card.name);

  for (const [index, observation] of obs.entries()) {
    const canonicalGrade = normalizedGrades[index];
    const safeQuarantinePrice =
      Number.isFinite(observation.priceUsd) && observation.priceUsd >= 0
        ? observation.priceUsd
        : 0;

    // 1. Reject unsupported graded slabs rather than silently demoting them to 'raw'
    if (canonicalGrade === null) {
      quarantineRows.push({
        card_id: card.id,
        source: observation.source,
        grade: 'raw',
        price: safeQuarantinePrice,
        price_native: observation.priceNative,
        currency: observation.currency,
        price_kind: SOURCE_KIND[observation.source],
        reason: 'unsupported-grade',
        evidence: quarantineEvidence(card, observation, { rawGrade: observation.grade }),
      });
      continue;
    }

    // 2. Reject non-positive / non-finite USD prices before they can poison history or medians
    if (!Number.isFinite(observation.priceUsd) || observation.priceUsd <= 0) {
      quarantineRows.push({
        card_id: card.id,
        source: observation.source,
        grade: canonicalGrade,
        price: safeQuarantinePrice,
        price_native: observation.priceNative,
        currency: observation.currency,
        price_kind: SOURCE_KIND[observation.source],
        reason: 'invalid-price',
        evidence: quarantineEvidence(card, observation, { rejectedPriceUsd: observation.priceUsd }),
      });
      continue;
    }

    const mapping = mappingsBySource.get(observation.source);
    if (hasSetDrift(observation, mapping)) {
      quarantineRows.push({
        card_id: card.id,
        source: observation.source,
        grade: canonicalGrade,
        price: observation.priceUsd,
        price_native: observation.priceNative,
        currency: observation.currency,
        price_kind: SOURCE_KIND[observation.source],
        reason: 'title-drift',
        evidence: quarantineEvidence(card, observation, {
          storedExternalSet: mapping?.externalSet,
        }),
      });
      try {
        await markForReverification(db, card.id, observation.source);
      } catch (error) {
        console.error(
          `[price-engine] ${card.slug}: failed to mark ${observation.source} for reverification`,
          error,
        );
      }
      continue;
    }

    const identity = identityVerdicts[index];
    if (!identity.ok) {
      quarantineRows.push({
        card_id: card.id,
        source: observation.source,
        grade: canonicalGrade,
        price: observation.priceUsd,
        price_native: observation.priceNative,
        currency: observation.currency,
        price_kind: SOURCE_KIND[observation.source],
        reason: identity.reason,
        evidence: quarantineEvidence(card, observation),
      });
      continue;
    }

    const corroborating = identityApprovedObservations
      .filter(
        (other) =>
          other !== observation &&
          other.source !== observation.source &&
          tryNormalizeGrade(other.grade) === canonicalGrade,
      )
      .map((other) => other.priceUsd);

    // Cross-source catastrophe guard for variants (Pattern 9)
    if (isVariant && (observation.source === 'pricecharting' || observation.source === 'cardrush')) {
      const benchmarkPrice = identityApprovedObservations.find(
        (o) =>
          (o.source === 'snkrdunk' || o.source === 'yuyutei') &&
          tryNormalizeGrade(o.grade) === canonicalGrade,
      )?.priceUsd;

      if (benchmarkPrice && benchmarkPrice >= 50 && benchmarkPrice / observation.priceUsd > 6) {
        quarantineRows.push({
          card_id: card.id,
          source: observation.source,
          grade: canonicalGrade,
          price: observation.priceUsd,
          price_native: observation.priceNative,
          currency: observation.currency,
          price_kind: SOURCE_KIND[observation.source],
          reason: 'corrupted-variant-aggregation',
          evidence: quarantineEvidence(card, observation, {
            benchmarkSource: 'corroborated',
            benchmarkPrice,
            ratio: benchmarkPrice / observation.priceUsd,
          }),
        });
        continue;
      }
    }

    const consistency = await checkSelfConsistency(
      db,
      {
        cardId: card.id,
        source: observation.source,
        grade: canonicalGrade,
        priceUsd: observation.priceUsd,
      },
      corroborating,
    );

    if (!consistency.ok) {
      quarantineRows.push({
        card_id: card.id,
        source: observation.source,
        grade: canonicalGrade,
        price: observation.priceUsd,
        price_native: observation.priceNative,
        currency: observation.currency,
        price_kind: SOURCE_KIND[observation.source],
        reason: 'ratio-vs-median',
        evidence: quarantineEvidence(card, observation, {
          median: consistency.median,
          ratio: consistency.ratio,
        }),
      });
      continue;
    }

    if (mapping && mapping.externalTitle === null) {
      try {
        await upsertMapping(
          db,
          {
            ...mapping,
            externalTitle: observation.evidence.externalTitle ?? null,
            externalSet: observation.evidence.externalSet ?? mapping.externalSet,
            verifiedAt: recordedAt,
          },
          { force: true },
        );
      } catch (error) {
        console.error(
          `[price-engine] ${card.slug}: failed to backfill ${observation.source} mapping evidence`,
          error,
        );
      }
    }

    acceptedObservations.push({ ...observation, grade: canonicalGrade });
  }

  const batchHeadline = selectHeadline(acceptedObservations);
  const freshCurrentRow = shapeCurrentRow(card.id, acceptedObservations, batchHeadline, recordedAt);

  let historyRows = acceptedObservations.map((observation) => ({
    card_id: card.id,
    price: observation.priceUsd,
    source: observation.source,
    grade: observation.grade as CanonicalGrade,
    price_native: observation.priceNative,
    currency: observation.currency,
    price_kind: SOURCE_KIND[observation.source],
    recorded_at: recordedAt,
  }));

  if (quarantineRows.length > 0) {
    await queryDb(
      db,
      card,
      'price_quarantine insert',
      `INSERT INTO price_quarantine (
         card_id, source, grade, price, price_native, currency, price_kind, reason, evidence
       )
       SELECT card_id, source, grade, price, price_native, currency, price_kind, reason, evidence
       FROM jsonb_to_recordset($1::jsonb) AS rows(
         card_id uuid,
         source price_source,
         grade text,
         price numeric,
         price_native numeric,
         currency text,
         price_kind price_kind,
         reason text,
         evidence jsonb
       )`,
      [JSON.stringify(quarantineRows)],
    );
  }

  if (historyRows.length > 0) {
    const recentCutoff = new Date(now.getTime() - 15 * 60 * 1000).toISOString();
    const recentRows = await queryDb<{ source: unknown; grade: unknown; price: unknown }>(
      db,
      card,
      'price_history recent-row select',
      `SELECT source, grade, price
       FROM price_history
       WHERE card_id = $1 AND recorded_at >= $2`,
      [card.id, recentCutoff],
    );

    const recentKeys = new Set(
      recentRows.map((recent) =>
        [String(recent.source), String(recent.grade), Number(recent.price)].join('\u0000'),
      ),
    );
    historyRows = historyRows.filter(
      (row) => !recentKeys.has([row.source, row.grade, row.price].join('\u0000')),
    );

    if (historyRows.length > 0) {
      // price_history is strictly append-only.
      await queryDb(
        db,
        card,
        'price_history insert',
        `INSERT INTO price_history (
           card_id, price, source, grade, price_native, currency, price_kind, recorded_at
         )
         SELECT card_id, price, source, grade, price_native, currency, price_kind, recorded_at
         FROM jsonb_to_recordset($1::jsonb) AS rows(
           card_id uuid,
           price numeric,
           source price_source,
           grade text,
           price_native numeric,
           currency text,
           price_kind price_kind,
           recorded_at timestamptz
         )`,
        [JSON.stringify(historyRows)],
      );
    }
  }

  const acceptedSources = new Set(acceptedObservations.map((observation) => observation.source));
  const scopedExtraUpdates = Object.fromEntries(
    Object.entries(extraUpdates).filter(([column]) => {
      const source = SOURCE_SCOPED_UPDATE_COLUMNS[column];
      return !source || acceptedSources.has(source);
    }),
  );

  const currentRows = await queryDb<Pick<CurrentPriceRow, 'source_prices' | 'graded_prices'>>(
    db,
    card,
    'card_price_current select',
    `SELECT source_prices, graded_prices
     FROM card_price_current
     WHERE card_id = $1
     LIMIT 1`,
    [card.id],
  );

  const existingCurrentRow = currentRows[0] ?? null;
  const mergedSourcePrices: Record<string, CurrentSourcePrice> = {
    ...(existingCurrentRow?.source_prices ?? {}),
    ...freshCurrentRow.source_prices,
  };
  const mergedGradedPrices = mergeGradedPrices(
    existingCurrentRow?.graded_prices ?? {},
    freshCurrentRow.graded_prices,
  );
  const headline = selectHeadlineFromSourcePrices(mergedSourcePrices, now);
  const currentRow: CurrentPriceRow = {
    ...freshCurrentRow,
    source_prices: mergedSourcePrices,
    graded_prices: mergedGradedPrices,
    headline_cents: headline?.cents ?? null,
    headline_source: headline?.source ?? null,
    headline_kind: headline?.kind ?? null,
    headline_currency: headline ? 'USD' : null,
    headline_grade: headline?.grade ?? null,
  };

  await queryDb(
    db,
    card,
    'card_price_current upsert',
    `INSERT INTO card_price_current (
       card_id, source_prices, graded_prices, headline_cents, headline_source,
       headline_kind, headline_currency, headline_grade, computed_at
     )
     VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (card_id) DO UPDATE SET
       source_prices = EXCLUDED.source_prices,
       graded_prices = EXCLUDED.graded_prices,
       headline_cents = EXCLUDED.headline_cents,
       headline_source = EXCLUDED.headline_source,
       headline_kind = EXCLUDED.headline_kind,
       headline_currency = EXCLUDED.headline_currency,
       headline_grade = EXCLUDED.headline_grade,
       computed_at = EXCLUDED.computed_at`,
    [
      currentRow.card_id,
      JSON.stringify(currentRow.source_prices),
      JSON.stringify(currentRow.graded_prices),
      currentRow.headline_cents,
      currentRow.headline_source,
      currentRow.headline_kind,
      currentRow.headline_currency,
      currentRow.headline_grade,
      currentRow.computed_at,
    ],
  );

  const cardUpdates: Record<string, unknown> = {};
  for (const [column, value] of Object.entries(scopedExtraUpdates)) {
    if (value === undefined) continue;
    if (!Object.prototype.hasOwnProperty.call(SOURCE_SCOPED_UPDATE_COLUMNS, column)) continue;
    cardUpdates[column] = value;
  }
  const cardUpdateEntries = Object.entries(cardUpdates);
  const cardSetClauses = cardUpdateEntries.map(([column], index) => `${column} = $${index + 2}`);
  cardSetClauses.push(`last_price_fetch = $${cardUpdateEntries.length + 2}`);
  const cardParams = [
    card.id,
    ...cardUpdateEntries.map(([, value]) =>
      typeof value === 'object' && value !== null ? JSON.stringify(value) : value,
    ),
    recordedAt,
  ];

  await queryDb(
    db,
    card,
    'cards update',
    `UPDATE cards
     SET ${cardSetClauses.join(', ')}
     WHERE id = $1`,
    cardParams,
  );

  return {
    written: acceptedObservations.length,
    quarantined: quarantineRows.length,
    historyRows: historyRows.length,
    headline,
  };
}
