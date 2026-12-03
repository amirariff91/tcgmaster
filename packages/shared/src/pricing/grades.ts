/**
 * Canonical grade vocabulary with closed codomain, guaranteed idempotency,
 * and VARCHAR(10) length guarantee matching Postgres CHECK constraints.
 */

export const CANONICAL_GRADES = [
  'raw',
  'psa7',
  'psa8',
  'psa9',
  'psa95',
  'psa10',
  'bgs8',
  'bgs85',
  'bgs9',
  'bgs95',
  'bgs10',
  'bgs10bl',
  'cgc8',
  'cgc85',
  'cgc9',
  'cgc95',
  'cgc10',
  'cgc10p',
  'ars8',
  'ars9',
  'ars10',
  'ars10plus',
] as const;

export type CanonicalGrade = (typeof CANONICAL_GRADES)[number];

export const CANONICAL_GRADE_SET: ReadonlySet<string> = new Set(CANONICAL_GRADES);

export const GRADE_OPTIONS: ReadonlyArray<{ value: CanonicalGrade; label: string }> = [
  { value: 'raw', label: 'Raw' },
  { value: 'psa7', label: 'PSA 7' },
  { value: 'psa8', label: 'PSA 8' },
  { value: 'psa9', label: 'PSA 9' },
  { value: 'psa10', label: 'PSA 10' },
  { value: 'bgs8', label: 'BGS 8' },
  { value: 'bgs85', label: 'BGS 8.5' },
  { value: 'bgs9', label: 'BGS 9' },
  { value: 'bgs95', label: 'BGS 9.5' },
  { value: 'bgs10', label: 'BGS 10' },
  { value: 'bgs10bl', label: 'BGS 10 Black Label' },
  { value: 'cgc8', label: 'CGC 8' },
  { value: 'cgc85', label: 'CGC 8.5' },
  { value: 'cgc9', label: 'CGC 9' },
  { value: 'cgc95', label: 'CGC 9.5' },
  { value: 'cgc10', label: 'CGC 10' },
  { value: 'cgc10p', label: 'CGC 10 Pristine' },
  { value: 'ars8', label: 'ARS 8' },
  { value: 'ars9', label: 'ARS 9' },
  { value: 'ars10', label: 'ARS 10' },
  { value: 'ars10plus', label: 'ARS 10+' },
];

