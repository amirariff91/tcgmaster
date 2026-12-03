import type { APIRoute } from 'astro';
import {
  createAlertSchema,
  createPriceAlert,
  getUserAlerts,
} from '@tcgmaster/shared';

export const GET: APIRoute = async ({ locals }) => {
  if (!locals.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const alerts = await getUserAlerts(locals.user.id);
    return Response.json({ data: alerts });
  } catch (error) {
    console.error('[api/alerts] GET error:', error);
    return Response.json({ error: 'Failed to load alerts' }, { status: 500 });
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

  const parsed = createAlertSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: 'Invalid alert payload', details: parsed.error.issues }, { status: 400 });
  }

  try {
    const created = await createPriceAlert({
      userId: locals.user.id,
      ...parsed.data,
    });
    return Response.json({ data: created }, { status: 201 });
  } catch (error) {
    console.error('[api/alerts] POST error:', error);
    return Response.json({ error: 'Failed to create alert' }, { status: 500 });
  }
};
