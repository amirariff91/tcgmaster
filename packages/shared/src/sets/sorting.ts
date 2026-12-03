/**
 * Strict weak ordering set sorter.
 * Maps every item to a total lexicographic key tuple so irreflexivity, antisymmetry,
 * transitivity, and permutation-invariance hold mathematically for ALL inputs
 * (including null priorities and invalid release_date strings like 'TBD').
 */

export interface SetSortItem {
  id: string;
  name: string;
  slug: string;
  release_date?: string | null;
  card_count?: number | null;
  priority?: number | null;
}

function safeDateMs(raw: string | null | undefined): number {
  if (!raw) return Number.NEGATIVE_INFINITY;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
}

function safePriority(raw: number | null | undefined): { hasPriority: 0 | 1; value: number } {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { hasPriority: 0, value: raw };
  }
  return { hasPriority: 1, value: 0 };
}

function getOpTier(s: SetSortItem): number {
  const slug = (s.slug || '').toLowerCase();
  const name = (s.name || '').toUpperCase();
  if (slug.startsWith('op-op-') || name.startsWith('OP-') || name.startsWith('OP ')) return 1;
  if (slug.startsWith('op-eb-') || name.startsWith('EB-') || name.startsWith('EB ')) return 2;
  if (slug.startsWith('op-prb-') || name.startsWith('PRB-') || name.startsWith('PRB ')) return 3;
  if (slug.startsWith('op-st-') || name.startsWith('ST-') || name.startsWith('ST ')) return 4;
  return 5;
}

function getDbfwTier(s: SetSortItem): number {
  const slug = (s.slug || '').toLowerCase();
  const name = (s.name || '').toUpperCase();
  if (
    slug.startsWith('dbfw-fb') ||
    name.startsWith('FB') ||
    name.includes('AWAKENED PULSE') ||
    name.includes('BLAZING AURA') ||
    name.includes('RAGING ROAR') ||
    name.includes('ULTRA LIMIT')
  ) {
    return 1;
  }
  if (slug.startsWith('dbfw-sb') || name.startsWith('SB')) return 2;
  if (slug.startsWith('dbfw-fs') || name.startsWith('FS') || name.includes('STARTER DECK')) return 3;
  return 4;
}

function compareNumDesc(a: number, b: number): number {
  if (a === b) return 0;
  return a > b ? -1 : 1;
}

function compareNumAsc(a: number, b: number): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function compareStrAsc(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Total comparator for SetSortItem — guarantees strict weak ordering by construction.
 */
export function compareSetsForGame(a: SetSortItem, b: SetSortItem, gameSlug: string): number {
  if (gameSlug === 'pokemon' || gameSlug === 'riftbound' || gameSlug === 'boboiboy') {
    return (
      compareNumDesc(safeDateMs(a.release_date), safeDateMs(b.release_date)) ||
      compareStrAsc(a.name, b.name) ||
      compareStrAsc(a.slug, b.slug) ||
      compareStrAsc(a.id, b.id)
    );
  }

  if (gameSlug === 'one-piece') {
    return (
      compareNumAsc(getOpTier(a), getOpTier(b)) ||
      compareNumDesc(safeDateMs(a.release_date), safeDateMs(b.release_date)) ||
      b.slug.localeCompare(a.slug, 'en', { numeric: true, sensitivity: 'base' }) ||
      compareStrAsc(a.slug, b.slug) ||
      compareStrAsc(a.id, b.id)
    );
  }

  if (gameSlug === 'dbfw') {
    return (
      compareNumAsc(getDbfwTier(a), getDbfwTier(b)) ||
      compareNumDesc(safeDateMs(a.release_date), safeDateMs(b.release_date)) ||
      b.slug.localeCompare(a.slug, 'en', { numeric: true, sensitivity: 'base' }) ||
      compareStrAsc(a.slug, b.slug) ||
      compareStrAsc(a.id, b.id)
    );
  }

  // Default: prioritized items first (highest priority first), then unprioritized, then date DESC, then name/slug/id
  const prioA = safePriority(a.priority);
  const prioB = safePriority(b.priority);
  return (
    compareNumAsc(prioA.hasPriority, prioB.hasPriority) ||
    compareNumDesc(prioA.value, prioB.value) ||
    compareNumDesc(safeDateMs(a.release_date), safeDateMs(b.release_date)) ||
    compareStrAsc(a.name, b.name) ||
    compareStrAsc(a.slug, b.slug) ||
    compareStrAsc(a.id, b.id)
  );
}

export function sortSetsForGame<T extends SetSortItem>(sets: readonly T[], gameSlug: string): T[] {
  return [...sets].sort((a, b) => compareSetsForGame(a, b, gameSlug));
}
