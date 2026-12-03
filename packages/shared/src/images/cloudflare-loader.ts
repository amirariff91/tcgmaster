/**
 * Framework-agnostic Cloudflare Image Transformations & R2 CDN URL resolver
 * (replaces Next-coupled next/image loader).
 */

function parseOrigin(raw: string | undefined): URL | null {
  if (!raw) return null;
  try {
    const u = new URL(raw.trim());
    return u.protocol === 'https:' || u.protocol === 'http:' ? u : null;
  } catch {
    return null;
  }
}

function getCdnEnv(): string | undefined {
  // Support both Vite/Astro PUBLIC_IMAGE_CDN and legacy NEXT_PUBLIC_IMAGE_CDN
  const metaEnv =
    typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string | undefined> }).env
      ? (import.meta as { env?: Record<string, string | undefined> }).env
      : undefined;
  return (
    metaEnv?.PUBLIC_IMAGE_CDN ||
    metaEnv?.NEXT_PUBLIC_IMAGE_CDN ||
    (typeof process !== 'undefined' ? process.env.PUBLIC_IMAGE_CDN || process.env.NEXT_PUBLIC_IMAGE_CDN : undefined)
  );
}

const CDN_URL = parseOrigin(getCdnEnv());
export const isImageCdnEnabled = CDN_URL !== null;

const CDN_ORIGIN = CDN_URL ? CDN_URL.origin : '';
const CDN_HOST = CDN_URL ? CDN_URL.host : '';
const SUPABASE_CARD_IMAGES_ORIGIN = 'https://mquqwlxqrsvfflsgfhmi.supabase.co';
const SUPABASE_CARD_IMAGES_PATH = '/storage/v1/object/public/card-images/';

const BYPASS_EXTENSION_RE = /\.(svg|gif)(?:$|\?)/i;
const ANIMATED_HINT_RE = /(?:^|[?&])(?:anim|animated)=/i;
const WIDTH_BUCKETS = [160, 320, 640, 1280] as const;

function snapWidth(width: number): number {
  return WIDTH_BUCKETS.find((bucket) => width <= bucket) ?? WIDTH_BUCKETS[WIDTH_BUCKETS.length - 1];
}

export function resolveCardImageUrl(src: string | null | undefined): string | null | undefined {
  if (!src) return src;

  let resolved = src;
  if (resolved.includes('tcgplayer-cdn.tcgplayer.com') && resolved.includes('_200w.jpg')) {
    resolved = resolved.replace('_200w.jpg', '_400w.jpg');
  }

  if (!isImageCdnEnabled) return resolved;

  let url: URL;
  try {
    url = new URL(resolved);
  } catch {
    return resolved;
  }

  if (
    url.origin !== SUPABASE_CARD_IMAGES_ORIGIN ||
    !url.pathname.startsWith(SUPABASE_CARD_IMAGES_PATH)
  ) {
    return resolved;
  }

  const objectKey = url.pathname.slice(SUPABASE_CARD_IMAGES_PATH.length);
  if (!objectKey) return src;
  return `${CDN_ORIGIN}/${objectKey}${url.search}${url.hash}`;
}

export function cdnImageUrl(
  src: string | null | undefined,
  width: number = 640,
  quality: number = 75,
): string {
  if (!src) return '';
  const resolvedSrc = resolveCardImageUrl(src) ?? src;
  if (!isImageCdnEnabled) return resolvedSrc;

  let url: URL;
  try {
    url = new URL(resolvedSrc);
  } catch {
    return resolvedSrc;
  }

  if (url.host !== CDN_HOST) return resolvedSrc;
  if (url.pathname.startsWith('/cdn-cgi/image/')) return resolvedSrc;
  if (BYPASS_EXTENSION_RE.test(url.pathname) || ANIMATED_HINT_RE.test(url.search)) {
    return resolvedSrc;
  }

  const opts = `width=${snapWidth(width)},quality=${quality},format=auto,fit=scale-down,onerror=redirect`;
  return `${CDN_ORIGIN}/cdn-cgi/image/${opts}${url.pathname}${url.search}`;
}
