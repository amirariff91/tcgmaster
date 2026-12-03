import type { APIRoute } from 'astro';
import { setCatalogCacheHeaders } from '../lib/cache-headers';

export const GET: APIRoute = async () => {
  const body = `User-agent: *
Allow: /
Disallow: /api/
Disallow: /admin/
Disallow: /settings/
Disallow: /login
Disallow: /signup

Sitemap: https://tcgmaster.com/sitemap.xml
`;
  const headers = new Headers({ 'Content-Type': 'text/plain; charset=utf-8' });
  setCatalogCacheHeaders(headers, { sMaxAge: 86400, swr: 86400 });
  return new Response(body, { status: 200, headers });
};
