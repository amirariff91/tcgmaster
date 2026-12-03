import { formatCompactCurrency } from '@tcgmaster/shared/client';
import { useCurrency } from '../../lib/currency-store';

interface FormattedPriceProps {
  usd: number | null | undefined;
  compact?: boolean;
  className?: string;
  fallback?: string;
}

export function FormattedPrice({
  usd,
  compact = false,
  className,
  fallback = '—',
}: FormattedPriceProps) {
  const { currency, format } = useCurrency();
  if (usd === null || usd === undefined || !Number.isFinite(usd) || usd <= 0) {
    return <span className={className}>{fallback}</span>;
  }

  const converted = format(usd);
  const label = compact ? formatCompactCurrency(converted.amount, currency) : converted.formatted;
  return <span className={className}>{label}</span>;
}
