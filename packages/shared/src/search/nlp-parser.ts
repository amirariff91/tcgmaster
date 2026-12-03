/**
 * Deterministic, zero-dependency search query parser (replaces 2.5 MB compromise.js).
 * Longest-match-first word-boundary extraction guarantees:
 *  - Card codes (`OP01-151`, `OP-EB01-041_p1`) & fractions (`151/165`) parse BEFORE set keywords.
 *  - Multi-word rarities (`secret rare`, `uncommon`) parse BEFORE `rare`/`common`.
 *  - Word-boundary matching prevents substring corruptions (`Terror` !-> `error`, `Keepsake` !-> `psa`).
 *  - Preserves multi-word card names (`Flying Pikachu`).
 */

export interface ParsedQuery {
  cardName: string | null;
  cardNumber: string | null;
  rawNumber: string | null;
  setCode: string | null;
  setName: string | null;
  year: number | null;
  grade: number | null;
  gradingCompany: 'psa' | 'bgs' | 'cgc' | 'sgc' | 'ars' | null;
  variant: string | null;
  rarity: string | null;
  isHolo: boolean;
  isVerifiedOnly: boolean;
  confidence: number;
  suggestions: string[];
  originalQuery: string;
}

const GRADING_COMPANIES: ReadonlyArray<[string, 'psa' | 'bgs' | 'cgc' | 'sgc' | 'ars']> = [
  ['beckett grading', 'bgs'],
  ['psa graded', 'psa'],
  ['beckett', 'bgs'],
  ['psa', 'psa'],
  ['bgs', 'bgs'],
  ['cgc', 'cgc'],
  ['sgc', 'sgc'],
  ['ars', 'ars'],
];

const VARIANTS: ReadonlyArray<[string, string]> = [
  ['first edition', '1st-edition'],
  ['reverse holo', 'reverse-holo'],
  ['1st edition', '1st-edition'],
  ['shadowless', 'shadowless'],
  ['unlimited', 'unlimited'],
  ['1st ed', '1st-edition'],
  ['reverse', 'reverse-holo'],
  ['promo', 'promo'],
  ['error', 'error'],
];

// Strictly sorted longest-first so compound rarities always win over shorter substrings
const RARITIES: readonly string[] = [
  'illustration rare',
  'special art rare',
  'secret rare',
  'ultra rare',
  'hyper rare',
  'holo rare',
  'uncommon',
  'common',
  'rare',
];

