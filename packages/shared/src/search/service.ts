/**
 * Search Service — single-query pagination, Zod-validated Valkey cache, canonical 3-segment paths.
 * Fixes:
 *  - Eliminates double COUNT(*) + split-fetch custom-sort empty-page bug (Counterexample #17).
 *  - Validates cached trending/search payloads with Zod (eliminating triple-slug bug #16).
 *  - Returns real `gameSlug` on autocomplete set suggestions (never hardcoding 'pokemon').
 *  - Strictly fail-open cache (never 500s on cache outage).
 */

import { z } from 'zod';
import { CACHE_KEYS, CACHE_TTL, cacheGet, cacheSet } from '../cache/valkey';
import { dbQuery } from '../db/client';
import { buildCardPath, isValidCardPath } from '../domain/types';
import { lookupGraded } from '../pricing/grades';
import { parseSearchQuery, scoreCardMatch, type ParsedQuery } from './nlp-parser';

export const SearchResultSchema = z.object({
  id: z.string(),
  name: z.string(),
  setName: z.string(),
  setSlug: z.string(),
  number: z.string(),
  rarity: z.string().nullable(),
  imageUrl: z.string().nullable(),
  marketPrice: z.number().nullable(),
  psa10Price: z.number().nullable().optional(),
  slug: z.string(),
  path: z.string().refine(isValidCardPath, 'Card path must be <game>/<set>/<card>'),
  game: z.string(),
  curationStatus: z.string().nullable(),
  score: z.number(),
});

export const SearchResponseSchema = z.object({
  results: z.array(SearchResultSchema),
  parsed: z.any(),
  totalCount: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1).max(100),
  hasMore: z.boolean(),
});

export type SearchResult = z.infer<typeof SearchResultSchema>;
export type SearchResponse = Omit<z.infer<typeof SearchResponseSchema>, 'parsed'> & {
  parsed: ParsedQuery;
};

export interface SearchOptions {
  page?: number;
  pageSize?: number;
  sort?: string;
  filters?: {
    game?: string;
    set?: string;
    rarity?: string;
    minPrice?: number;
    maxPrice?: number;
    gradingCompany?: string;
    grade?: number;
    lang?: 'en' | 'ja' | 'all';
  };
}

/**
 * Pure pagination helper — formally verified by fast-check for completeness & no empty-page hasMore gaps.
 */
export function computePaginationWindow(totalCount: number, rawPage: number, rawPageSize: number): {
  page: number;
  pageSize: number;
  offset: number;
  hasMore: boolean;
} {
  const safeTotal = Math.max(0, Math.floor(Number.isFinite(totalCount) ? totalCount : 0));
  const page = Math.max(1, Math.floor(Number.isFinite(rawPage) ? rawPage : 1));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number.isFinite(rawPageSize) ? rawPageSize : 20)));
  const offset = (page - 1) * pageSize;
  const hasMore = offset + pageSize < safeTotal;
  return { page, pageSize, offset, hasMore };
}

export function paginateSlice<T>(items: readonly T[], rawPage: number, rawPageSize: number): {
  slice: T[];
  totalCount: number;
  page: number;
  pageSize: number;
  hasMore: boolean;
} {
  const { page, pageSize, offset, hasMore } = computePaginationWindow(items.length, rawPage, rawPageSize);
  const slice = items.slice(offset, offset + pageSize);
  return {
    slice,
    totalCount: items.length,
    page,
    pageSize,
    hasMore: slice.length > 0 && hasMore,
  };
}

interface CardSearchRow {
  id: string;
  name: string;
  slug: string;
  number: string;
  rarity: string | null;
  image_url: string | null;
  local_image_url: string | null;
  headline_cents: number | null;
  graded_prices: Record<string, { average?: number; sources?: Record<string, number> }> | null;
  curation_status: string | null;
  set_name: string;
  set_slug: string;
  game_slug: string;
  total_count: number;
}

