import type { APIRoute } from 'astro';
import { CACHE_KEYS, CACHE_TTL, cachedFetch, dbQuery, sortSetsForGame } from '@tcgmaster/shared';
import { setCatalogCacheHeaders } from '../../lib/cache-headers';

export const GET: APIRoute = async ({ url }) => {
  const game = (url.searchParams.get('game') || '').trim().toLowerCase();
  const lang = (url.searchParams.get('lang') || 'all').trim().toLowerCase();

  if (!game) {
    return Response.json({ error: 'game parameter is required' }, { status: 400 });
  }
  if (!['all', 'en', 'ja'].includes(lang)) {
    return Response.json({ error: 'Invalid lang parameter' }, { status: 400 });
  }

  try {
    const sets = await cachedFetch(CACHE_KEYS.sets(game, lang), CACHE_TTL.sets, async () => {
      const langCondition =
        lang === 'ja'
          ? `AND EXISTS (SELECT 1 FROM cards c WHERE c.set_id = s.id AND c.slug LIKE '%-ja')`
          : lang === 'en'
            ? `AND EXISTS (SELECT 1 FROM cards c WHERE c.set_id = s.id AND c.slug NOT LIKE '%-ja')`
            : '';

      const rows = await dbQuery<{
        id: string;
        name: string;
        slug: string;
        release_date: string | null;
        card_count: number | null;
        image_url: string | null;
        priority: number | null;
      }>(
        `
          SELECT s.id, s.name, s.slug, s.release_date::text AS release_date,
                 s.card_count, s.image_url, s.priority
          FROM sets s
          JOIN games g ON g.id = s.game_id
          WHERE g.slug = $1
            ${langCondition}
        `,
        [game],
      );

      return sortSetsForGame(rows, game);
    });

    const headers = new Headers({ 'Content-Type': 'application/json' });
    setCatalogCacheHeaders(headers, { sMaxAge: 1800, swr: 86400 });
    return new Response(JSON.stringify({ data: sets }), { status: 200, headers });
  } catch (error) {
    console.error('[api/sets] error:', error);
    return Response.json({ error: 'Failed to load sets' }, { status: 500 });
  }
};
