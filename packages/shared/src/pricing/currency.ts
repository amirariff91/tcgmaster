import { SUPPORTED_CURRENCIES, type SupportedCurrency } from '../domain/types';

export type { SupportedCurrency };

export interface ExchangeRates {
  base: string;
  date: string;
  rates: Record<SupportedCurrency, number>;
}

export interface ConvertedPrice {
  amount: number;
  formatted: string;
  isApproximate: boolean;
  currency: SupportedCurrency;
}

export const currencyInfo: Record<SupportedCurrency, { symbol: string; name: string; locale: string }> = {
  USD: { symbol: '$', name: 'US Dollar', locale: 'en-US' },
  EUR: { symbol: '€', name: 'Euro', locale: 'de-DE' },
  GBP: { symbol: '£', name: 'British Pound', locale: 'en-GB' },
  JPY: { symbol: '¥', name: 'Japanese Yen', locale: 'ja-JP' },
  CAD: { symbol: 'C$', name: 'Canadian Dollar', locale: 'en-CA' },
  AUD: { symbol: 'A$', name: 'Australian Dollar', locale: 'en-AU' },
  MYR: { symbol: 'RM', name: 'Malaysian Ringgit', locale: 'ms-MY' },
};

const FALLBACK_RATES: Record<SupportedCurrency, number> = {
  USD: 1,
  EUR: 0.92,
  GBP: 0.79,
  JPY: 149.5,
  CAD: 1.36,
  AUD: 1.53,
  MYR: 4.75,
};

const SUPPORTED_SET: ReadonlySet<string> = new Set(SUPPORTED_CURRENCIES);
const CACHE_KEY = 'tcgmaster_exchange_rates';
const CURRENCY_PREF_KEY = 'tcgmaster_currency';
const CACHE_DURATION = 60 * 60 * 1000;

export function isSupportedCurrency(value: unknown): value is SupportedCurrency {
  return typeof value === 'string' && SUPPORTED_SET.has(value);
}

export function getStaticFallbackRate(currency: SupportedCurrency): number {
  return FALLBACK_RATES[currency] || 1;
}

function resolveValidRate(currency: SupportedCurrency, rates: ExchangeRates | null): { rate: number; isApproximate: boolean } {
  const candidate = rates?.rates?.[currency];
  if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
    return { rate: candidate, isApproximate: false };
  }
  return { rate: getStaticFallbackRate(currency), isApproximate: true };
}

export function formatCurrency(amount: number, currency: SupportedCurrency): string {
  const safeCurrency = isSupportedCurrency(currency) ? currency : 'USD';
  if (!Number.isFinite(amount)) return 'N/A';

  const info = currencyInfo[safeCurrency];
  const options: Intl.NumberFormatOptions = {
    style: 'currency',
    currency: safeCurrency,
    minimumFractionDigits: safeCurrency === 'JPY' ? 0 : 2,
    maximumFractionDigits: safeCurrency === 'JPY' ? 0 : 2,
  };

  try {
    return new Intl.NumberFormat(info.locale, options).format(amount);
  } catch {
    const formatted = safeCurrency === 'JPY'
      ? Math.round(amount).toLocaleString()
      : amount.toFixed(2);
    return `${info.symbol}${formatted}`;
  }
}

/**
 * Finite-safe, sign-symmetric compact currency formatter:
 *   formatCompactCurrency(-2500, 'USD') === '-$2.5K'
 *   formatCompactCurrency(Infinity, 'USD') === 'N/A'
 */
export function formatCompactCurrency(amount: number, currency: SupportedCurrency): string {
  const safeCurrency = isSupportedCurrency(currency) ? currency : 'USD';
  if (!Number.isFinite(amount)) return 'N/A';

  const info = currencyInfo[safeCurrency];
  const sign = amount < 0 ? '-' : '';
  const abs = Math.abs(amount);

  if (abs >= 1_000_000) {
    return `${sign}${info.symbol}${(abs / 1_000_000).toFixed(1)}M`;
  }
  if (abs >= 1_000) {
    return `${sign}${info.symbol}${(abs / 1_000).toFixed(1)}K`;
  }
  return formatCurrency(amount, safeCurrency);
}

export function convertPrice(
  usdAmount: number | null | undefined,
  toCurrency: SupportedCurrency,
  rates: ExchangeRates | null,
): ConvertedPrice {
  const safeCurrency = isSupportedCurrency(toCurrency) ? toCurrency : 'USD';

  if (usdAmount === null || usdAmount === undefined || !Number.isFinite(usdAmount)) {
    return {
      amount: 0,
      formatted: 'N/A',
      isApproximate: false,
      currency: safeCurrency,
    };
  }

  if (safeCurrency === 'USD') {
    return {
      amount: usdAmount,
      formatted: formatCurrency(usdAmount, 'USD'),
      isApproximate: false,
      currency: 'USD',
    };
  }

  const { rate, isApproximate } = resolveValidRate(safeCurrency, rates);
  const convertedAmount = usdAmount * rate;

  return {
    amount: convertedAmount,
    formatted: formatCurrency(convertedAmount, safeCurrency),
    isApproximate,
    currency: safeCurrency,
  };
}

function getCachedRates(): ExchangeRates | null {
  if (typeof window === 'undefined') return null;
  try {
    const cached = localStorage.getItem(CACHE_KEY);
    if (!cached) return null;
    const { rates, timestamp } = JSON.parse(cached) as { rates: ExchangeRates; timestamp: number };
    if (Date.now() - timestamp < CACHE_DURATION && rates?.rates) {
      return rates;
    }
    return null;
  } catch {
    return null;
  }
}

function cacheRates(rates: ExchangeRates): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ rates, timestamp: Date.now() }));
  } catch {
    // ignore storage quota errors
  }
}

export async function fetchExchangeRates(): Promise<ExchangeRates | null> {
  try {
    const cached = getCachedRates();
    if (cached) return cached;

    const response = await fetch('https://open.er-api.com/v6/latest/USD');
    if (!response.ok) throw new Error(`Failed to fetch rates: ${response.status}`);

    const data = await response.json();
    if (data.result !== 'success' || !data.rates) {
      throw new Error('Invalid response from exchange rate API');
    }

    const pickRate = (code: SupportedCurrency): number => {
      const v = Number(data.rates?.[code]);
      return Number.isFinite(v) && v > 0 ? v : FALLBACK_RATES[code];
    };

    const rates: ExchangeRates = {
      base: 'USD',
      date: data.time_last_update_utc
        ? new Date(data.time_last_update_utc).toISOString().split('T')[0]
        : new Date().toISOString().split('T')[0],
      rates: {
        USD: 1,
        EUR: pickRate('EUR'),
        GBP: pickRate('GBP'),
        JPY: pickRate('JPY'),
        CAD: pickRate('CAD'),
        AUD: pickRate('AUD'),
        MYR: pickRate('MYR'),
      },
    };

    cacheRates(rates);
    return rates;
  } catch {
    return null;
  }
}

export function getSavedCurrency(): SupportedCurrency {
  if (typeof window === 'undefined') return 'USD';
  try {
    const saved = localStorage.getItem(CURRENCY_PREF_KEY);
    if (isSupportedCurrency(saved)) return saved;
  } catch {
    // ignore
  }
  return 'USD';
}

export function saveCurrency(currency: SupportedCurrency): void {
  if (typeof window === 'undefined' || !isSupportedCurrency(currency)) return;
  try {
    localStorage.setItem(CURRENCY_PREF_KEY, currency);
  } catch {
    // ignore
  }
}
