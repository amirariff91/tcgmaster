import type { APIRoute } from 'astro';
import { safeRedirect } from '@tcgmaster/shared';

export const GET: APIRoute = async ({ url, redirect }) => {
  const target = safeRedirect(url.searchParams.get('redirectTo') || url.searchParams.get('next'), '/collection');
  return redirect(target, 302);
};