interface SetSuggestionRow {
  name: string;
  slug: string;
  card_count: number | null;
  game_slug: string;
}

export async function searchCards(
  query: string,
  options: SearchOptions = {},
): Promise<SearchResponse> {
  const page = Math.max(1, Math.floor(options.page ?? 1));
  const pageSize = Math.max(1, Math.min(100, Math.floor(options.pageSize ?? 20)));
  const offset = (page - 1) * pageSize;
  const parsed = parseSearchQuery(query);

  const isDefaultView =
    !query.trim() &&
    !options.filters?.game &&
    !options.filters?.set &&
    !options.filters?.rarity &&
    (!options.filters?.lang || options.filters.lang === 'all') &&
    (!options.sort || options.sort === 'relevance');

  if (isDefaultView && page === 1) {
    const cachedTrending = await cacheGet<unknown>(CACHE_KEYS.searchTrending());
    const validTrending = SearchResponseSchema.safeParse(cachedTrending);
    if (validTrending.success) {
      return { ...validTrending.data, parsed };
    }
  }

  const cacheKey = CACHE_KEYS.search(JSON.stringify({ query: query.trim(), page, pageSize, sort: options.sort, filters: options.filters }));
  const cachedRaw = await cacheGet<unknown>(cacheKey);
  const validCached = SearchResponseSchema.safeParse(cachedRaw);
  if (validCached.success) {
    return { ...validCached.data, parsed };
  }

  const clauses = ['TRUE'];
  const params: unknown[] = [];
  const addParam = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (parsed.isVerifiedOnly) {
    clauses.push(`c.curation_status = ${addParam('curated')}`);
  }

  if (parsed.cardName && (parsed.cardNumber || parsed.rawNumber)) {
    const nameVal = addParam(`%${parsed.cardName}%`);
    const numVal = parsed.cardNumber || parsed.rawNumber;
    const numExact = addParam(numVal);
    const numPrefix = addParam(`${numVal}%`);
    const numHyphen = addParam(`%-${numVal}%`);
    clauses.push(`(c.name ILIKE ${nameVal}) AND (c.number = ${numExact} OR c.number ILIKE ${numPrefix} OR c.number ILIKE ${numHyphen})`);
  } else if (parsed.cardNumber || parsed.rawNumber) {
    const numVal = parsed.cardNumber || parsed.rawNumber;
    const numExact = addParam(numVal);
    const numPrefix = addParam(`${numVal}%`);
    const numHyphen = addParam(`%-${numVal}%`);
    clauses.push(`(c.number = ${numExact} OR c.number ILIKE ${numPrefix} OR c.number ILIKE ${numHyphen} OR c.slug ILIKE ${numHyphen})`);
  } else if (parsed.cardName && parsed.cardName.length >= 2) {
    const value = addParam(`%${parsed.cardName}%`);
    clauses.push(`(c.name ILIKE ${value} OR c.number ILIKE ${value})`);
  }

  if (parsed.setCode) {
    const setCodeVal = addParam(`${parsed.setCode}%`);
    clauses.push(`(s.slug ILIKE ${setCodeVal} OR c.number ILIKE ${setCodeVal})`);
  }

  if (parsed.setName) {
    clauses.push(`s.name ILIKE ${addParam(`%${parsed.setName}%`)}`);
  } else if (options.filters?.set) {
    clauses.push(`s.slug = ${addParam(options.filters.set)}`);
  }

  if (options.filters?.game) {
    clauses.push(`g.slug = ${addParam(options.filters.game)}`);
  }

  if (parsed.rarity || options.filters?.rarity) {
    clauses.push(`c.rarity ILIKE ${addParam(`%${parsed.rarity || options.filters?.rarity}%`)}`);
  }

  if (options.filters?.lang === 'en') {
    clauses.push(`c.slug NOT LIKE ${addParam('%-ja')}`);
  } else if (options.filters?.lang === 'ja') {
    clauses.push(`c.slug LIKE ${addParam('%-ja')}`);
  }

  if (options.sort === 'recent') {
    clauses.push('cpc.headline_cents IS NOT NULL');
  }

  const sortClause =
    options.sort === 'price-desc'
      ? '(c.image_url IS NOT NULL OR c.local_image_url IS NOT NULL) DESC, cpc.headline_cents DESC NULLS LAST, c.id'
      : options.sort === 'price-asc'
        ? '(c.image_url IS NOT NULL OR c.local_image_url IS NOT NULL) DESC, cpc.headline_cents ASC NULLS LAST, c.id'
        : options.sort === 'name-asc'
          ? '(c.image_url IS NOT NULL OR c.local_image_url IS NOT NULL) DESC, c.name ASC, c.id'
          : options.sort === 'recent'
            ? '(c.image_url IS NOT NULL OR c.local_image_url IS NOT NULL) DESC, GREATEST(c.last_price_fetch, cpc.computed_at) DESC NULLS LAST, c.id'
            : '(c.image_url IS NOT NULL OR c.local_image_url IS NOT NULL) DESC, cpc.headline_cents DESC NULLS LAST, c.last_price_fetch DESC NULLS LAST, c.name, c.id';

  const limitParam = addParam(pageSize);
  const offsetParam = addParam(offset);

  // Single unified SQL query with window count — eliminates 3-4 round-trip queries & custom-sort gaps!
  const rows = await dbQuery<CardSearchRow>(
    `
      SELECT
        c.id, c.name, c.slug, c.number, c.rarity, c.image_url, c.local_image_url,
        c.curation_status,
        cpc.headline_cents,
        cpc.graded_prices,
        s.name AS set_name,
        s.slug AS set_slug,
        g.slug AS game_slug,
        COUNT(*) OVER()::int AS total_count
      FROM cards c
      JOIN sets s ON s.id = c.set_id
      JOIN games g ON g.id = s.game_id
      LEFT JOIN card_price_current cpc ON cpc.card_id = c.id
      WHERE ${clauses.join(' AND ')}
      ORDER BY ${sortClause}
      LIMIT ${limitParam}
      OFFSET ${offsetParam}
    `,
    params,
  );

  const totalCount = rows[0]?.total_count ?? 0;

  const results: SearchResult[] = rows.map((card) => {
    const psa10 = lookupGraded(card.graded_prices, 'psa10')?.average ?? null;
    const path = buildCardPath(card.game_slug, card.set_slug, card.slug);
    const score = scoreCardMatch(
      {
        name: card.name,
        number: card.number,
        setName: card.set_name,
        rarity: card.rarity || undefined,
      },
      parsed,
    );

    return {
      id: card.id,
      name: card.name,
      setName: card.set_name,
      setSlug: card.set_slug,
      number: card.number,
      rarity: card.rarity,
      imageUrl: card.local_image_url || card.image_url,
      marketPrice: card.headline_cents != null && card.headline_cents > 0 ? card.headline_cents / 100 : null,
      psa10Price: psa10 && psa10 > 0 ? psa10 : null,
      slug: card.slug,
      path,
      game: card.game_slug,
      curationStatus: card.curation_status || null,
      score,
    };
  });

  if (!options.sort || options.sort === 'relevance') {
    results.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return a.name.localeCompare(b.name);
    });
  }

  const response: SearchResponse = {
    results,
    parsed,
    totalCount,
    page,
    pageSize,
    hasMore: results.length > 0 && offset + pageSize < totalCount,
  };

  await cacheSet(cacheKey, response, CACHE_TTL.search);
  return response;
}

