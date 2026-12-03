import type { PgQuery } from '../db/client';

export interface ConsistencyInput {
  cardId: string;
  source: string;
  grade: string;
  priceUsd: number;
}

export type ConsistencyVerdict =
  | { ok: true }
  | { ok: false; median: number; ratio: number };

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle];
  return (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * Symmetric ratio >= 1 for positive finite prices.
 * Any non-positive or non-finite input returns +Infinity so it ALWAYS fails guards.
 */
export function ratioBetween(left: number, right: number): number {
  if (!Number.isFinite(left) || !Number.isFinite(right) || left <= 0 || right <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.max(left / right, right / left);
}

/**
 * Pure consistency decision — testable directly by fast-check PBTs without DB mocks.
 */
export function evaluateSelfConsistency(
  priceUsd: number,
  historyPrices: readonly number[],
  corroborating: readonly number[],
): ConsistencyVerdict {
  if (!Number.isFinite(priceUsd) || priceUsd <= 0) {
    return { ok: false, median: 0, ratio: Number.POSITIVE_INFINITY };
  }

  const validHistory = historyPrices.filter((p) => Number.isFinite(p) && p > 0);
  if (validHistory.length < 3) return { ok: true };

  const trailingMedian = median(validHistory);
  const ratio = ratioBetween(priceUsd, trailingMedian);

  const hasCorroboration = corroborating.some(
    (price) => Number.isFinite(price) && price > 0 && ratioBetween(priceUsd, price) <= 2,
  );

  // 8x trailing median is the catastrophe boundary (wrong-product matches land at 30-100x).
  if (ratio <= 8 || hasCorroboration) return { ok: true };
  return { ok: false, median: trailingMedian, ratio };
}

export async function checkSelfConsistency(
  db: PgQuery,
  input: ConsistencyInput,
  corroborating: number[],
): Promise<ConsistencyVerdict> {
  if (!Number.isFinite(input.priceUsd) || input.priceUsd <= 0) {
    return { ok: false, median: 0, ratio: Number.POSITIVE_INFINITY };
  }

  let rows: Array<{ price: unknown }>;
  try {
    rows = (await db(
      `SELECT price
       FROM price_history
       WHERE card_id = $1 AND source = $2 AND grade = $3 AND price > 0
       ORDER BY recorded_at DESC
       LIMIT 5`,
      [input.cardId, input.source, input.grade],
    )) as Array<{ price: unknown }>;
  } catch (error) {
    throw new Error(
      `[price-engine] price_history consistency read failed: ${String(
        error instanceof Error ? error.message : error,
      )}`,
    );
  }

  const historyPrices = rows
    .map((row) => Number(row.price))
    .filter((price) => Number.isFinite(price) && price > 0);

  return evaluateSelfConsistency(input.priceUsd, historyPrices, corroborating);
}
