import type { APIRoute } from 'astro';
import { auth } from '@tcgmaster/shared';

export const ALL: APIRoute = async ({ request }) => {
  return auth.handler(request);
};