// Closed lookup map: every canonical grade + supported alias maps deterministically
// to a member of CANONICAL_GRADES. Makes codomain escape and non-idempotency impossible.
const GRADE_ALIAS_MAP = new Map<string, CanonicalGrade>([
  ['raw', 'raw'],
  ['ungraded', 'raw'],

  // Bare numeric grades (legacy PSA convention)
  ['7', 'psa7'],
  ['7.0', 'psa7'],
  ['8', 'psa8'],
  ['8.0', 'psa8'],
  ['9', 'psa9'],
  ['9.0', 'psa9'],
  ['9.5', 'psa95'],
  ['95', 'psa95'],
  ['10', 'psa10'],
  ['10.0', 'psa10'],

  // PSA
  ['psa7', 'psa7'],
  ['psa-7', 'psa7'],
  ['psa 7', 'psa7'],
  ['psa7.0', 'psa7'],
  ['psa 7.0', 'psa7'],
  ['psa8', 'psa8'],
  ['psa-8', 'psa8'],
  ['psa 8', 'psa8'],
  ['psa8.0', 'psa8'],
  ['psa 8.0', 'psa8'],
  ['psa9', 'psa9'],
  ['psa-9', 'psa9'],
  ['psa 9', 'psa9'],
  ['psa9.0', 'psa9'],
  ['psa 9.0', 'psa9'],
  ['psa95', 'psa95'],
  ['psa9.5', 'psa95'],
  ['psa-9.5', 'psa95'],
  ['psa 9.5', 'psa95'],
  ['psa10', 'psa10'],
  ['psa-10', 'psa10'],
  ['psa 10', 'psa10'],
  ['psa10.0', 'psa10'],
  ['psa 10.0', 'psa10'],

  // BGS
  ['bgs8', 'bgs8'],
  ['bgs-8', 'bgs8'],
  ['bgs 8', 'bgs8'],
  ['bgs85', 'bgs85'],
  ['bgs8.5', 'bgs85'],
  ['bgs-8.5', 'bgs85'],
  ['bgs 8.5', 'bgs85'],
  ['bgs9', 'bgs9'],
  ['bgs-9', 'bgs9'],
  ['bgs 9', 'bgs9'],
  ['bgs95', 'bgs95'],
  ['bgs9.5', 'bgs95'],
  ['bgs-9.5', 'bgs95'],
  ['bgs 9.5', 'bgs95'],
  ['bgs10', 'bgs10'],
  ['bgs-10', 'bgs10'],
  ['bgs 10', 'bgs10'],
  ['bgs10bl', 'bgs10bl'],
  ['bgs-10bl', 'bgs10bl'],
  ['bgs 10 black label', 'bgs10bl'],
  ['bgs 10 bl', 'bgs10bl'],

  // CGC
  ['cgc8', 'cgc8'],
  ['cgc-8', 'cgc8'],
  ['cgc 8', 'cgc8'],
  ['cgc85', 'cgc85'],
  ['cgc8.5', 'cgc85'],
  ['cgc-8.5', 'cgc85'],
  ['cgc 8.5', 'cgc85'],
  ['cgc9', 'cgc9'],
  ['cgc-9', 'cgc9'],
  ['cgc 9', 'cgc9'],
  ['cgc95', 'cgc95'],
  ['cgc9.5', 'cgc95'],
  ['cgc-9.5', 'cgc95'],
  ['cgc 9.5', 'cgc95'],
  ['cgc10', 'cgc10'],
  ['cgc-10', 'cgc10'],
  ['cgc 10', 'cgc10'],
  ['cgc10p', 'cgc10p'],
  ['cgc-10p', 'cgc10p'],
  ['cgc 10 pristine', 'cgc10p'],

  // ARS
  ['ars8', 'ars8'],
  ['ars-8', 'ars8'],
  ['ars 8', 'ars8'],
  ['ars9', 'ars9'],
  ['ars-9', 'ars9'],
  ['ars 9', 'ars9'],
  ['ars10', 'ars10'],
  ['ars-10', 'ars10'],
  ['ars 10', 'ars10'],
  ['ars10plus', 'ars10plus'],
  ['ars-10plus', 'ars10plus'],
  ['ars 10plus', 'ars10plus'],
  ['ars10+', 'ars10plus'],
  ['ars-10+', 'ars10plus'],
  ['ars 10+', 'ars10plus'],
]);

/**
 * Strict parser: returns a closed CanonicalGrade, or `null` for unsupported/unknown
 * graded slabs (e.g. `tag10`, `sgc10`, `ags10`, `psa1000`, `1234567890`) so scrapers
 * NEVER silently demote graded slabs into `'raw'`.
 */
export function tryNormalizeGrade(input: string | number | null | undefined): CanonicalGrade | null {
  if (input === null || input === undefined) return 'raw';

  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    return GRADE_ALIAS_MAP.get(String(input)) ?? null;
  }

  if (typeof input !== 'string') return null;

  const trimmed = input.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!trimmed) return 'raw';

  const direct = GRADE_ALIAS_MAP.get(trimmed);
  if (direct) return direct;

  // Strip common trailing label words on supported companies (e.g. "PSA 10 GEM MINT", "BGS 9.5 GEM MINT")
  const stripped = trimmed
    .replace(/\b(gem\s*mint|mint|pristine|black\s*label|gold\s*label|nm-mt|nm)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (trimmed.includes('black label') && /^bgs\b/.test(trimmed) && /\b10\b/.test(trimmed)) {
    return 'bgs10bl';
  }
  if (trimmed.includes('pristine') && /^cgc\b/.test(trimmed) && /\b10\b/.test(trimmed)) {
    return 'cgc10p';
  }

  return GRADE_ALIAS_MAP.get(stripped) ?? null;
}

