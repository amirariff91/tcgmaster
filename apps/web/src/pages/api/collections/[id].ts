import type { APIRoute } from 'astro';
import { dbQuery, isUuid, patchCollectionSchema } from '@tcgmaster/shared';

const OWNER_QUERY = `
  SELECT col.id, col.user_id, col.name, col.type, col.description, col.is_public,
         col.anonymous_share, col.share_token,
         col.total_value::float8 AS total_value,
         col.total_cost_basis::float8 AS total_cost_basis,
         col.items_count, col.created_at, col.updated_at,
         COALESCE((
           SELECT json_agg(json_build_object(
             'id', ci.id, 'card_id', ci.card_id, 'variant_id', ci.variant_id,
             'grade', ci.grade, 'grading_company_id', ci.grading_company_id,
             'cert_number', ci.cert_number, 'cost_basis', ci.cost_basis::float8,
             'cost_basis_source', ci.cost_basis_source, 'fees', ci.fees::float8,
             'acquisition_date', ci.acquisition_date, 'acquisition_type', ci.acquisition_type,
             'notes', ci.notes, 'current_value', ci.current_value::float8, 'created_at', ci.created_at,
             'cards', CASE WHEN c.id IS NULL THEN NULL ELSE json_build_object(
               'id', c.id, 'name', c.name, 'slug', c.slug, 'number', c.number,
               'rarity', c.rarity, 'image_url', c.image_url, 'local_image_url', c.local_image_url,
               'sets', CASE WHEN s.id IS NULL THEN NULL ELSE json_build_object(
                 'id', s.id, 'name', s.name, 'slug', s.slug,
                 'games', CASE WHEN g.id IS NULL THEN NULL ELSE json_build_object('id', g.id, 'name', g.name, 'slug', g.slug) END
               ) END
             ) END
           ) ORDER BY ci.created_at DESC, ci.id)
           FROM collection_items ci
           LEFT JOIN cards c ON c.id = ci.card_id
           LEFT JOIN sets s ON s.id = c.set_id
           LEFT JOIN games g ON g.id = s.game_id
           WHERE ci.collection_id = col.id
         ), '[]'::json) AS collection_items
  FROM collections col
  WHERE col.id = $1 AND col.user_id = $2
  LIMIT 1
`;

const PUBLIC_QUERY = `
  SELECT col.id, col.name, col.type, col.description, col.is_public,
         col.total_value::float8 AS total_value, col.items_count, col.created_at, col.updated_at,
         COALESCE((
           SELECT json_agg(json_build_object(
             'id', ci.id, 'card_id', ci.card_id, 'grade', ci.grade,
             'current_value', ci.current_value::float8, 'created_at', ci.created_at,
             'cards', CASE WHEN c.id IS NULL THEN NULL ELSE json_build_object(
               'id', c.id, 'name', c.name, 'slug', c.slug, 'number', c.number,
               'rarity', c.rarity, 'image_url', c.image_url, 'local_image_url', c.local_image_url,
               'sets', CASE WHEN s.id IS NULL THEN NULL ELSE json_build_object(
                 'id', s.id, 'name', s.name, 'slug', s.slug,
                 'games', CASE WHEN g.id IS NULL THEN NULL ELSE json_build_object('id', g.id, 'name', g.name, 'slug', g.slug) END
               ) END
             ) END
           ) ORDER BY ci.created_at DESC, ci.id)
           FROM collection_items ci
           LEFT JOIN cards c ON c.id = ci.card_id
           LEFT JOIN sets s ON s.id = c.set_id
           LEFT JOIN games g ON g.id = s.game_id
           WHERE ci.collection_id = col.id
         ), '[]'::json) AS collection_items
  FROM collections col
  WHERE col.id = $1 AND col.is_public = true
  LIMIT 1
`;

export const GET: APIRoute = async ({ params, locals }) => {
  const id = params.id || '';
  if (!isUuid(id)) return Response.json({ error: 'Collection not found' }, { status: 404 });

  try {
    if (locals.user) {
      const own = await dbQuery(OWNER_QUERY, [id, locals.user.id]);
      if (own[0]) return Response.json({ data: own[0] });
    }
    const pub = await dbQuery(PUBLIC_QUERY, [id]);
    if (pub[0]) return Response.json({ data: pub[0] });
    return Response.json({ error: 'Collection not found' }, { status: 404 });
  } catch (error) {
    console.error('[api/collections/[id]] GET error:', error);
    return Response.json({ error: 'Failed to load collection' }, { status: 500 });
  }
};

export const PATCH: APIRoute = async ({ params, request, locals }) => {
  if (!locals.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const id = params.id || '';
  if (!isUuid(id)) return Response.json({ error: 'Collection not found' }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = patchCollectionSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: 'Invalid update payload', details: parsed.error.issues }, { status: 400 });
  }

  const entries = Object.entries(parsed.data).filter(([, v]) => v !== undefined);
  if (entries.length === 0) {
    return Response.json({ error: 'No valid fields to update' }, { status: 400 });
  }

  const setClause = entries.map(([col], i) => `${col} = $${i + 1}`).join(', ');
  const values = entries.map(([, val]) => val);

  try {
    const rows = await dbQuery(
      `
        UPDATE collections
        SET ${setClause}, updated_at = NOW()
        WHERE id = $${values.length + 1} AND user_id = $${values.length + 2}
        RETURNING id, user_id, name, type, description, is_public, anonymous_share, share_token,
                  total_value::float8 AS total_value, total_cost_basis::float8 AS total_cost_basis,
                  items_count, created_at, updated_at
      `,
      [...values, id, locals.user.id],
    );
    if (!rows[0]) return Response.json({ error: 'Collection not found or access denied' }, { status: 404 });
    return Response.json({ data: rows[0] });
  } catch (error) {
    console.error('[api/collections/[id]] PATCH error:', error);
    return Response.json({ error: 'Failed to update collection' }, { status: 500 });
  }
};

export const DELETE: APIRoute = async ({ params, locals }) => {
  if (!locals.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const id = params.id || '';
  if (!isUuid(id)) return Response.json({ error: 'Collection not found' }, { status: 404 });

  try {
    const rows = await dbQuery<{ id: string }>(
      `DELETE FROM collections WHERE id = $1 AND user_id = $2 RETURNING id`,
      [id, locals.user.id],
    );
    if (!rows[0]) return Response.json({ error: 'Collection not found or access denied' }, { status: 404 });
    return Response.json({ success: true });
  } catch (error) {
    console.error('[api/collections/[id]] DELETE error:', error);
    return Response.json({ error: 'Failed to delete collection' }, { status: 500 });
  }
};
