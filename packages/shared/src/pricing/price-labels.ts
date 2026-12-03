import type { PriceKind } from '../domain/types';

const PRICE_KIND_LABELS: Record<PriceKind, string> = {
  market: 'Market',
  retail_sell: 'Retail (JP)',
  sold_guide: 'Sold guide',
  lowest_listing: 'Lowest listing',
  marketplace_ask: 'Ask',
};

export const SOURCE_DISPLAY_NAMES: Record<string, string> = {
  carousell_my: 'Carousell Malaysia',
  monsta_official: 'Monsta Official Store',
  tcgplayer: 'TCGplayer',
  snkrdunk: 'SNKRDUNK',
  pricecharting: 'PriceCharting',
  yuyutei: 'Yuyu-tei',
  cardrush: 'CardRush',
  cardmarket: 'Cardmarket',
  tcgrepublic: 'TCG Republic',
  ebay: 'eBay',
  alt: 'Alt (eBay Comps)',
  fanatics: 'Fanatics Collect',
};

export function formatSourceName(source: string | null | undefined): string {
  if (!source) return '';
  const key = source.toLowerCase();
  return (
    SOURCE_DISPLAY_NAMES[key] ||
    source.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase())
  );
}

export function priceKindLabel(kind: PriceKind | null | undefined): string {
  return kind ? PRICE_KIND_LABELS[kind] ?? 'Price' : 'Price';
}

export function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Normalize Postgres `NOW()::text` (`2026-12-03 06:30:00+00`) to strict ISO-8601 (`2026-12-03T06:30:00+00:00`)
  const normalized = trimmed
    .replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d+)?)/, '$1T$2')
    .replace(/([+-]\d{2})$/, '$1:00');
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

export function latestRecordedAt(sourcePrices: unknown): string | null {
  let latest: string | null = null;
  let latestTime = -Infinity;

  if (!sourcePrices || typeof sourcePrices !== 'object' || Array.isArray(sourcePrices)) {
    return null;
  }

  for (const value of Object.values(sourcePrices)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    const recordedAt = (value as { recorded_at?: unknown }).recorded_at;
    if (typeof recordedAt !== 'string') continue;

    const recordedTime = parseTimestampMs(recordedAt);
    if (recordedTime === null || recordedTime <= latestTime) continue;

    latest = recordedAt;
    latestTime = recordedTime;
  }

  return latest;
}
