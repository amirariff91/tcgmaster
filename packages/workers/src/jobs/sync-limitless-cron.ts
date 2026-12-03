import 'dotenv/config';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cheerio from 'cheerio';
import { dbQuery } from '@tcgmaster/shared';

const DEFAULT_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
const POLITE_DELAY_MS = 3_000;

interface ScrapedTournament {
  name: string;
  url: string;
  date: string;
  format: string;
  players: number;
}

interface ScrapedDeckEntry {
  placement: string;
  player: string;
  deckUrl: string;
}

interface ScrapedDeckCard {
  count: number;
  rawId: string;
  name: string;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function getIntervalMs(): number {
  const configured = Number(process.env.LIMITLESS_CRON_INTERVAL_MS);
  if (Number.isFinite(configured) && configured >= 60_000) {
    return configured;
  }
  return DEFAULT_INTERVAL_MS;
}

export async function syncLimitlessTournamentsOnce(): Promise<{
  tournamentsProcessed: number;
  decksInserted: number;
}> {
  // 1. Fetch tournaments list
  const listRes = await fetch('https://onepiece.limitlesstcg.com/tournaments');
  if (!listRes.ok) {
    throw new Error(`Failed to fetch Limitless tournaments list: HTTP ${listRes.status}`);
  }
  const listHtml = await listRes.text();
  const $ = cheerio.load(listHtml);

  const tournaments: ScrapedTournament[] = [];
  $('table.completed-tournaments tbody tr').each((_, el) => {
    const name = $(el).find('td:nth-child(3) a').text().trim();
    let url = $(el).find('td:nth-child(3) a').attr('href');
    const dateStr = $(el).find('td:nth-child(1)').text().trim();
    const playersStr = $(el).find('td:nth-child(6)').text().trim();

    if (name && url) {
      if (url.startsWith('/')) url = `https://onepiece.limitlesstcg.com${url}`;
      const parsedDate = new Date(dateStr);
      const isoDate = Number.isNaN(parsedDate.getTime())
        ? new Date().toISOString()
        : parsedDate.toISOString();

      tournaments.push({
        name,
        url,
        date: isoDate,
        format: 'Standard',
        players: parseInt(playersStr.replace(/[^0-9]/g, ''), 10) || 0,
      });
    }
  });

  // 2. Fetch One Piece Game ID
  const gameRows = await dbQuery<{ id: string }>(
    `SELECT id FROM games WHERE slug = $1 LIMIT 1`,
    ['one-piece'],
  );
  const gameId = gameRows[0]?.id;
  if (!gameId) {
    console.warn('[cron-sync-limitless] One Piece game not found in database.');
    return { tournamentsProcessed: 0, decksInserted: 0 };
  }

  let tournamentsProcessed = 0;
  let decksInserted = 0;

  // 3. Process top 5 recent completed tournaments politely
  for (const t of tournaments.slice(0, 5)) {
    const existingRows = await dbQuery<{ id: string }>(
      `SELECT id FROM tournaments WHERE source_url = $1 LIMIT 1`,
      [t.url],
    );

    let tournamentId: string | null = existingRows[0]?.id ?? null;
    if (!tournamentId) {
      const insertedRows = await dbQuery<{ id: string }>(
        `INSERT INTO tournaments (name, date, format, num_players, source_url, game_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [t.name, t.date, t.format, t.players, t.url, gameId],
      );
      tournamentId = insertedRows[0]?.id ?? null;
    }

    if (!tournamentId) continue;
    tournamentsProcessed++;

    await delay(POLITE_DELAY_MS);

    const tRes = await fetch(t.url);
    if (!tRes.ok) {
      console.warn(`[cron-sync-limitless] Failed to fetch ${t.url}: HTTP ${tRes.status}`);
      continue;
    }
    const tHtml = await tRes.text();
    const $t = cheerio.load(tHtml);

    const deckEntries: ScrapedDeckEntry[] = [];
    $t('.tournament-results tbody tr')
      .slice(0, 16)
      .each((_, el) => {
        const placement = $t(el).find('td:nth-child(1)').text().trim();
        const player = $t(el).find('td:nth-child(2) a').text().trim();
        let deckUrl = $t(el).find('td:nth-child(4) a').attr('href');

        if (deckUrl) {
          if (deckUrl.startsWith('/')) {
            deckUrl = `https://onepiece.limitlesstcg.com${deckUrl}`;
          }
          deckEntries.push({ placement, player, deckUrl });
        }
      });

