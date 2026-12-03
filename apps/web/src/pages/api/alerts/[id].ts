import type { APIRoute } from 'astro';
import { deletePriceAlert, isUuid, toggleAlertActive } from '@tcgmaster/shared';

export const PATCH: APIRoute = async ({ params, locals }) => {
  if (!locals.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const id = params.id || '';
  if (!isUuid(id)) return Response.json({ error: 'Alert not found' }, { status: 404 });

  try {
    const res = await toggleAlertActive(id, locals.user.id);
    if (!res.found) return Response.json({ error: 'Alert not found' }, { status: 404 });
    return Response.json({ success: true, is_active: res.is_active });
  } catch (error) {
    console.error('[api/alerts/[id]] PATCH error:', error);
    return Response.json({ error: 'Failed to toggle alert' }, { status: 500 });
  }
};

export const DELETE: APIRoute = async ({ params, locals }) => {
  if (!locals.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  const id = params.id || '';
  if (!isUuid(id)) return Response.json({ error: 'Alert not found' }, { status: 404 });

  try {
    const deleted = await deletePriceAlert(id, locals.user.id);
    if (!deleted) return Response.json({ error: 'Alert not found' }, { status: 404 });
    return Response.json({ success: true });
  } catch (error) {
    console.error('[api/alerts/[id]] DELETE error:', error);
    return Response.json({ error: 'Failed to delete alert' }, { status: 500 });
  }
};
