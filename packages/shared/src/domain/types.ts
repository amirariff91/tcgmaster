/**
 * Canonical domain types, branded invariants, and shared unions.
 * Single source of truth aligned with Postgres enums/CHECK constraints in db/migrations/.
 */

export const PRICE_SOURCES = [
  'tcgplayer',
  'pricecharting',
  'yuyutei',
  'cardrush',
  'snkrdunk',
  'cardmarket',
  'carousell_my',
  'monsta_official',
  'alt',
  'fanatics',
  'tcgrepublic',
  'ebay',
] as const;

export type PriceSource = (typeof PRICE_SOURCES)[number];

export const PRICE_KINDS = [
  'market',
  'lowest_listing',
  'retail_sell',
  'sold_guide',
  'marketplace_ask',
] as const;

export type PriceKind = (typeof PRICE_KINDS)[number];

export const SOURCE_CURRENCIES = ['USD', 'JPY', 'EUR', 'MYR'] as const;
export type CurrencyCode = (typeof SOURCE_CURRENCIES)[number];

export const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'JPY', 'CAD', 'AUD', 'MYR'] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export const QUARANTINE_REASONS = [
  'number-mismatch',
  'language-mismatch',
  'title-drift',
  'variant-mismatch',
  'ratio-vs-median',
  'corrupted-variant-aggregation',
  'no-evidence',
  'sold-out',
  'manual-mapping-correction',
  'invalid-price',
  'unsupported-grade',
] as const;

export type QuarantineReason = (typeof QUARANTINE_REASONS)[number];

// Branded primitive invariants (constructed only via validated factories)
export type BaseCardNumber = string & { readonly __brand: 'BaseCardNumber' };
export type VariantSuffix = string & { readonly __brand: 'VariantSuffix' };
export type PositiveUsd = number & { readonly __brand: 'PositiveUsd' };
export type PositiveCents = number & { readonly __brand: 'PositiveCents' };
export type CardPath = `${string}/${string}/${string}` & { readonly __brand: 'CardPath' };

export type CardIdentity =
  | { readonly kind: 'base'; readonly baseNumber: BaseCardNumber }
  | { readonly kind: 'variant'; readonly baseNumber: BaseCardNumber; readonly suffix: VariantSuffix };

export function asPositiveUsd(value: unknown): PositiveUsd | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return value as PositiveUsd;
}

export function asPositiveCents(value: unknown): PositiveCents | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  const rounded = Math.round(value);
  return rounded > 0 ? (rounded as PositiveCents) : null;
}

export function buildCardPath(gameSlug: string, setSlug: string, cardSlug: string): CardPath {
  const clean = (s: string) => s.trim().replace(/^\/+|\/+$/g, '');
  const g = clean(gameSlug);
  const s = clean(setSlug);
  const c = clean(cardSlug);
  if (!g || !s || !c || g.includes('/') || s.includes('/') || c.includes('/') || g === 'undefined' || s === 'undefined' || c === 'undefined') {
    throw new Error(`Invalid CardPath segments: (${JSON.stringify(gameSlug)}, ${JSON.stringify(setSlug)}, ${JSON.stringify(cardSlug)})`);
  }
  return `${g}/${s}/${c}` as CardPath;
}

export function isValidCardPath(path: string): path is CardPath {
  const parts = path.split('/');
  return (
    parts.length === 3 &&
    parts.every((p) => p.length > 0 && p !== 'undefined' && p !== 'null' && !/\s/.test(p))
  );
}

// Shared DB entity records (replaces 2,265-LOC generated Supabase database.types.ts)
export interface PriceAlertRecord {
  id: string;
  user_id: string;
  card_id: string;
  variant_id: string | null;
  grade: string;
  grading_company_id: string | null;
  threshold_percent: number;
  direction: 'up' | 'down' | 'both';
  baseline_price: number | null;
  is_active: boolean;
  last_triggered: string | null;
  trigger_count: number;
  delivery_method: 'email' | 'push' | 'both';
  created_at: string;
}

export interface CardDisplay {
  id: string;
  name: string;
  slug: string;
  number: string;
  rarity: string | null;
  image_url: string | null;
  local_image_url?: string | null;
  set_slug: string;
  set_name: string;
  game_slug: string;
  raw_price: number | null;
  psa10_price?: number | null;
  pokemon_type?: string | null;
  curation_status?: string | null;
}

export interface SetDisplay {
  id: string;
  name: string;
  slug: string;
  game_slug: string;
  release_date: string | null;
  card_count: number | null;
  image_url: string | null;
  avg_price?: number | null;
  total_value?: number | null;
}

export const pokemonTypeColors: Record<string, string> = {
  Fire: 'bg-orange-500/20 text-orange-300 border-orange-500/30',
  Water: 'bg-blue-500/20 text-blue-300 border-blue-500/30',
  Grass: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
  Lightning: 'bg-yellow-500/20 text-yellow-300 border-yellow-500/30',
  Psychic: 'bg-purple-500/20 text-purple-300 border-purple-500/30',
  Fighting: 'bg-amber-600/20 text-amber-300 border-amber-600/30',
  Darkness: 'bg-slate-600/30 text-slate-300 border-slate-500/30',
  Metal: 'bg-zinc-500/20 text-zinc-300 border-zinc-500/30',
  Dragon: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30',
  Colorless: 'bg-zinc-400/20 text-zinc-200 border-zinc-400/30',
  Fairy: 'bg-pink-500/20 text-pink-300 border-pink-500/30',
};

export const rarityColors: Record<string, string> = {
  'Secret Rare': 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  'Ultra Rare': 'bg-purple-500/20 text-purple-300 border-purple-500/40',
  'Special Art Rare': 'bg-pink-500/20 text-pink-300 border-pink-500/40',
  'Illustration Rare': 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40',
  'Holo Rare': 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40',
  Rare: 'bg-blue-500/20 text-blue-300 border-blue-500/40',
  Uncommon: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30',
  Common: 'bg-zinc-500/20 text-zinc-300 border-zinc-500/30',
  Promo: 'bg-rose-500/20 text-rose-300 border-rose-500/40',
  Leader: 'bg-red-500/20 text-red-300 border-red-500/40',
  'Super Rare': 'bg-amber-500/20 text-amber-300 border-amber-500/40',
};