    for (const d of deckEntries) {
      const existingDeckRows = await dbQuery<{ id: string }>(
        `SELECT id FROM decks WHERE source_url = $1 LIMIT 1`,
        [d.deckUrl],
      );
      if (existingDeckRows[0]) continue;

      await delay(POLITE_DELAY_MS);
      const dRes = await fetch(d.deckUrl);
      if (!dRes.ok) continue;

      const dHtml = await dRes.text();
      const $d = cheerio.load(dHtml);

      const cards: ScrapedDeckCard[] = [];
      $d('.decklist-card').each((_, el) => {
        const countStr = $d(el).attr('data-count');
        const rawId = $d(el).attr('data-id');
        let name = $d(el).find('.card-name').text().trim();
        name = name.replace(/\s*\([a-zA-Z0-9-]+\)\s*$/, '');

        if (countStr && rawId) {
          cards.push({ count: parseInt(countStr, 10) || 1, rawId, name });
        }
      });

      if (cards.length === 0) continue;

      const insertedDeckRows = await dbQuery<{ id: string }>(
        `INSERT INTO decks (tournament_id, player_name, placement, source_url)
         VALUES ($1, $2, $3, $4)
         RETURNING id`,
        [tournamentId, d.player, d.placement, d.deckUrl],
      );
      const insertedDeck = insertedDeckRows[0];

      if (insertedDeck) {
        decksInserted++;
        let leaderCardId: string | null = null;

        for (const c of cards) {
          const guessSlug = `op-${c.rawId.toLowerCase()}`;
          let matchedCard =
            (
              await dbQuery<{ id: string }>(`SELECT id FROM cards WHERE slug = $1 LIMIT 1`, [
                guessSlug,
              ])
            )[0] ?? null;

          if (!matchedCard) {
            matchedCard =
              (
                await dbQuery<{ id: string }>(
                  `SELECT id FROM cards WHERE slug ILIKE $1 LIMIT 1`,
                  [`${guessSlug}%`],
                )
              )[0] ?? null;
          }

          await dbQuery(
            `INSERT INTO deck_cards (deck_id, card_id, raw_card_id_string, raw_card_name, count)
             VALUES ($1, $2, $3, $4, $5)`,
            [insertedDeck.id, matchedCard?.id ?? null, c.rawId, c.name, c.count],
          );

          if (!leaderCardId && matchedCard) {
            leaderCardId = matchedCard.id;
          }
        }

        await dbQuery(`UPDATE decks SET leader_card_id = $1 WHERE id = $2`, [
          leaderCardId,
          insertedDeck.id,
        ]);
      }
    }
  }

  console.log(
    `[cron-sync-limitless] Sync complete: tournamentsProcessed=${tournamentsProcessed}, decksInserted=${decksInserted}`,
  );
  return { tournamentsProcessed, decksInserted };
}

async function main(): Promise<void> {
  const runOnce = process.argv.includes('--once');
  const intervalMs = getIntervalMs();
  let stopped = false;

  const stop = () => {
    stopped = true;
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  console.log(
    `[cron-sync-limitless] Starting Limitless tournament sync worker (interval=${Math.round(intervalMs / 3_600_000)}h, once=${runOnce})`,
  );

  while (!stopped) {
    try {
      await syncLimitlessTournamentsOnce();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[cron-sync-limitless] Sync cycle error:', message);
    }

    if (runOnce || stopped) break;
    await delay(intervalMs);
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isMain) {
  main().catch((err) => {
    console.error('[cron-sync-limitless] Fatal error:', err);
    process.exit(1);
  });
}