// Strictly sorted longest-first so '151 master set' beats '151'
const SET_KEYWORDS: readonly string[] = [
  'prismatic evolutions',
  'legendary collection',
  'twilight masquerade',
  '151 master set',
  'astral radiance',
  'brilliant stars',
  'obsidian flames',
  'scarlet violet',
  'shrouded fable',
  'silver tempest',
  'surging sparks',
  'temporal forces',
  'evolving skies',
  'neo revelation',
  'paldea evolved',
  'stellar crown',
  'gym challenge',
  'neo discovery',
  'shining fates',
  'celebrations',
  'crown zenith',
  'hidden fates',
  'lost origin',
  'neo destiny',
  'neo genesis',
  'team rocket',
  'expedition',
  'gym heroes',
  'aquapolis',
  'base set',
  'skyridge',
  'fossil',
  'jungle',
  '151',
];

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function wordBoundaryRegex(phrase: string): RegExp {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRegex(phrase)}(?![A-Za-z0-9])`, 'i');
}

export function parseSearchQuery(query: string): ParsedQuery {
  const originalQuery = query;
  let q = query.toLowerCase().trim();
  let confidence = 0.5;
  const suggestions: string[] = [];

  const result: ParsedQuery = {
    cardName: null,
    cardNumber: null,
    rawNumber: null,
    setCode: null,
    setName: null,
    year: null,
    grade: null,
    gradingCompany: null,
    variant: null,
    rarity: null,
    isHolo: false,
    isVerifiedOnly: false,
    confidence: 0,
    suggestions: [],
    originalQuery,
  };

  if (!q) {
    result.confidence = 0.5;
    return result;
  }

  // 1. Extract alphanumeric card codes FIRST (e.g. OP05-119, OP01-151, OP-EB01-041_p1, FB01-001, SV2A-199)
  // Must run BEFORE set keywords so 'OP01-151' is not corrupted by set '151'.
  const codeMatch = q.match(/(?<![A-Za-z0-9])([a-z]{1,4}(?:-[a-z]{1,4})?\d{1,2}[a-z]?)[-_](\d{1,4}(?:[_-][pr]\d+)?)(?![A-Za-z0-9])/i);
  if (codeMatch) {
    result.setCode = codeMatch[1].toUpperCase();
    result.cardNumber = codeMatch[0].toUpperCase();
    result.rawNumber = codeMatch[2].replace(/[_-][pr]\d+/i, '');
    q = q.replace(codeMatch[0], ' ');
    confidence += 0.3;
  }

  // 2. Extract fractional card numbers BEFORE set keywords (e.g. "Mew 151/165" -> cardNumber: "151", NOT setName: "151")
  const fractionMatch = q.match(/(?<![A-Za-z0-9])(\d{1,4})\s*\/\s*(\d{1,4})(?![A-Za-z0-9])/);
  if (!result.cardNumber && fractionMatch) {
    result.cardNumber = fractionMatch[1];
    result.rawNumber = fractionMatch[1];
    q = q.replace(fractionMatch[0], ' ');
    confidence += 0.25;
  }

  // 3. Extract explicit '#' card number (#113, #001)
  const hashNumberMatch = q.match(/#(\d{1,4}[a-z]?)(?![A-Za-z0-9])/i);
  if (!result.cardNumber && hashNumberMatch) {
    result.cardNumber = hashNumberMatch[1];
    result.rawNumber = hashNumberMatch[1];
    q = q.replace(hashNumberMatch[0], ' ');
    confidence += 0.2;
  }

  // 4. Extract "verified only" / "verified"
  const verifiedRe = /\b(verified\s+only|verified)\b/i;
  if (verifiedRe.test(q)) {
    result.isVerifiedOnly = true;
    q = q.replace(verifiedRe, ' ');
    confidence += 0.2;
  }

  // 5. Extract grading company + grade (e.g., "PSA 10", "BGS 9.5", "ARS 10+")
  const gradeMatch = q.match(/(?<![A-Za-z0-9])(psa|bgs|cgc|sgc|ars|beckett)\s*(\d+(?:\.\d+)?)\+?(?![A-Za-z0-9])/i);
  if (gradeMatch) {
    const compKey = gradeMatch[1].toLowerCase();
    result.gradingCompany = compKey === 'beckett' ? 'bgs' : (compKey as ParsedQuery['gradingCompany']);
    result.grade = Number.parseFloat(gradeMatch[2]);
    q = q.replace(gradeMatch[0], ' ');
    confidence += 0.15;
  }

  // 6. Standalone grading company on word boundary (prevents 'Keepsake' -> 'psa')
  if (!result.gradingCompany) {
    for (const [key, value] of GRADING_COMPANIES) {
      const re = wordBoundaryRegex(key);
      if (re.test(q)) {
        result.gradingCompany = value;
        q = q.replace(re, ' ');
        confidence += 0.1;
        break;
      }
    }
  }

  // 7. Extract year (1990-2039)
  const yearMatch = q.match(/(?<![A-Za-z0-9])(199\d|20[0-3]\d)(?![A-Za-z0-9])/);
  if (yearMatch) {
    result.year = Number.parseInt(yearMatch[1], 10);
    q = q.replace(yearMatch[0], ' ');
    confidence += 0.1;
  }

  // 8. Extract variants longest-first on word boundary (prevents 'Terror' -> 'error')
  for (const [key, value] of VARIANTS) {
    const re = wordBoundaryRegex(key);
    if (re.test(q)) {
      result.variant = value;
      q = q.replace(re, ' ');
      confidence += 0.1;
      break;
    }
  }

  // 9. Extract rarities longest-first on word boundary (prevents 'secret rare' -> 'rare', 'uncommon' -> 'common')
  for (const rarity of RARITIES) {
    const re = wordBoundaryRegex(rarity);
    if (re.test(q)) {
      result.rarity = rarity;
      q = q.replace(re, ' ');
      confidence += 0.05;
      break;
    }
  }

  // 10. Holo modifier
  const holoRe = wordBoundaryRegex('holo');
  if (holoRe.test(q) && !result.variant?.includes('reverse')) {
    result.isHolo = true;
    q = q.replace(holoRe, ' ');
    confidence += 0.05;
  }

  // 11. Set keywords longest-first on word boundary
  for (const setName of SET_KEYWORDS) {
    const re = wordBoundaryRegex(setName);
    if (re.test(q)) {
      result.setName = setName;
      q = q.replace(re, ' ');
      confidence += 0.15;
      break;
    }
  }

  // Clean remaining tokens
  q = q
    .replace(/[^\p{L}\p{N}\s.'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // 12. Standalone trailing/leading card number (e.g. "Luffy 119", "232 Zamazenta")
  if (!result.cardNumber && q.length > 0) {
    const standaloneNumMatch = q.match(/(?:^|\s)(\d{1,4}[a-z]?)(?:\s|$)/i);
    if (standaloneNumMatch && (!result.year || standaloneNumMatch[1] !== String(result.year))) {
      result.cardNumber = standaloneNumMatch[1];
      result.rawNumber = standaloneNumMatch[1];
      q = q.replace(standaloneNumMatch[0], ' ').replace(/\s+/g, ' ').trim();
      confidence += 0.2;
    }
  }

  if (q.length > 0) {
    result.cardName = q;
    confidence += 0.2;
  }

  if (confidence < 0.6) {
    if (!result.gradingCompany && result.grade) {
      suggestions.push(`Did you mean PSA ${result.grade}?`);
    }
    if (!result.setName && result.year) {
      suggestions.push(`Looking for cards from ${result.year}?`);
    }
  }

  result.confidence = Math.min(confidence, 1.0);
  result.suggestions = suggestions;
  return result;
}

export function buildQueryFromParsed(parsed: Partial<ParsedQuery>): string {
  const parts: string[] = [];
  if (parsed.year) parts.push(parsed.year.toString());
  if (parsed.cardName) parts.push(parsed.cardName);
  if (parsed.variant) parts.push(parsed.variant.replace('-', ' '));
  if (parsed.setName) parts.push(parsed.setName);
  if (parsed.gradingCompany && parsed.grade) {
    parts.push(`${parsed.gradingCompany.toUpperCase()} ${parsed.grade}`);
  }
  return parts.join(' ');
}

export function getAutocompleteSuggestions(
  query: string,
  options?: { limit?: number; includeGrades?: boolean; includeSets?: boolean },
): string[] {
  const limit = options?.limit ?? 5;
  const suggestions: string[] = [];
  const q = query.toLowerCase().trim();
  if (!q) return [];

  if (options?.includeGrades !== false) {
    for (const [company] of GRADING_COMPANIES) {
      if (company.startsWith(q)) {
        for (let grade = 10; grade >= 7; grade--) {
          suggestions.push(`${company.toUpperCase()} ${grade}`);
        }
      }
    }
  }

  if (options?.includeSets !== false) {
    for (const setName of SET_KEYWORDS) {
      if (setName.includes(q)) suggestions.push(setName);
    }
  }

  for (const [variant] of VARIANTS) {
    if (variant.includes(q)) suggestions.push(variant);
  }

  return suggestions.slice(0, limit);
}

export function scoreCardMatch(
  card: {
    name: string;
    number?: string;
    setName?: string;
    year?: number;
    rarity?: string;
  },
  parsed: ParsedQuery,
): number {
  let score = 0;

  if (parsed.cardNumber && card.number) {
    const cardNumLower = card.number.toLowerCase();
    const queryNumLower = parsed.cardNumber.toLowerCase();
    if (cardNumLower === queryNumLower) score += 150;
    else if (cardNumLower.startsWith(queryNumLower)) score += 100;
    else if (cardNumLower.includes(queryNumLower)) score += 60;
  }

  if (parsed.rawNumber && card.number && (!parsed.cardNumber || parsed.cardNumber !== parsed.rawNumber)) {
    const cardNumLower = card.number.toLowerCase();
    const rawLower = parsed.rawNumber.toLowerCase();
    if (cardNumLower.includes(`-${rawLower}`) || cardNumLower.startsWith(rawLower)) {
      score += 80;
    }
  }

  if (parsed.cardName) {
    const nameLower = card.name.toLowerCase();
    const queryLower = parsed.cardName.toLowerCase();
    if (nameLower === queryLower) score += 200;
    else if (nameLower.startsWith(`${queryLower} `) || nameLower.startsWith(`${queryLower}-`)) score += 120;
    else if (nameLower.includes(` ${queryLower} `) || nameLower.endsWith(` ${queryLower}`)) score += 90;
    else if (nameLower.includes(queryLower)) score += 40;
    else if (queryLower.split(' ').every((word) => nameLower.includes(word))) score += 30;
  }

  if (parsed.setName && card.setName && card.setName.toLowerCase().includes(parsed.setName.toLowerCase())) {
    score += 25;
  }
  if (parsed.year && card.year && card.year === parsed.year) score += 15;
  if (parsed.rarity && card.rarity && card.rarity.toLowerCase().includes(parsed.rarity)) score += 10;

  return score;
}
