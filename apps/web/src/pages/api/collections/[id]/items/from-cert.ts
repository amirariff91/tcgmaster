import type { APIRoute } from 'astro';
import { z } from 'zod';
import { dbQuery, isUuid, isValidCertNumber } from '@tcgmaster/shared';

const fromCertSchema = z.object({
  cert_number: z.string().trim().min(6).max(20),
  company: z.enum(['psa', 'bgs']),
});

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

  const parsed = fromCertSchema.safeParse(body);
  if (!parsed.success || !isValidCertNumber(parsed.data.cert_number, parsed.data.company)) {
    return Response.json({ error: 'Invalid certificate number or grading company' }, { status: 400 });
  }

  const ownRows = await dbQuery<{ id: string }>(
    `SELECT id FROM collections WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [collectionId, locals.user.id],
  );
  if (!ownRows[0]) return Response.json({ error: 'Collection not found or access denied' }, { status: 404 });

  return Response.json(
    {
      error: 'Automated live certificate lookup is temporarily unavailable. Add the card manually with your cert number.',
    },
    { status: 503 },
  );
};
