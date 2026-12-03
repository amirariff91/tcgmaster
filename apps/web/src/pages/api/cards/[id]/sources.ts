import type { APIRoute } from 'astro';
import { z } from 'zod';
import { dbQuery, isUuid } from '@tcgmaster/shared';

const optionalHttpUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'Must be http(s) URL')
  .nullable()
  .optional()
  .or(z.literal('').transform(() => null));

const patchSourcesSchema = z.object({
  snkrdunk_url: optionalHttpUrl,
  pricecharting_url: optionalHttpUrl,
  yuyutei_url: optionalHttpUrl,
  cardrush_url: optionalHttpUrl,
});

export const PATCH: APIRoute = async ({ params, request, locals }) => {
  if (!locals.user) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!locals.isAdmin) {
    return Response.json({ error: 'Forbidden: curator access required' }, { status: 403 });
  }

  const id = params.id || '';
  if (!isUuid(id)) {
    return Response.json({ error: 'Invalid card id' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = patchSourcesSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: 'Invalid source URLs', details: parsed.error.issues }, { status: 400 });
  }

  const updates: Record<string, string | null> = {};
  for (const [key, val] of Object.entries(parsed.data)) {
    if (val !== undefined) updates[key] = val;
  }
  if (Object.keys(updates).length === 0) {
    return Response.json({ error: 'No fields provided to update' }, { status: 400 });
  }

  updates.curation_status = 'pending';
  updates.last_price_fetch = null;

  const keys = Object.keys(updates);
  const values = keys.map((k) => updates[k]);
  const setClause = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');

  try {
    const rows = await dbQuery<Record<string, unknown>>(
      `UPDATE cards SET ${setClause} WHERE id = $${values.length + 1} RETURNING *`,
      [...values, id],
    );
    if (!rows[0]) return Response.json({ error: 'Card not found' }, { status: 404 });
    return Response.json({ data: rows[0] });
  } catch (error) {
    console.error('[api/cards/[id]/sources] error:', error);
    return Response.json({ error: 'Failed to update sources' }, { status: 500 });
  }
};
