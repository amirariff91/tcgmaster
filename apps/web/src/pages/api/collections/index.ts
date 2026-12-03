import type { APIRoute } from 'astro';
import { createCollectionSchema, dbQuery } from '@tcgmaster/shared';

export const GET: APIRoute = async ({ locals }) => {
  if (!locals.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const collections = await dbQuery(
      `
        SELECT id, name, type, description, is_public, anonymous_share, share_token,
               total_value::float8 AS total_value,
               total_cost_basis::float8 AS total_cost_basis,
               items_count, created_at, updated_at
        FROM collections
        WHERE user_id = $1
        ORDER BY created_at DESC
      `,
      [locals.user.id],
    );
    return Response.json({ data: collections });
  } catch (error) {
    console.error('[api/collections] GET error:', error);
    return Response.json({ error: 'Failed to fetch collections' }, { status: 500 });
  }
};

export const POST: APIRoute = async ({ request, locals }) => {
  if (!locals.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = createCollectionSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: 'Invalid collection payload', details: parsed.error.issues }, { status: 400 });
  }

  const { name, type, description, is_public, anonymous_share } = parsed.data;
  try {
    const rows = await dbQuery(
      `
        INSERT INTO collections (user_id, name, type, description, is_public, anonymous_share)
        VALUES ($1, $2, $3, $4, $5, $6)
        RETURNING id, user_id, name, type, description, is_public, anonymous_share, share_token,
                  total_value::float8 AS total_value,
                  total_cost_basis::float8 AS total_cost_basis,
                  items_count, created_at, updated_at
      `,
      [locals.user.id, name, type, description || null, is_public, anonymous_share],
    );
    return Response.json({ data: rows[0] }, { status: 201 });
  } catch (error) {
    console.error('[api/collections] POST error:', error);
    return Response.json({ error: 'Failed to create collection' }, { status: 500 });
  }
};
