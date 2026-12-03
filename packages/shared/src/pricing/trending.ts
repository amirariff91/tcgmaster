/**
 * Price 24h delta & trending score calculations.
 * Fixes:
 *  - Order-independent time sorting (never relies on caller pre-sorting).
 *  - Isolates each (source, grade) series and prefers 'raw' series so a newer
 *    unrelated graded tick never masks a 24h raw price move.
 *  - Guarantees finite [0, 1] output on calculateTrendingScore even under NaN/Infinity inputs.
 */

import { parseTimestampMs } from './price-labels';

export interface PriceTick {
  price: number;
  recorded_at: string;
  source?: string | null;
  grade?: string | null;
}

const HOUR_MS = 60 * 60 * 1000;

export function calculatePriceChange24h(
  ticks: readonly PriceTick[],
  preferredGrade: string = 'raw',
): number | null {
  const valid = ticks
    .map((t) => ({
      price: Number(t.price),
      ts: parseTimestampMs(t.recorded_at),
      source: (t.source || 'default').toLowerCase(),
      grade: (t.grade || 'raw').toLowerCase(),
    }))
    .filter((t): t is { price: number; ts: number; source: string; grade: string } => (
      t.ts !== null && Number.isFinite(t.price) && t.price > 0
    ));

  if (valid.length < 2) return null;

  // Group into homogeneous (grade, source) series so graded/raw or cross-source quotes never mix
  const bySeries = new Map<string, Array<{ price: number; ts: number; grade: string }>>();
  for (const row of valid) {
    const key = `${row.grade}\0${row.source}`;
    const list = bySeries.get(key) ?? [];
    list.push({ price: row.price, ts: row.ts, grade: row.grade });
    bySeries.set(key, list);
  }

  const preferred = preferredGrade.toLowerCase();
  const candidates: Array<{ delta: number; latestTs: number; isPreferredGrade: boolean }> = [];

  for (const series of bySeries.values()) {
    if (series.length < 2) continue;
    series.sort((a, b) => b.ts - a.ts);
    const latest = series[0];
    const targetTs = latest.ts - 24 * HOUR_MS;

    // Find closest historical tick at least 12h before latest (within 7d window)
    let baseline: { price: number; ts: number } | null = null;
    let bestDist = Infinity;
    for (let i = 1; i < series.length; i++) {
      const point = series[i];
      const ageHours = (latest.ts - point.ts) / HOUR_MS;
      if (ageHours < 12 || ageHours > 24 * 7) continue;
      const dist = Math.abs(point.ts - targetTs);
      if (dist < bestDist) {
        bestDist = dist;
        baseline = point;
      }
    }

    if (!baseline || baseline.price <= 0) continue;
    const delta = ((latest.price - baseline.price) / baseline.price) * 100;
    if (!Number.isFinite(delta)) continue;

    candidates.push({
      delta,
      latestTs: latest.ts,
      isPreferredGrade: latest.grade === preferred,
    });
  }

  if (candidates.length === 0) return null;

  // Prefer the requested grade ('raw') first, then freshest observation
  candidates.sort((a, b) => {
    if (a.isPreferredGrade !== b.isPreferredGrade) return a.isPreferredGrade ? -1 : 1;
    return b.latestTs - a.latestTs;
  });

  return Math.round(candidates[0].delta * 100) / 100;
}

export function calculateTrendingScore(
  priceChange24h: number | null | undefined,
  priceChange7d: number | null | undefined,
  searchCount24h: number | null | undefined,
  collectionAdds24h: number | null | undefined,
): number {
  const safeAbs = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.abs(v) : 0;
  const safePos = (v: number | null | undefined) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

  const p24 = Math.min(safeAbs(priceChange24h) / 50, 1);
  const p7 = Math.min(safeAbs(priceChange7d) / 100, 1);
  const s24 = Math.min(safePos(searchCount24h) / 100, 1);
  const c24 = Math.min(safePos(collectionAdds24h) / 50, 1);

  const score = p24 * 0.4 + p7 * 0.2 + s24 * 0.25 + c24 * 0.15;
  if (!Number.isFinite(score)) return 0;
  return Math.max(0, Math.min(1, Math.round(score * 10000) / 10000));
}
