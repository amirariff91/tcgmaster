/**
 * WHATWG URL-safe redirect sanitizer.
 * Invariant: ∀ raw: new URL(safeRedirect(raw), CANONICAL_ORIGIN).origin === CANONICAL_ORIGIN
 * Blocks protocol-relative (`//evil.com`), backslash bypass (`/\evil.com`),
 * control characters (`/%09/evil.com`), and non-http schemes (`javascript:`).
 */

export const CANONICAL_ORIGIN = 'https://tcgmaster.com';

export function safeRedirect(raw: string | null | undefined, fallback: string = '/collection'): string {
  if (!raw || typeof raw !== 'string') return fallback;

  // Reject any ASCII control chars, whitespace prefix/suffix, or backslashes (WHATWG treats '\' as '/')
  if (/[\x00-\x1f\x7f\\]/.test(raw)) return fallback;

  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return fallback;

  try {
    const resolved = new URL(trimmed, CANONICAL_ORIGIN);
    if (resolved.origin !== CANONICAL_ORIGIN) return fallback;
    if (resolved.protocol !== 'https:') return fallback;
    return `${resolved.pathname}${resolved.search}${resolved.hash}`;
  } catch {
    return fallback;
  }
}
