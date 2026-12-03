/**
 * Notify the web app to invalidate LRU, Valkey, and Cloudflare Edge Cache for a card.
 * Bounded with a race timeout so a slow web server never stalls a scraper worker.
 */
export async function revalidateCardPage(
  gameSlug: string,
  setSlug: string,
  cardSlug: string,
): Promise<boolean> {
  const revalidateUrl = process.env.REVALIDATE_URL?.trim();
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