/**
 * Total, idempotent normalizer for UI/fallback callers.
 * Invariants:
 *  - ∀ x: normalizeGrade(normalizeGrade(x)) === normalizeGrade(x)
 *  - ∀ x: CANONICAL_GRADE_SET.has(normalizeGrade(x))
 *  - ∀ x: normalizeGrade(x).length <= 10
 */
export function normalizeGrade(input: string | number | null | undefined): CanonicalGrade {
  return tryNormalizeGrade(input) ?? 'raw';
}

export function isCanonicalGrade(value: unknown): value is CanonicalGrade {
  return typeof value === 'string' && CANONICAL_GRADE_SET.has(value);
}

export function gradeKeyCandidates(g: CanonicalGrade): string[] {
  switch (g) {
    case 'raw':
      return ['raw'];
    case 'psa7':
      return ['psa7', 'psa-7', '7'];
    case 'psa8':
      return ['psa8', 'psa-8', '8'];
    case 'psa9':
      return ['psa9', 'psa-9', '9'];
    case 'psa95':
      return ['psa95', 'psa-9.5', '9.5'];
    case 'psa10':
      return ['psa10', 'psa-10', '10'];
    case 'bgs8':
      return ['bgs8', 'bgs-8'];
    case 'bgs85':
      return ['bgs85', 'bgs-8.5'];
    case 'bgs9':
      return ['bgs9', 'bgs-9'];
    case 'bgs95':
      return ['bgs95', 'bgs-9.5'];
    case 'bgs10':
      return ['bgs10', 'bgs-10'];
    case 'bgs10bl':
      return ['bgs10bl', 'bgs-10bl'];
    case 'cgc8':
      return ['cgc8', 'cgc-8'];
    case 'cgc85':
      return ['cgc85', 'cgc-8.5'];
    case 'cgc9':
      return ['cgc9', 'cgc-9'];
    case 'cgc95':
      return ['cgc95', 'cgc-9.5'];
    case 'cgc10':
      return ['cgc10', 'cgc-10'];
    case 'cgc10p':
      return ['cgc10p', 'cgc-10p'];
    case 'ars8':
      return ['ars8', 'ars-8'];
    case 'ars9':
      return ['ars9', 'ars-9'];
    case 'ars10':
      return ['ars10', 'ars-10'];
    case 'ars10plus':
      return ['ars10plus', 'ars10+', 'ars-10+', 'ars-10plus'];
  }
}

export function lookupGraded<T>(
  map: Record<string, T> | null | undefined,
  g: CanonicalGrade,
): T | null {
  if (!map) return null;
  for (const candidate of gradeKeyCandidates(g)) {
    if (Object.prototype.hasOwnProperty.call(map, candidate)) {
      return map[candidate] ?? null;
    }
  }
  return null;
}

/**
 * Works for BOTH canonical grades ('psa10', 'bgs95', 'ars10plus') AND raw numeric strings ('10', '9.5').
 */
export function getGradeColor(grade: string): string {
  const canonical = tryNormalizeGrade(grade);
  if (canonical === 'raw') return 'text-gray-500';
  if (canonical) {
    if (canonical.includes('10')) return 'text-emerald-500';
    if (canonical.includes('9')) return 'text-green-500';
    if (canonical.includes('8')) return 'text-lime-500';
    if (canonical.includes('7')) return 'text-yellow-500';
  }
  const numMatch = String(grade).match(/(\d+(?:\.\d+)?)/);
  const numGrade = numMatch ? Number.parseFloat(numMatch[1]) : Number.NaN;
  if (!Number.isFinite(numGrade)) return 'text-gray-500';
  if (numGrade >= 10) return 'text-emerald-500';
  if (numGrade >= 9) return 'text-green-500';
  if (numGrade >= 8) return 'text-lime-500';
  if (numGrade >= 7) return 'text-yellow-500';
  if (numGrade >= 6) return 'text-orange-500';
  return 'text-red-500';
}
