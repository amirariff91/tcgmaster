import type { APIRoute } from 'astro';
import { clampIntParam, getSearchSuggestions, searchCards } from '@tcgmaster/shared';
import { setCatalogCacheHeaders } from '../../lib/cache-headers';

export const GET: APIRoute = async ({ url }) => {
  const q = (url.searchParams.get('q') || '').slice(0, 200);
  const autocomplete = url.searchParams.get('autocomplete') === 'true';

  try {
    const headers = new Headers({ 'Content-Type': 'application/json' });

    if (autocomplete) {
      const limit = clampIntParam(url.searchParams.get('limit'), 8, 1, 20);
      const data = await getSearchSuggestions(q, limit);
      setCatalogCacheHeaders(headers, { sMaxAge: 300, swr: 1800 });
      return new Response(
        JSON.stringify({
          results: [
            ...data.sets.map((s) => ({
              type: 'set',
              id: s.slug,
              name: s.name,
              slug: `${s.gameSlug}/${s.slug}`,
              game: s.gameSlug,
              subtitle: `${s.cardCount} cards`,
            })),
            ...data.cards.map((c) => ({
              type: 'card',
              id: c.id,
              name: c.name,
              slug: c.path,
              game: c.game,
              image_url: c.imageUrl,
              price: c.marketPrice,
              psa10_price: c.psa10Price ?? null,
              number: c.number,
              rarity: c.rarity,
              subtitle: `${c.setName} - #${c.number}`,
            })),
          ],
          suggestions: data.suggestions,
        }),
        { status: 200, headers },
      );
    }

    const page = clampIntParam(url.searchParams.get('page'), 1, 1, 500);
    const pageSize = clampIntParam(url.searchParams.get('pageSize') || url.searchParams.get('limit'), 24, 1, 100);
    const sort = url.searchParams.get('sort') || 'relevance';
    const game = url.searchParams.get('game') || undefined;
    const set = url.searchParams.get('set') || undefined;
    const rarity = url.searchParams.get('rarity') || undefined;
    const rawLang = url.searchParams.get('lang');
    const lang = rawLang === 'en' || rawLang === 'ja' ? rawLang : 'all';

    const response = await searchCards(q, {
      page,
      pageSize,
      sort,
      filters: {
        game: game && game !== 'all' ? game : undefined,
        set: set && set !== 'all' ? set : undefined,
        rarity: rarity && rarity !== 'all' ? rarity : undefined,
        lang,
      },
    });

    setCatalogCacheHeaders(headers, { sMaxAge: 180, swr: 900 });
    return new Response(
      JSON.stringify({
        results: response.results.map((c) => ({
          type: 'card',
          id: c.id,
          name: c.name,
          slug: c.path,
          cardSlug: c.slug,
          setSlug: c.setSlug,
          setName: c.setName,
          game: c.game,
          image_url: c.imageUrl,
          price: c.marketPrice,
          psa10_price: c.psa10Price ?? null,
          number: c.number,
          rarity: c.rarity,
          curation_status: c.curationStatus,
          subtitle: `${c.setName} - #${c.number}`,
        })),
        parsed: response.parsed,
        pagination: {
          page: response.page,
          pageSize: response.pageSize,
          totalCount: response.totalCount,
          hasMore: response.hasMore,
        },
      }),
      { status: 200, headers },
    );
  } catch (error) {
    console.error('[api/search] error:', error);
    return Response.json({ error: 'Search failed' }, { status: 500 });
  }
};