export async function getSearchSuggestions(
  query: string,
  rawLimit: number = 8,
): Promise<{
  cards: SearchResult[];
  sets: Array<{ name: string; slug: string; gameSlug: string; cardCount: number }>;
  suggestions: string[];
}> {
  const trimmed = query.trim();
  if (trimmed.length < 2) {
    return { cards: [], sets: [], suggestions: [] };
  }

  const limit = Math.max(1, Math.min(20, Math.floor(rawLimit)));
  const parsed = parseSearchQuery(trimmed);

  let cardWhere = '';
  let cardParams: unknown[] = [];
  if (parsed.cardName && (parsed.cardNumber || parsed.rawNumber)) {
    const numVal = parsed.cardNumber || parsed.rawNumber;
    cardParams = [`%${parsed.cardName}%`, numVal, `${numVal}%`, `%-${numVal}%`];
    cardWhere = `c.name ILIKE $1 AND (c.number = $2 OR c.number ILIKE $3 OR c.number ILIKE $4)`;
  } else if (parsed.cardNumber || parsed.rawNumber) {
    const numVal = parsed.cardNumber || parsed.rawNumber;
    cardParams = [numVal, `${numVal}%`, `%-${numVal}%`];
    cardWhere = `c.number = $1 OR c.number ILIKE $2 OR c.number ILIKE $3 OR c.slug ILIKE $3`;
  } else {
    cardParams = [`%${trimmed}%`];
    cardWhere = `c.name ILIKE $1 OR c.number ILIKE $1`;
  }

  const setParams = [`%${parsed.setName || trimmed}%`];

  const [cards, sets] = await Promise.all([
    dbQuery<Omit<CardSearchRow, 'total_count'>>(
      `
        SELECT
          c.id, c.name, c.slug, c.number, c.rarity, c.image_url, c.local_image_url,
          c.curation_status, cpc.headline_cents, cpc.graded_prices,
          s.name AS set_name, s.slug AS set_slug, g.slug AS game_slug
        FROM cards c
        JOIN sets s ON s.id = c.set_id
        JOIN games g ON g.id = s.game_id
        LEFT JOIN card_price_current cpc ON cpc.card_id = c.id
        WHERE ${cardWhere}
        ORDER BY (c.image_url IS NOT NULL OR c.local_image_url IS NOT NULL) DESC,
                 cpc.headline_cents DESC NULLS LAST,
                 c.id
        LIMIT $${cardParams.length + 1}
      `,
      [...cardParams, limit * 2],
    ),
    dbQuery<SetSuggestionRow>(
      `
        SELECT s.name, s.slug, s.card_count, g.slug AS game_slug
        FROM sets s
        JOIN games g ON g.id = s.game_id
        WHERE s.name ILIKE $1
        ORDER BY s.release_date DESC NULLS LAST, s.name ASC
        LIMIT 4
      `,
      setParams,
    ),
  ]);

  const scoredCards: SearchResult[] = cards.map((card) => {
    const psa10 = lookupGraded(card.graded_prices, 'psa10')?.average ?? null;
    return {
      id: card.id,
      name: card.name,
      setName: card.set_name,
      setSlug: card.set_slug,
      number: card.number,
      rarity: card.rarity,
      imageUrl: card.local_image_url || card.image_url,
      marketPrice: card.headline_cents != null && card.headline_cents > 0 ? card.headline_cents / 100 : null,
      psa10Price: psa10 && psa10 > 0 ? psa10 : null,
      slug: card.slug,
      path: buildCardPath(card.game_slug, card.set_slug, card.slug),
      game: card.game_slug,
      curationStatus: card.curation_status || null,
      score: scoreCardMatch(
        {
          name: card.name,
          number: card.number,
          setName: card.set_name,
          rarity: card.rarity || undefined,
        },
        parsed,
      ),
    };
  });

  scoredCards.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.marketPrice || 0) - (a.marketPrice || 0);
  });

  return {
    cards: scoredCards.slice(0, limit),
    sets: sets.map((s) => ({
      name: s.name,
      slug: s.slug,
      gameSlug: s.game_slug,
      cardCount: s.card_count || 0,
    })),
    suggestions: parsed.suggestions,
  };
}
