import { defineMiddleware } from 'astro:middleware';
import { getSessionFromRequest, hasSessionCookie, isAdminEmail, safeRedirect } from '@tcgmaster/shared';

const RETIRED_REDIRECTS: Record<string, string> = {
  '/market': '/search',
  '/portfolio': '/collection',
  '/achievements': '/collection',
  '/cert': '/search',
};

const AUTH_PROTECTED_PREFIXES = ['/collection', '/alerts', '/settings', '/admin'];
const ADMIN_PREFIXES = ['/admin', '/settings/sources'];

export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname, search } = context.url;

  // 1. Clean 301 redirects for the 5 retired mock/stub pages
  if (Object.prototype.hasOwnProperty.call(RETIRED_REDIRECTS, pathname)) {
    return context.redirect(RETIRED_REDIRECTS[pathname], 301);
  }
  if (pathname.startsWith('/cert/')) {
    return context.redirect('/search', 301);
  }

  // 2. Cookie-gated Better Auth session check: ZERO DB queries on anonymous catalog traffic!
  const session = await getSessionFromRequest(context.request);
  context.locals.user = session?.user
    ? {
        id: session.user.id,
        email: session.user.email,
        name: session.user.name,
        image: session.user.image ?? null,
      }
    : null;
  context.locals.session = session?.session
    ? {
        id: session.session.id,
        userId: session.session.userId,
        expiresAt: session.session.expiresAt,
      }
    : null;
  context.locals.isAdmin = isAdminEmail(context.locals.user?.email);

  // 3. Enforce auth/admin gates on protected pages
  const requiresAuth = AUTH_PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
  if (requiresAuth && !context.locals.user) {
    const target = safeRedirect(`${pathname}${search}`, '/collection');
    return context.redirect(`/login?redirectTo=${encodeURIComponent(target)}`, 302);
  }

  const requiresAdmin = ADMIN_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
  if (requiresAdmin && !context.locals.isAdmin) {
    return new Response('Forbidden', { status: 403 });
  }

  const response = await next();

  // Never let personalised or cookie-setting responses into shared caches.
  // BaseLayout renders the signed-in user (name/avatar) and card pages render `isSignedIn`,
  // so any request carrying a Better Auth session cookie must bypass Cloudflare / browser
  // shared caching even if the page itself called setCatalogCacheHeaders().
  if (hasSessionCookie(context.request.headers.get('cookie')) || response.headers.has('set-cookie')) {
    response.headers.set('Cache-Control', 'private, no-store, max-age=0');
    response.headers.set('CDN-Cache-Control', 'no-store');
  }

  // Security headers on every response
  response.headers.set('X-Content-Type-Options', 'nosniff');
  response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  return response;
});
