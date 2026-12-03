import { atom } from 'nanostores';
import { useStore } from '@nanostores/react';
import { useEffect } from 'react';
import {
  convertPrice,
  fetchExchangeRates,
  getSavedCurrency,
  isSupportedCurrency,
  saveCurrency,
  type ConvertedPrice,
  type ExchangeRates,
  type SupportedCurrency,
} from '@tcgmaster/shared/client';

export const $currency = atom<SupportedCurrency>('USD');
export const $rates = atom<ExchangeRates | null>(null);

let initialized = false;

export function initCurrencyStore(): void {
  if (typeof window === 'undefined' || initialized) return;
  initialized = true;

  $currency.set(getSavedCurrency());
  fetchExchangeRates().then((r) => {
    if (r) $rates.set(r);
  });

  window.addEventListener('storage', (event) => {
    if (event.key === 'tcgmaster_currency' && isSupportedCurrency(event.newValue)) {
      $currency.set(event.newValue);
    }
  });
}

export function setAppCurrency(next: SupportedCurrency): void {
  if (!isSupportedCurrency(next)) return;
  $currency.set(next);
  saveCurrency(next);
}

export function useCurrency(): {
  currency: SupportedCurrency;
  rates: ExchangeRates | null;
  setCurrency: (next: SupportedCurrency) => void;
  format: (usdAmount: number | null | undefined) => ConvertedPrice;
} {
  const currency = useStore($currency);
  const rates = useStore($rates);

  useEffect(() => {
    initCurrencyStore();
  }, []);

  return {
    currency,
    rates,
    setCurrency: setAppCurrency,
    format: (usdAmount) => convertPrice(usdAmount, currency, rates),
  };
}
