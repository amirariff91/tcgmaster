export function formatPrice(price: number | null | undefined, currency: string = 'USD'): string {
  if (price === null || price === undefined || !Number.isFinite(price)) return 'N/A';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 0,
    maximumFractionDigits: Math.abs(price) < 10 ? 2 : 0,
  }).format(price);
}

export function formatPriceChange(change: number | null | undefined): string {
  if (change === null || change === undefined || !Number.isFinite(change)) return 'N/A';
  const sign = change >= 0 ? '+' : '';
  return `${sign}${change.toFixed(1)}%`;
}

export function formatNumber(num: number | null | undefined): string {
  if (num === null || num === undefined || !Number.isFinite(num)) return 'N/A';
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num);
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}K`;
  return num.toLocaleString();
}

export function formatDate(date: string | Date): string {
  const d = new Date(date);
  if (!Number.isFinite(d.getTime())) return 'N/A';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(d);
}

export function formatRelativeTime(date: string | Date, now: Date = new Date()): string {
  const then = new Date(date);
  if (!Number.isFinite(then.getTime())) return 'unknown';
  const diffInSeconds = Math.floor((now.getTime() - then.getTime()) / 1000);
  if (diffInSeconds < 60) return 'just now';
  if (diffInSeconds < 3600) return `${Math.floor(diffInSeconds / 60)}m ago`;
  if (diffInSeconds < 86400) return `${Math.floor(diffInSeconds / 3600)}h ago`;
  if (diffInSeconds < 604800) return `${Math.floor(diffInSeconds / 86400)}d ago`;
  if (diffInSeconds < 2592000) return `${Math.floor(diffInSeconds / 604800)}w ago`;
  return formatDate(then);
}

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/--+/g, '-')
    .trim();
}

export function calculatePercentageChange(current: number, previous: number): number {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return 0;
  return ((current - previous) / previous) * 100;
}

export function getGradingCompanyDisplay(slug: string): string {
  const displays: Record<string, string> = {
    psa: 'PSA',
    bgs: 'BGS',
    cgc: 'CGC',
    sgc: 'SGC',
    ars: 'ARS',
  };
  return displays[slug.toLowerCase()] || slug.toUpperCase();
}

export function getRarityDisplay(rarity: string): string {
  const displays: Record<string, string> = {
    common: 'Common',
    uncommon: 'Uncommon',
    rare: 'Rare',
    'holo-rare': 'Holo Rare',
    'ultra-rare': 'Ultra Rare',
    'secret-rare': 'Secret Rare',
    promo: 'Promo',
  };
  return displays[rarity] || rarity;
}

export function truncate(str: string, length: number): string {
  if (str.length <= length) return str;
  return `${str.slice(0, length)}...`;
}

export function isValidCertNumber(certNumber: string, company: string): boolean {
  const cleaned = certNumber.replace(/\D/g, '');
  switch (company.toLowerCase()) {
    case 'psa':
    case 'bgs':
      return cleaned.length >= 7 && cleaned.length <= 10;
    case 'cgc':
      return cleaned.length >= 7 && cleaned.length <= 12;
    case 'sgc':
      return cleaned.length >= 6 && cleaned.length <= 10;
    default:
      return cleaned.length >= 6;
  }
}

/**
 * Strips ONLY explicit trailing underscore variant suffixes (`_p2`, `_r1`) so promo numbers
 * with hyphenated prefixes like `SV-P001` or `SM-P123` are preserved intact (Counterexample #20).
 */
export function formatDisplayNumber(
  gameSlug: string | null | undefined,
  number: string,
  cardCount?: number,
): string {
  if (!number) return '';

  const trimmed = number.trim();
  // Strip trailing `_p1`, `_r2` (or `-p1` only after a numeric card token like `OP01-001-p1`)
  const cleanNumber = trimmed
    .replace(/_[pr]\d+$/i, '')
    .replace(/(\d)-[pr]\d+$/i, '$1');

  if (gameSlug === 'pokemon') {
    return cleanNumber.includes('/') || !cardCount ? cleanNumber : `${cleanNumber}/${cardCount}`;
  }
  return cleanNumber;
}

export function formatSetName(name: string | null | undefined): string {
  if (!name) return '';
  let formatted = name.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
  formatted = formatted.replace(/^([a-z]+)-([0-9]+)\s*:/i, (_, p1: string, p2: string) => {
    return `${p1.toUpperCase()}${p2} :`;
  });
  return formatted;
}

const KNOWN_VARIANT_TAGS = [
  'Alternate Art',
  'Manga Alternate Art',
  'Serialized Card',
  'Special Card',
  'Reprint',
];

export function splitCardName(fullName: string): { baseName: string; variantInfo: string | null } {
  if (!fullName) return { baseName: '', variantInfo: null };
  for (const tag of KNOWN_VARIANT_TAGS) {
    const suffix = ` (${tag})`;
    if (fullName.endsWith(suffix)) {
      return { baseName: fullName.slice(0, -suffix.length), variantInfo: tag };
    }
  }
  return { baseName: fullName, variantInfo: null };
}
