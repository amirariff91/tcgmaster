import type { APIRoute } from 'astro';
import {
  buildCardPath,
  CACHE_KEYS,
  cacheSet,
  dbQuery,
  lookupGraded,
  parseSearchQuery,
  SearchResponseSchema,
  verifyCronSecret,
  type SearchResponse,
} from '@tcgmaster/shared';

export const POST: APIRoute = async ({ request }) => {
  if (!verifyCronSecret(request.headers.get('authorization'))) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const rows = await dbQuery<{
      id: string;
      name: string;
      slug: string;
      number: string;
      rarity: string | null;
      image_url: string | null;
      local_image_url: string | null;
      headline_cents: number | null;
      graded_prices: Record<string, { average?: number }> | null;
      curation_status: string | null;
      set_name: string;
      set_slug: string;
      game_slug: string;
    }>(`
      SELECT
        c.id, c.name, c.slug, c.number, c.rarity, c.image_url, c.local_image_url,
        c.curation_status, cpc.headline_cents, cpc.graded_prices,
        s.name AS set_name, s.slug AS set_slug, g.slug AS game_slug
      FROM cards c
      JOIN sets s ON s.id = c.set_id
      JOIN games g ON g.id = s.game_id
      JOIN card_price_current cpc ON cpc.card_id = c.id
      WHERE cpc.headline_cents IS NOT NULL
        AND cpc.headline_cents > 0
        AND (c.local_image_url IS NOT NULL OR c.image_url IS NOT NULL)
      ORDER BY cpc.headline_cents DESC
      LIMIT 24
    `);

    const payload: SearchResponse = {
      results: rows.map((r) => ({
        id: r.id,
        name: r.name,
        setName: r.set_name,
        setSlug: r.set_slug,
        number: r.number,
        rarity: r.rarity,
        imageUrl: r.local_image_url || r.image_url,
        marketPrice: r.headline_cents ? r.headline_cents / 100 : null,
        psa10Price: lookupGraded(r.graded_prices, 'psa10')?.average ?? null,
        slug: r.slug,
        path: buildCardPath(r.game_slug, r.set_slug, r.slug),
        game: r.game_slug,
        curationStatus: r.curation_status,
        score: 100,
      })),
      parsed: parseSearchQuery(''),
      totalCount: rows.length,
      page: 1,
      pageSize: 24,
      hasMore: false,
    };

    // Formally validate before writing to cache (eliminates Counterexample #16 permanently!)
    SearchResponseSchema.parse(payload);
    await cacheSet(CACHE_KEYS.searchTrending(), payload, 3600);

    return Response.json({ ok: true, count: payload.results.length });
  } catch (error) {
    console.error('[api/cron/trending] error:', error);
    return Response.json({ error: 'Failed to refresh trending cache' }, { status: 500 });
  }
};
