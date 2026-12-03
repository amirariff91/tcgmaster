import 'dotenv/config';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPgQuery } from '@tcgmaster/shared';
import { scrapeBgs } from './bgs';
import { scrapeCgc } from './cgc';
import { scrapePsa } from './psa';
import { scrapeTag } from './tag';
import type { PopulationCard, PsaCookie } from './types';

const SLEEP_MS = 20_000;

async function run(): Promise<void> {
  const db = createPgQuery();
  console.log('Starting MASTER Population Scraper Worker...');

  const cookiePath =
    process.env.PSA_COOKIE_PATH ?? path.join(os.homedir(), '.tcgmaster', 'psa-cookies.json');
  let cookies: PsaCookie[] = [];
  if (!fs.existsSync(cookiePath)) {
    console.error(
      `WARNING: psa-cookies.json not found at ${cookiePath}! PSA will likely fail without session cookies.`,
    );
  } else {
    cookies = JSON.parse(fs.readFileSync(cookiePath, 'utf8')) as PsaCookie[];
  }

  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const trackerPath = path.join(currentDir, '..', '..', '..', 'population-tracker-master.json');
  let tracker: Record<string, string> = {};
  if (fs.existsSync(trackerPath)) {
    tracker = JSON.parse(fs.readFileSync(trackerPath, 'utf8')) as Record<string, string>;
  }

  while (true) {
    let cards: PopulationCard[] = [];
    try {
      const data = (await db(
        `SELECT c.id, c.name, c.slug, c.number,
                CASE WHEN s.id IS NULL THEN NULL ELSE json_build_object('name', s.name) END AS sets
         FROM cards c
         LEFT JOIN sets s ON s.id = c.set_id
         LIMIT 1000`,
      )) as PopulationCard[];

      cards = data
        .sort((a, b) => {
          const timeA = tracker[a.id] ? new Date(tracker[a.id]).getTime() : 0;
          const timeB = tracker[b.id] ? new Date(tracker[b.id]).getTime() : 0;
          return timeA - timeB;
        })
        .slice(0, 1);
    } catch (e) {
      console.error('Error fetching cards:', e);
    }

    if (cards.length === 0) {
      console.log('No cards found. Sleeping...');
      await new Promise((r) => setTimeout(r, SLEEP_MS));
      continue;
    }

    const card = cards[0];
    console.log('\n======================================================');
    console.log(`MASTER WORKER: Processing Population for ${card.slug}`);
    console.log('======================================================');

    try {
      await scrapePsa(card, db, cookies);
      await new Promise((r) => setTimeout(r, 5000));

      await scrapeBgs(card, db);
      await new Promise((r) => setTimeout(r, 5000));

      await scrapeCgc(card, db);
      await new Promise((r) => setTimeout(r, 5000));

      await scrapeTag(card, db);
    } catch (e) {
      console.error('Master worker loop error:', e);
    }

    tracker[card.id] = new Date().toISOString();
    fs.writeFileSync(trackerPath, JSON.stringify(tracker, null, 2));

    console.log(`\nFinished processing ${card.slug}. Sleeping...`);
    await new Promise((r) => setTimeout(r, SLEEP_MS));
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isMain) {
  run().catch((err) => {
    console.error('Fatal MASTER Population worker error:', err);
    process.exit(1);
  });
}
