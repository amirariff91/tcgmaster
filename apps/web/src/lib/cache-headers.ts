/**
 * Explicit HTTP + Cloudflare Edge Cache headers (no Next.js `vary: rsc` bypass!).
 */
export function setCatalogCacheHeaders(
  headers: Headers,
  opts: { sMaxAge: number; swr?: number; browserMaxAge?: number } = { sMaxAge: 3600 },
): void {
  const sMaxAge = Math.max(10, Math.floor(opts.sMaxAge));
  const swr = Math.max(sMaxAge, Math.floor(opts.swr ?? sMaxAge * 4));
  const maxAge = Math.max(0, Math.floor(opts.browserMaxAge ?? Math.min(60, sMaxAge)));

  headers.set('Cache-Control', `public, max-age=${maxAge}, s-maxage=${sMaxAge}, stale-while-revalidate=${swr}`);
  headers.set('CDN-Cache-Control', `public, max-age=${sMaxAge}, stale-while-revalidate=${swr}`);
  headers.set('Vary', 'Accept-Encoding');
}

export function setPrivateHeaders(headers: Headers): void {
  headers.set('Cache-Control', 'private, no-store, max-age=0');
  headers.set('CDN-Cache-Control', 'no-store');
}
