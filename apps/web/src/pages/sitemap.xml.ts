import type { APIRoute } from 'astro';
import { dbQuery } from '@tcgmaster/shared';
import { setCatalogCacheHeaders } from '../lib/cache-headers';

const SITE = 'https://tcgmaster.com';

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export const GET: APIRoute = async () => {
  const urls: Array<{ loc: string; priority: string; changefreq: string }> = [
    { loc: `${SITE}/`, priority: '1.0', changefreq: 'hourly' },
    { loc: `${SITE}/search`, priority: '0.9', changefreq: 'hourly' },
    { loc: `${SITE}/decks`, priority: '0.8', changefreq: 'daily' },
    { loc: `${SITE}/artists`, priority: '0.8', changefreq: 'weekly' },
    { loc: `${SITE}/about`, priority: '0.4', changefreq: 'monthly' },
    { loc: `${SITE}/blog`, priority: '0.5', changefreq: 'weekly' },
  ];

  try {
    const [games, sets, topCards] = await Promise.all([
      dbQuery<{ slug: string }>(`SELECT slug FROM games WHERE is_active = true`),
      dbQuery<{ game_slug: string; set_slug: string }>(`
        SELECT g.slug AS game_slug, s.slug AS set_slug
        FROM sets s JOIN games g ON g.id = s.game_id
        WHERE g.is_active = true
        ORDER BY s.release_date DESC NULLS LAST
        LIMIT 500
      `),
      dbQuery<{ game_slug: string; set_slug: string; card_slug: string }>(`
        SELECT g.slug AS game_slug, s.slug AS set_slug, c.slug AS card_slug
        FROM cards c
        JOIN sets s ON s.id = c.set_id
        JOIN games g ON g.id = s.game_id
        LEFT JOIN card_price_current cpc ON cpc.card_id = c.id
        WHERE g.is_active = true
        ORDER BY cpc.headline_cents DESC NULLS LAST
        LIMIT 2500
      `),
    ]);

    for (const g of games) {
      urls.push({ loc: `${SITE}/${g.slug}`, priority: '0.9', changefreq: 'daily' });
    }
    for (const s of sets) {
      urls.push({ loc: `${SITE}/${s.game_slug}/${s.set_slug}`, priority: '0.8', changefreq: 'daily' });
    }
    for (const c of topCards) {
      urls.push({ loc: `${SITE}/${c.game_slug}/${c.set_slug}/${c.card_slug}`, priority: '0.7', changefreq: 'daily' });
    }
  } catch (error) {
    console.error('[sitemap.xml] fallback to static URLs:', error);
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map(
    (u) =>
      `  <url><loc>${xmlEscape(u.loc)}</loc><changefreq>${u.changefreq}</changefreq><priority>${u.priority}</priority></url>`,
  )
  .join('\n')}
</urlset>`;

  const headers = new Headers({ 'Content-Type': 'application/xml; charset=utf-8' });
  setCatalogCacheHeaders(headers, { sMaxAge: 3600, swr: 86400 });
  return new Response(xml, { status: 200, headers });
};
