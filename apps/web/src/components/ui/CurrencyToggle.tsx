import { SUPPORTED_CURRENCIES, currencyInfo, type SupportedCurrency } from '@tcgmaster/shared/client';
import { useCurrency } from '../../lib/currency-store';
import { trackCurrencyChanged } from '../../lib/analytics';

export function CurrencyToggle() {
  const { currency, setCurrency } = useCurrency();

  return (
    <select
      aria-label="Select display currency"
      value={currency}
      onChange={(e) => {
        const next = e.target.value as SupportedCurrency;
        setCurrency(next);
        trackCurrencyChanged(next);
      }}
      className="h-8 rounded-full border border-white/15 bg-white/5 px-3 text-xs font-bold text-zinc-200 hover:bg-white/10 focus:outline-none focus:ring-2 focus:ring-orange-500/50 cursor-pointer"
    >
      {SUPPORTED_CURRENCIES.map((code) => (
        <option key={code} value={code} className="bg-[#0b1329] text-zinc-100">
          {code} ({currencyInfo[code].symbol})
        </option>
      ))}
    </select>
  );
}
