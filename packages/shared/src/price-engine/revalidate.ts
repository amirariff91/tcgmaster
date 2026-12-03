/**
 * Resolve the revalidation endpoint from REVALIDATE_URL.
 * Accepts either the legacy base-URL form (`https://tcgmaster.com`, still set on prod Coolify)
 * or a full endpoint URL (`https://tcgmaster.com/api/revalidate/card`).
 */
export function resolveRevalidateEndpoint(raw: string | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.pathname === '' || url.pathname === '/') {
    url.pathname = '/api/revalidate/card';
  }
  return url.toString();
}

/**
 * Notify the web app to invalidate LRU, Valkey, and Cloudflare Edge Cache for a card.
 * Bounded with a race timeout so a slow web server never stalls a scraper worker.
 */
export async function revalidateCardPage(
  gameSlug: string,
  setSlug: string,
  cardSlug: string,
): Promise<boolean> {
  const revalidateUrl = resolveRevalidateEndpoint(process.env.REVALIDATE_URL);
  const cronSecret = process.env.CRON_SECRET?.trim();
  if (!revalidateUrl || !cronSecret) return false;

  const controller = new AbortController();
  const timeout = new Promise<false>((resolve) => {
    setTimeout(() => {
      controller.abort();
      resolve(false);
    }, 4000);
  });

  const request = fetch(revalidateUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cronSecret}`,
    },
    body: JSON.stringify({ gameSlug, setSlug, cardSlug }),
    signal: controller.signal,
  })
    .then((res) => res.ok)
    .catch(() => false);

  return Promise.race([request, timeout]);
}
