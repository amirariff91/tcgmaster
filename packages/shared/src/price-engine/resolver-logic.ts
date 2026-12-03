import { parseCardIdentity } from './card-number';
import { assertIdentity, type MatchEvidence } from './identity';
import type { QualifierMeaning } from './mapping';

export interface PriceChartingCandidate {
  title: string;
  url: string;
}

export function extractQualifiers(title: string): string[] {
  const qualifiers: string[] = [];
  const bracketed = /\[([^\]]*)\]/g;
  let match: RegExpExecArray | null;

  while ((match = bracketed.exec(title)) !== null) {
    qualifiers.push(match[1].trim().toLowerCase());
  }

  return qualifiers;
}

export interface CandidateCard {
  number: string;
  slug: string;
  name?: string;
}

export interface CandidateClassification {
  action: 'accept' | 'reject' | 'skip';
  reason: string;
  externalSet?: string;
}

export interface ClassifyCandidateInput {
  card: CandidateCard;
  evidence: MatchEvidence;
  qualifierMap: Map<string, QualifierMeaning>;
  source: string;
}

export interface PriceChartingSelection {
  action: 'accept' | 'reject' | 'skip' | 'nomatch';
  reason: string;
  candidate?: PriceChartingCandidate;
  classification?: CandidateClassification;
  unknownQualifierReasons: string[];
}

// Word-boundary variant token matcher (fixes Spandam / Espeon / Spiritomb false rejections!)
const VARIANT_KEYWORD_TOKEN_RE =
  /(?<![A-Za-z0-9])(?:alternate\s+art|alt\s+art|manga|super\s+parallel|parallel|sp|special\s+card|wanted(?:\s+poster)?|serialized|serial\s+number|serial\s+prize|anniversary|top\s+8|flagship|winner|championship|tournament|premium\s+card\s+collection)(?![A-Za-z0-9])|スーパーパラレル|パラレル|コミックパラレル/i;

export function hasVariantKeywordToken(text: string): boolean {
  if (!text) return false;
  return VARIANT_KEYWORD_TOKEN_RE.test(text);
}

function priceChartingPath(externalUrl: string): string | null {
  try {
    return new URL(externalUrl).pathname;
  } catch {
    return null;
  }
}

