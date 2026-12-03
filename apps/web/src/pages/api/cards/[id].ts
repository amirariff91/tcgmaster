import type { APIRoute } from 'astro';
import { dbQuery, isUuid } from '@tcgmaster/shared';
import { setCatalogCacheHeaders } from '../../../lib/cache-headers';

export const GET: APIRoute = async ({ params }) => {
  const id = (params.id || '').trim();
  if (!id) {
    return Response.json({ error: 'Missing card id' }, { status: 400 });
  }

  // Strict RFC-4122 UUID check (prevents Postgres 22P02 500s on 36-char non-UUID slugs)
  const lookupColumn = isUuid(id) ? 'c.id' : 'c.tcg_player_id';

  try {
    const rows = await dbQuery<{
      id: string;
      name: string;
      slug: string;
      number: string;
      rarity: string | null;
      artist: string | null;
      description: string | null;
      image_url: string | null;
      local_image_url: string | null;
      tcg_player_id: string | null;
      lore: string | null;
      print_run_info: Record<string, unknown> | null;
      sets: {
        id: string;
        name: string;
        slug: string;
        release_date: string | null;
        card_count: number | null;
        games: { id: string; name: string; slug: string; display_name: string };
      };
      card_variants: Array<{ id: string; variant_type: string; name: string; slug: string }>;
      card_price_current: {
        source_prices: Record<string, unknown>;
        graded_prices: Record<string, unknown>;
        headline_cents: number | null;
        headline_source: string | null;
        headline_kind: string | null;
        headline_currency: string | null;
        headline_grade: string | null;
        computed_at: string;
      } | null;
    }>(
      `
        SELECT
          c.id, c.name, c.slug, c.number, c.rarity, c.artist, c.description,
          c.image_url, c.local_image_url, c.tcg_player_id, c.lore, c.print_run_info,
          json_build_object(
            'id', s.id, 'name', s.name, 'slug', s.slug,
            'release_date', s.release_date::text, 'card_count', s.card_count,
            'games', json_build_object('id', g.id, 'name', g.name, 'slug', g.slug, 'display_name', g.display_name)
          ) AS sets,
          COALESCE((
            SELECT json_agg(json_build_object('id', cv.id, 'variant_type', cv.variant_type, 'name', cv.name, 'slug', cv.slug) ORDER BY cv.id)
            FROM card_variants cv WHERE cv.card_id = c.id
          ), '[]'::json) AS card_variants,
          (
            SELECT json_build_object(
              'source_prices', cp.source_prices, 'graded_prices', cp.graded_prices,
              'headline_cents', cp.headline_cents, 'headline_source', cp.headline_source,
              'headline_kind', cp.headline_kind, 'headline_currency', cp.headline_currency,
              'headline_grade', cp.headline_grade, 'computed_at', cp.computed_at
            )
            FROM card_price_current cp WHERE cp.card_id = c.id
          ) AS card_price_current
        FROM cards c
        JOIN sets s ON s.id = c.set_id
        JOIN games g ON g.id = s.game_id
        WHERE ${lookupColumn} = $1
        LIMIT 1
      `,
      [id],
    );

    const card = rows[0];
    if (!card) {
      return Response.json({ error: 'Card not found' }, { status: 404 });
    }

    const rawPrices: Record<string, number> = {};
    for (const [source, meta] of Object.entries(card.card_price_current?.source_prices || {})) {
      if (meta && typeof meta === 'object' && !Array.isArray(meta)) {
        const usd = (meta as { usd?: unknown }).usd;
        if (typeof usd === 'number' && Number.isFinite(usd) && usd > 0) {
          rawPrices[source] = usd;
        }
      }
    }

    const headers = new Headers({ 'Content-Type': 'application/json' });
    setCatalogCacheHeaders(headers, { sMaxAge: 3600, swr: 86400 });
    return new Response(
      JSON.stringify({
        data: {
          id: card.id,
          name: card.name,
          slug: card.slug,
          number: card.number,
          rarity: card.rarity,
          artist: card.artist,
          description: card.description,
          imageUrl: card.local_image_url || card.image_url,
          lore: card.lore,
          printRunInfo: card.print_run_info,
          tcgPlayerId: card.tcg_player_id,
          set: {
            id: card.sets.id,
            name: card.sets.name,
            slug: card.sets.slug,
            releaseDate: card.sets.release_date,
            cardCount: card.sets.card_count,
          },
          game: {
            id: card.sets.games.id,
            name: card.sets.games.name,
            slug: card.sets.games.slug,
            displayName: card.sets.games.display_name,
          },
          variants: card.card_variants,
          prices: {
            raw: rawPrices,
            graded: card.card_price_current?.graded_prices || {},
            sourcePrices: card.card_price_current?.source_prices || {},
            headlineCents: card.card_price_current?.headline_cents ?? null,
            headlineSource: card.card_price_current?.headline_source ?? null,
            lastUpdated: card.card_price_current?.computed_at ?? null,
          },
        },
      }),
      { status: 200, headers },
    );
  } catch (error) {
    console.error('[api/cards/[id]] error:', error);
    return Response.json({ error: 'Failed to fetch card' }, { status: 500 });
  }
};
