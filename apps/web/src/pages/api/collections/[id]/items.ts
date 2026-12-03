import type { APIRoute } from 'astro';
import { z } from 'zod';
import {
  addCollectionItemSchema,
  dbQuery,
  gradeKeyCandidates,
  isUuid,
  lookupGraded,
  normalizeGrade,
  uuidSchema,
} from '@tcgmaster/shared';

async function recomputeTotals(collectionId: string, userId: string): Promise<void> {
  await dbQuery(
    `
      UPDATE collections col
      SET total_cost_basis = sub.total_cost,
          total_value = sub.total_val,
          items_count = sub.cnt,
          updated_at = NOW()
      FROM (
        SELECT
          COALESCE(SUM(ci.cost_basis), 0) AS total_cost,
          COALESCE(SUM(COALESCE(ci.current_value, ci.cost_basis, 0)), 0) AS total_val,
          COUNT(*)::int AS cnt
        FROM collection_items ci
        WHERE ci.collection_id = $1
      ) sub
      WHERE col.id = $1 AND col.user_id = $2
    `,
    [collectionId, userId],
  );
}

export const POST: APIRoute = async ({ params, request, locals }) => {
  if (!locals.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const collectionId = params.id || '';
  if (!isUuid(collectionId)) return Response.json({ error: 'Collection not found' }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = addCollectionItemSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: 'Invalid item payload', details: parsed.error.issues }, { status: 400 });
  }

  const data = parsed.data;
  const g = normalizeGrade(data.grade);

  const ownRows = await dbQuery<{ id: string }>(
    `SELECT id FROM collections WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [collectionId, locals.user.id],
  );
  if (!ownRows[0]) return Response.json({ error: 'Collection not found or access denied' }, { status: 404 });

  let finalCostBasis: number | null = data.cost_basis ?? null;
  let costBasisSource = 'user_entered';

  if (finalCostBasis === null && data.acquisition_date) {
    const hist = await dbQuery<{ price: number }>(
      `
        SELECT price::float8 AS price
        FROM price_history
        WHERE card_id = $1 AND grade = ANY($2::text[]) AND recorded_at <= $3
        ORDER BY recorded_at DESC
        LIMIT 1
      `,
      [data.card_id, gradeKeyCandidates(g), data.acquisition_date],
    );
    if (hist[0]) {
      finalCostBasis = hist[0].price;
      costBasisSource = 'historical_auto';
    }
  }

  if (finalCostBasis === null) {
    const cur = await dbQuery<{
      headline_cents: number | null;
      graded_prices: Record<string, { average?: number | null }> | null;
    }>(`SELECT headline_cents, graded_prices FROM card_price_current WHERE card_id = $1 LIMIT 1`, [data.card_id]);
    if (cur[0]) {
      finalCostBasis =
        g === 'raw'
          ? cur[0].headline_cents !== null && cur[0].headline_cents > 0
            ? cur[0].headline_cents / 100
            : null
          : lookupGraded(cur[0].graded_prices, g)?.average ?? null;
      if (finalCostBasis !== null) costBasisSource = 'current_price_auto';
    }
  }

  try {
    const rows = await dbQuery(
      `
        INSERT INTO collection_items (
          collection_id, card_id, variant_id, grade, grading_company_id,
          cert_number, cost_basis, cost_basis_source, acquisition_date,
          acquisition_type, notes, current_value
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $7)
        RETURNING id, card_id, variant_id, grade, grading_company_id, cert_number,
                  cost_basis::float8 AS cost_basis, cost_basis_source, acquisition_date,
                  acquisition_type, notes, current_value::float8 AS current_value, created_at
      `,
      [
        collectionId,
        data.card_id,
        data.variant_id ?? null,
        g,
        data.grading_company_id ?? null,
        data.cert_number ?? null,
        finalCostBasis,
        costBasisSource,
        data.acquisition_date ?? null,
        data.acquisition_type,
        data.notes ?? null,
      ],
    );

    await recomputeTotals(collectionId, locals.user.id);
    return Response.json({ data: rows[0] }, { status: 201 });
  } catch (error) {
    console.error('[api/collections/[id]/items] POST error:', error);
    return Response.json({ error: 'Failed to add item to collection' }, { status: 500 });
  }
};

const deleteItemSchema = z.object({ item_id: uuidSchema });

export const DELETE: APIRoute = async ({ params, request, locals }) => {
  if (!locals.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const collectionId = params.id || '';
  if (!isUuid(collectionId)) return Response.json({ error: 'Collection not found' }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = deleteItemSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: 'Valid item_id is required' }, { status: 400 });
  }

  try {
    const deleted = await dbQuery<{ id: string }>(
      `
        DELETE FROM collection_items ci
        USING collections c
        WHERE ci.id = $1
          AND ci.collection_id = $2
          AND c.id = ci.collection_id
          AND c.user_id = $3
        RETURNING ci.id
      `,
      [parsed.data.item_id, collectionId, locals.user.id],
    );
    if (!deleted[0]) return Response.json({ error: 'Item not found' }, { status: 404 });

    await recomputeTotals(collectionId, locals.user.id);
    return Response.json({ success: true });
  } catch (error) {
    console.error('[api/collections/[id]/items] DELETE error:', error);
    return Response.json({ error: 'Failed to remove item' }, { status: 500 });
  }
};
