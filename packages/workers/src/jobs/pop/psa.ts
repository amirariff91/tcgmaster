import 'dotenv/config';
import * as cheerio from 'cheerio';
import { getSharedBrowser } from '../../price-engine/browser';
import type { PopulationCard, PopulationDatabase, PsaCookie } from './types';

// PSA UUID in the grading_companies table
const PSA_COMPANY_ID = '74c51627-cc4b-4a82-a1c0-52b3975b47b7';

export async function scrapePsa(
  card: PopulationCard,
  db: PopulationDatabase,
  cookies: PsaCookie[],
): Promise<boolean> {
  const searchQuery = encodeURIComponent(`${card.name} ${card.sets?.name || ''} ${card.number}`);
  console.log(`\n[PSA] Ingesting Population for ${card.slug}...`);

  let page: Awaited<ReturnType<Awaited<ReturnType<typeof getSharedBrowser>>['newPage']>> | undefined;
  try {
    const browser = await getSharedBrowser();
    page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.setUserAgent(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36',
    );

    if (cookies && cookies.length > 0) {
      await page.setCookie(...cookies);
    }

    const searchUrl = `https://www.psacard.com/pop/search?q=${searchQuery}`;
    console.log(`  -> Searching: ${searchUrl}`);

    await page.goto(searchUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await new Promise((r) => setTimeout(r, 5000));

    const title = await page.title();
    if (title.includes('Sign In')) {
      console.log('  ! Session expired! Refresh PSA session cookies to continue.');
      return false;
    }

    const html = await page.content();
    const $ = cheerio.load(html);

    let popUrl: string | null = null;
    $('a').each((_, el) => {
      const href = $(el).attr('href');
      const text = $(el).text().toLowerCase();
      if (href && href.includes('/pop/') && text.includes(card.number.toLowerCase())) {
        popUrl = href.startsWith('http') ? href : `https://www.psacard.com${href}`;
      }
    });

    if (!popUrl) {
      console.log('  x Could not find direct pop report link in search results.');
      return true;
    }

    console.log(`  -> Navigating to exact Pop Report: ${popUrl}`);
    await page.goto(popUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
    await new Promise((r) => setTimeout(r, 3000));

    const popHtml = await page.content();
    const $pop = cheerio.load(popHtml);

    const gradeCounts: Record<string, number> = {};

    $pop('tr').each((_, tr) => {
      const text = $pop(tr).text().toLowerCase();
      if (text.includes(card.number.toLowerCase()) || text.includes(card.name.toLowerCase())) {
        const cells = $pop(tr).find('td');
        if (cells.length > 10) {
          gradeCounts['10'] = parseInt($pop(cells[cells.length - 2]).text().trim() || '0', 10);
          gradeCounts['9'] = parseInt($pop(cells[cells.length - 3]).text().trim() || '0', 10);
          gradeCounts['8'] = parseInt($pop(cells[cells.length - 4]).text().trim() || '0', 10);
        }
      }
    });
    const totalPop = Object.values(gradeCounts).reduce((sum, count) => sum + count, 0);

    if (Object.keys(gradeCounts).length > 0) {
      for (const [grade, count] of Object.entries(gradeCounts)) {
        if (count > 0) {
          const numericGrade = Number(grade);
          if (!Number.isFinite(numericGrade)) continue;
          try {
            await db(
              `INSERT INTO population_reports (
                 card_id, grading_company_id, grade, count, total_population, scraped_at, source_url
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7)
               ON CONFLICT (card_id, grading_company_id, grade) DO UPDATE SET
                 count = EXCLUDED.count,
                 total_population = EXCLUDED.total_population,
                 scraped_at = EXCLUDED.scraped_at,
                 source_url = EXCLUDED.source_url`,
              [
                card.id,
                PSA_COMPANY_ID,
                numericGrade,
                count,
                totalPop,
                new Date().toISOString(),
                popUrl,
              ],
            );
          } catch (popError) {
            const message = popError instanceof Error ? popError.message : String(popError);
            console.error(`  x population_reports upsert failed: ${message}`);
            return false;
          }
        }
      }
      console.log(`  OK Inserted PSA population data (Total Pop: ${totalPop})`);
    } else {
      console.log('  x No matching population rows found in the table.');
    }

    return true;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.log(`  ! Error scraping PSA: ${message}`);
    return false;
  } finally {
    await page?.close().catch(() => {});
  }
}
