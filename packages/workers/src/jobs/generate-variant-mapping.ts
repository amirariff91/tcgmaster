import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dbQuery, hasVariantKeywordToken } from '@tcgmaster/shared';

const OLLAMA_API_KEY = process.env.OLLAMA_API_KEY;
const OLLAMA_MODEL = process.env.OLLAMA_VISION_MODEL || 'gemma4:31b';
const OLLAMA_URL = process.env.OLLAMA_BASE_URL || 'https://ollama.com';

const HEADERS = { 'User-Agent': 'TCGMaster/2.0.0' };
const CATEGORY_ID = 68; // One Piece

interface TcgGroup {
  groupId: number;
  name: string;
}

interface TcgProduct {
  productId: number;
  name: string;
  extendedData?: Array<{ name: string; value: string }>;
}

interface PhaseCard {
  id: string;
  slug: string;
  name: string;
  number: string;
  image_url: string | null;
  local_image_url: string | null;
}

let cachedGroups: TcgGroup[] | null = null;
const cachedProducts: Record<number, TcgProduct[]> = {};

function cleanBaseNumber(rawNumber: string): string {
  if (!rawNumber) return '';
  return rawNumber.split('_')[0].trim().toUpperCase();
}

async function getGroups(): Promise<TcgGroup[]> {
  if (cachedGroups) return cachedGroups;
  try {
    const res = await fetch(`https://tcgcsv.com/tcgplayer/${CATEGORY_ID}/groups`, {
      headers: HEADERS,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { results?: TcgGroup[] };
    cachedGroups = json.results || [];
    return cachedGroups;
  } catch {
    return [];
  }
}

async function getProducts(groupId: number): Promise<TcgProduct[]> {
  if (cachedProducts[groupId]) return cachedProducts[groupId];
  try {
    const res = await fetch(`https://tcgcsv.com/tcgplayer/${CATEGORY_ID}/${groupId}/products`, {
      headers: HEADERS,
    });
    if (!res.ok) return [];
    const json = (await res.json()) as { results?: TcgProduct[] };
    cachedProducts[groupId] = json.results || [];
    return cachedProducts[groupId];
  } catch {
    return [];
  }
}

async function findTcgProductsForNumber(rawNumber: string): Promise<TcgProduct[]> {
  const baseNumber = cleanBaseNumber(rawNumber);
  if (!baseNumber) return [];

  const groups = await getGroups();
  const matches: TcgProduct[] = [];

  for (const g of groups) {
    const products = await getProducts(g.groupId);
    const m = products.filter((p) => {
      const numVal = p.extendedData?.find((d) => d.name === 'Number')?.value;
      return Boolean(numVal && numVal.toUpperCase() === baseNumber);
    });
    if (m.length > 0) matches.push(...m);
  }
  return matches;
}

const dictPath = path.resolve(
  process.cwd(),
  'packages/shared/src/price-engine/mapping-dictionary.json',
);

function loadDict(): Record<string, number> {
  try {
    const data = JSON.parse(fs.readFileSync(dictPath, 'utf8')) as Record<string, number>;
    for (const key of Object.keys(data)) {
      if (data[key] === -1) {
        delete data[key];
      }
    }
    return data;
  } catch {
    return {};
  }
}

function saveDict(dict: Record<string, number>): void {
  fs.writeFileSync(dictPath, JSON.stringify(dict, null, 2));
}

async function askOllama(imageUrl: string | null, products: TcgProduct[]): Promise<number | null> {
  if (!OLLAMA_API_KEY || !imageUrl) return null;
  try {
    const res = await fetch(imageUrl);
    if (!res.ok) return null;

    const arrayBuffer = await res.arrayBuffer();
    const base64Data = Buffer.from(arrayBuffer).toString('base64');

    const prompt = `This is a One Piece Trading Card Game card variant. I need to map it to the exact TCGPlayer product ID.
Here are the possible matches from TCGPlayer:
${products.map((p) => `- ID: ${p.productId}, Name: "${p.name}"`).join('\n')}

Look closely at the image (is it Manga, Alternate Art, Wanted, SP, Gold?). Pick the ONE product ID that corresponds perfectly to this card variant.
Return ONLY the numeric product ID. If none match or you are unsure, return "Unknown".`;

    const chatRes = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${OLLAMA_API_KEY}`,
        'Content-Type': 'application/json',
        'User-Agent': 'TCGMaster/2.0.0',
      },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        stream: false,
        messages: [{ role: 'user', content: prompt, images: [base64Data] }],
      }),
    });

    if (!chatRes.ok) {
      return null;
    }

    const data = (await chatRes.json()) as { message?: { content?: string } };
    const text = (data?.message?.content ?? '').trim();
    const parsed = parseInt(text, 10);

    if (text && !Number.isNaN(parsed)) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchCardsByPhase(phaseFilter: string): Promise<PhaseCard[]> {
  const topPrices = await dbQuery<{ card_id: string; price: number }>(
    `SELECT card_id, price::double precision AS price
     FROM price_history
     ORDER BY price DESC
     LIMIT 1000`,
  );

  const priceMap = new Map<string, number>();
  for (const p of topPrices) {
    if (!priceMap.has(p.card_id) || p.price > priceMap.get(p.card_id)!) {
      priceMap.set(p.card_id, p.price || 0);
    }
  }

  let whereClause = '';
  const params: string[] = [];

  if (phaseFilter === 'jp-one-piece') {
    whereClause = 'WHERE slug LIKE $1 AND slug LIKE $2';
    params.push('op-%', '%-ja');
  } else if (phaseFilter === 'en-one-piece') {
    whereClause = 'WHERE slug LIKE $1 AND slug NOT LIKE $2';
    params.push('op-%', '%-ja');
  } else if (phaseFilter === 'dbfw') {
    whereClause = 'WHERE slug LIKE $1';
    params.push('dbfw-%');
  }

  const cards = await dbQuery<PhaseCard>(
    `SELECT id, slug, name, number, image_url, local_image_url
     FROM cards
     ${whereClause}
     LIMIT 500`,
    params,
  );

  cards.sort((a, b) => (priceMap.get(b.id) || 0) - (priceMap.get(a.id) || 0));
  return cards;
}

async function runPhase(
  phaseName: string,
  phaseFilter: string,
  dict: Record<string, number>,
): Promise<number> {
  console.log(`\n=================================================================`);
  console.log(`Starting ${phaseName} Mapping (Highest Price First)...`);
  console.log(`=================================================================`);

  const cards = await fetchCardsByPhase(phaseFilter);
  if (cards.length === 0) {
    console.log(`No cards found for ${phaseName}.`);
    return 0;
  }

  console.log(`Found ${cards.length} cards in ${phaseName} queue.`);
  let newMappings = 0;

  for (const card of cards) {
    if (dict[card.slug]) continue;

    const baseNumber = cleanBaseNumber(card.number);
    console.log(`\nProcessing ${card.slug} (Base Number: ${baseNumber})...`);

    const products = await findTcgProductsForNumber(card.number);

    if (products.length === 0) {
      console.log(`-> No TCGPlayer products found for base number "${baseNumber}"`);
      continue;
    }

    if (products.length === 1) {
      console.log(
        `-> Auto-mapped ${card.slug} to TCGPlayer ID ${products[0].productId} (${products[0].name})`,
      );
      dict[card.slug] = products[0].productId;
      newMappings++;
      saveDict(dict);
      continue;
    }

    const parallelMatch = products.find((p) => hasVariantKeywordToken(p.name || ''));

    if (parallelMatch && products.length === 2) {
      console.log(
        `-> Auto-matched parallel variant ${card.slug} to TCGPlayer ID ${parallelMatch.productId} (${parallelMatch.name})`,
      );
      dict[card.slug] = parallelMatch.productId;
      newMappings++;
      saveDict(dict);
      continue;
    }

    console.log(`-> Found ${products.length} possibilities. Asking Ollama Cloud Vision...`);
    const targetImageUrl = card.local_image_url || card.image_url;
    const matchedId = await askOllama(targetImageUrl, products);

    if (matchedId) {
      console.log(`-> Ollama matched ${card.slug} to TCGPlayer ID ${matchedId}`);
      dict[card.slug] = matchedId;
      newMappings++;
      saveDict(dict);
    } else if (parallelMatch) {
      console.log(`-> Ollama unsure. Falling back to parallel match ${parallelMatch.productId}`);
      dict[card.slug] = parallelMatch.productId;
      newMappings++;
      saveDict(dict);
    } else {
      console.log(`-> Marking ${card.slug} as unmatched (-1)`);
      dict[card.slug] = -1;
      saveDict(dict);
    }

    await new Promise((r) => setTimeout(r, 2000));
  }

  console.log(`Finished ${phaseName}! Added ${newMappings} new mappings.`);
  return newMappings;
}

async function run(): Promise<void> {
  console.log(
    'Starting AI Variant Mapping Engine (Continuous Priority: Japanese One Piece -> Expensive First)...',
  );

  while (true) {
    const dict = loadDict();
    await runPhase('Priority Phase: Japanese One Piece (Expensive First)', 'jp-one-piece', dict);
    console.log(
      '\nJapanese One Piece Audit pass complete! Recirculating to highest price Japanese cards in 10 seconds...',
    );
    await new Promise((r) => setTimeout(r, 10_000));
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isMain) {
  run().catch((err) => {
    console.error('Fatal Variant Mapper error:', err);
    process.exit(1);
  });
}