function externalSetFromPriceChartingPath(pathname: string): string | undefined {
  const match = pathname.match(/\/game\/([^/]+)/i);
  if (!match) return undefined;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

/**
 * Precedence order (invariant):
 *   1. Identity check (number/URL boundary + core variant listing check)
 *   2. Source language & game catalogue check (pricecharting) -> 'skip'
 *   3. Bracketed `qualifierMap` taxonomy lookup -> 'skip' (unknown) or 'reject' (`distinct-printing:<q>`)
 *   4. Word-boundary variant inverse constraint (Pattern 1 & Pattern 7) -> 'skip'/'reject'
 *   5. 'accept'
 */
export function classifyCandidate({
  card,
  evidence,
  qualifierMap,
  source,
}: ClassifyCandidateInput): CandidateClassification {
  const identity = assertIdentity(
    { number: card.number, slug: card.slug, name: card.name },
    evidence,
  );
  if (!identity.ok && identity.reason !== 'sold-out') {
    return {
      action: 'skip',
      reason: `${identity.reason}:${identity.detail}`,
    };
  }

  const cardIdentity = parseCardIdentity(card.number, card.slug);
  const isVariantCard = cardIdentity.kind === 'variant';

  // 2. PriceCharting language & game check MUST precede qualifier & variant rejections
  let externalSet: string | undefined;
  if (source === 'pricecharting') {
    const pathname = evidence.externalUrl ? priceChartingPath(evidence.externalUrl) : null;
    const isJapaneseCard = card.slug.toLowerCase().endsWith('-ja');
    const isJapanesePath = pathname?.toLowerCase().includes('japanese') ?? false;

    if (!pathname || isJapaneseCard !== isJapanesePath) {
      return { action: 'skip', reason: 'language-mismatch' };
    }

    externalSet = externalSetFromPriceChartingPath(pathname);
    const catalogue = externalSet?.toLowerCase();
    const gamePrefix = card.slug.toLowerCase().split('-')[0];
    const gameMatches =
      gamePrefix === 'op'
        ? Boolean(catalogue?.startsWith('one-piece'))
        : gamePrefix === 'dbfw'
          ? Boolean(catalogue?.includes('dragon-ball') || catalogue?.includes('fusion-world'))
          : true;

    if (!gameMatches) {
      return { action: 'skip', reason: 'game-mismatch' };
    }
  }

  // 3. Bracketed qualifier taxonomy check (distinct_printing vs base_printing)
  const qualifiers = extractQualifiers(evidence.externalTitle ?? '');
  for (const qualifier of qualifiers) {
    if (!qualifierMap.has(qualifier)) {
      if (isVariantCard && hasVariantKeywordToken(qualifier)) {
        continue;
      }
      return { action: 'skip', reason: `unknown-qualifier:${qualifier}` };
    }
  }

  for (const qualifier of qualifiers) {
    if (qualifierMap.get(qualifier) === 'distinct_printing') {
      if (isVariantCard && hasVariantKeywordToken(qualifier)) {
        continue;
      }
      return { action: 'reject', reason: `distinct-printing:${qualifier}` };
    }
  }

  // 4. Word-boundary variant inverse constraint (Pattern 1 & Pattern 7)
  // Check title + URL slug segment (not the set catalogue name which can legitimately include "special")
  const titleText = evidence.externalTitle ?? '';
  const urlLeaf = evidence.externalUrl
    ? (priceChartingPath(evidence.externalUrl)?.split('/').pop() ?? '').replace(/-/g, ' ')
    : '';
  const candidateHasVariant = hasVariantKeywordToken(`${titleText} ${urlLeaf}`);

  if (isVariantCard && !candidateHasVariant) {
    return { action: 'skip', reason: 'variant-keyword-missing' };
  }

  if (!isVariantCard && candidateHasVariant) {
    return { action: 'reject', reason: 'base-card-cannot-have-variant-keyword' };
  }

  if (source === 'pricecharting') {
    return {
      action: 'accept',
      reason: 'accepted',
      externalSet,
    };
  }

  return { action: 'accept', reason: 'accepted' };
}

/**
 * Selects the best PriceCharting candidate using semantic name matching (Pattern 6 — NEVER suffix guessing)
 * and deterministic ambiguity handling (never falls through into unrelated rejects on tied accepts).
 */
export function selectPriceChartingCandidate({
  card,
  candidates,
  qualifierMap,
}: {
  card: CandidateCard;
  candidates: PriceChartingCandidate[];
  qualifierMap: Map<string, QualifierMeaning>;
}): PriceChartingSelection {
  const classified = candidates.map((candidate) => {
    const classification = classifyCandidate({
      card,
      evidence: {
        externalTitle: candidate.title,
        externalUrl: candidate.url,
        matchedBy: 'search',
      },
      qualifierMap,
      source: 'pricecharting',
    });
    return { candidate, classification };
  });

  const acceptedList = classified.filter(({ classification }) => classification.action === 'accept');

  if (acceptedList.length === 1) {
    const accepted = acceptedList[0];
    return {
      action: 'accept',
      reason: accepted.classification.reason,
      candidate: accepted.candidate,
      classification: accepted.classification,
      unknownQualifierReasons: [],
    };
  }

  if (acceptedList.length > 1) {
    // Pattern 6: semantic name tokens ONLY — never guess meaning from _p2/_p3/_p4 suffix!
    const cardNameLower = (card.name ?? '').toLowerCase();
    const isManga = /\bmanga\b|super\s+parallel|comic\s+parallel/.test(cardNameLower);
    const isSpecial = /\bspecial\s+card\b|\bwanted\b|\bsp\b/.test(cardNameLower);

    const scored = acceptedList.map((item) => {
      const title = item.candidate.title.toLowerCase();
      let score = 0;
      if (isManga) {
        if (/\bmanga\b|super\s+parallel|スーパーパラレル/.test(title)) score += 10;
        if (title.includes('red manga') && cardNameLower.includes('red')) score += 5;
      } else if (isSpecial) {
        if (/\[sp\]|\bspecial\s+card\b|\bwanted\b/.test(title)) score += 10;
      } else {
        if (/\balternate\s+art\b|\bparallel\b/.test(title)) score += 5;
        if (/\bmanga\b/.test(title)) score -= 10;
        if (/\[sp\]/.test(title)) score -= 5;
      }
      return { ...item, score };
    });

    scored.sort((a, b) => b.score - a.score);
    if (scored[0].score > scored[1].score) {
      return {
        action: 'accept',
        reason: scored[0].classification.reason,
        candidate: scored[0].candidate,
        classification: scored[0].classification,
        unknownQualifierReasons: [],
      };
    }

    // Tied accepted candidates MUST explicitly fail-closed as ambiguous (never fall through!)
    const isVariant = parseCardIdentity(card.number, card.slug).kind === 'variant';
    return {
      action: 'nomatch',
      reason: isVariant ? 'ambiguous-variant' : 'ambiguous-match',
      unknownQualifierReasons: [],
    };
  }

  const rejected = classified.find(({ classification }) => classification.action === 'reject');
  if (rejected) {
    return {
      action: 'reject',
      reason: rejected.classification.reason,
      candidate: rejected.candidate,
      classification: rejected.classification,
      unknownQualifierReasons: [],
    };
  }

  const unknownQualifierReasons = classified
    .map(({ classification }) => classification.reason)
    .filter((reason) => reason.startsWith('unknown-qualifier:'));
  if (unknownQualifierReasons.length > 0) {
    return {
      action: 'skip',
      reason: unknownQualifierReasons[0],
      unknownQualifierReasons,
    };
  }

  return {
    action: 'nomatch',
    reason: 'no-identity-match',
    unknownQualifierReasons: [],
  };
}
