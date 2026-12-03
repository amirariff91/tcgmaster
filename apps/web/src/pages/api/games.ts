import type { APIRoute } from 'astro';
import { CACHE_KEYS, CACHE_TTL, cachedFetch, dbQuery } from '@tcgmaster/shared';
import { setCatalogCacheHeaders } from '../../lib/cache-headers';

export const GET: APIRoute = async () => {
  try {
    const games = await cachedFetch(CACHE_KEYS.games(), CACHE_TTL.games, async () => {
      return dbQuery<{
        id: string;
        name: string;
        slug: string;
        display_name: string;
        icon: string | null;
      }>(`
        SELECT id, name, slug, display_name, icon
        FROM games
        WHERE is_active = true
        ORDER BY name ASC
      `);
    });

    const headers = new Headers({ 'Content-Type': 'application/json' });
    setCatalogCacheHeaders(headers, { sMaxAge: 3600, swr: 86400 });
    return new Response(JSON.stringify({ data: games }), { status: 200, headers });
  } catch (error) {
    console.error('[api/games] error:', error);
    return Response.json({ error: 'Failed to load games' }, { status: 500 });
  }
};
