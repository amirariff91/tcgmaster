import type { APIRoute } from 'astro';
import {
  CACHE_KEYS,
  cacheDel,
  purgeCloudflareUrls,
  revalidateCardSchema,
  verifyCronSecret,
} from '@tcgmaster/shared';

export const POST: APIRoute = async ({ request }) => {
  if (!verifyCronSecret(request.headers.get('authorization'))) {
    return Response.json({ error: 'Unauthorized' }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = revalidateCardSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: 'Invalid payload', details: parsed.error.issues }, { status: 400 });
  }

  const { gameSlug, setSlug, cardSlug } = parsed.data;
  await cacheDel(CACHE_KEYS.card(`${gameSlug}/${setSlug}/${cardSlug}`));

  const site = 'https://tcgmaster.com';
  const purge = await purgeCloudflareUrls([
    `${site}/${gameSlug}/${setSlug}/${cardSlug}`,
    `${site}/${gameSlug}/${setSlug}`,
  ]);

  return Response.json({
    revalidated: true,
    path: `/${gameSlug}/${setSlug}/${cardSlug}`,
    cloudflare: purge,
  });
};
