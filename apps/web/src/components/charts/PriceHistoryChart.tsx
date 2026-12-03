import * as React from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatDate, formatSourceName } from '@tcgmaster/shared/client';
import { useCurrency } from '../../lib/currency-store';

export interface HistoryPoint {
  date: string;
  price: number;
  source: string;
  grade: string;
}

interface PriceHistoryChartProps {
  history: HistoryPoint[];
  availableGrades: string[];
}

export function PriceHistoryChart({ history, availableGrades }: PriceHistoryChartProps) {
  const { currency, format } = useCurrency();
  const [grade, setGrade] = React.useState(availableGrades[0] || 'raw');
  const [days, setDays] = React.useState<30 | 90 | 180 | 365>(180);

  const chartData = React.useMemo(() => {
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    const byDay = new Map<string, { date: string; total: number; count: number; sources: Set<string> }>();

    for (const point of history) {
      if (point.grade !== grade) continue;
      const ms = Date.parse(point.date);
      if (!Number.isFinite(ms) || ms < cutoff) continue;
      if (!Number.isFinite(point.price) || point.price <= 0) continue;

      const day = new Date(ms).toISOString().slice(0, 10);
      const entry = byDay.get(day) ?? { date: day, total: 0, count: 0, sources: new Set<string>() };
      entry.total += point.price;
      entry.count += 1;
      entry.sources.add(point.source);
      byDay.set(day, entry);
    }

    return [...byDay.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((row) => {
        const usd = row.total / row.count;
        const converted = format(usd);
        return {
          date: row.date,
          label: formatDate(row.date),
          value: Number(converted.amount.toFixed(2)),
          formatted: converted.formatted,
          sources: [...row.sources].map(formatSourceName).join(', '),
        };
      });
  }, [history, grade, days, format]);

  return (
    <div className="rounded-2xl border border-white/10 bg-[#0b1329]/80 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {availableGrades.map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => setGrade(g)}
              className={`px-3 py-1 rounded-full text-xs font-bold uppercase border transition-all ${
                grade === g
                  ? 'bg-orange-500 text-white border-orange-400'
                  : 'bg-white/5 text-zinc-400 border-white/10 hover:text-white'
              }`}
            >
              {g}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 text-xs">
          {([30, 90, 180, 365] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDays(d)}
              className={`px-2.5 py-1 rounded-lg font-semibold ${
                days === d ? 'bg-white/15 text-white' : 'text-zinc-400 hover:text-white'
              }`}
            >
              {d === 365 ? '1Y' : `${d}D`}
            </button>
          ))}
        </div>
      </div>

      {chartData.length < 2 ? (
        <div className="h-56 flex items-center justify-center text-sm text-zinc-500">
          Not enough historical observations in this window yet for {grade.toUpperCase()}.
        </div>
      ) : (
        <div className="h-64 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={chartData} margin={{ top: 8, right: 12, left: 0, bottom: 0 }}>
              <defs>
                <linearGradient id="tcgPriceFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="5%" stopColor="#f97316" stopOpacity={0.35} />
                  <stop offset="95%" stopColor="#f97316" stopOpacity={0.0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="3 3" stroke="rgba(255,255,255,0.06)" />
              <XAxis dataKey="label" tick={{ fill: '#a1a1aa', fontSize: 11 }} minTickGap={28} />
              <YAxis tick={{ fill: '#a1a1aa', fontSize: 11 }} width={64} />
              <Tooltip
                contentStyle={{
                  backgroundColor: '#091124',
                  border: '1px solid rgba(255,255,255,0.12)',
                  borderRadius: '12px',
                  fontSize: '12px',
                }}
                formatter={(val) => [`${val} ${currency}`, grade.toUpperCase()]}
              />
              <Area
                type="monotone"
                dataKey="value"
                stroke="#f97316"
                strokeWidth={2}
                fillOpacity={1}
                fill="url(#tcgPriceFill)"
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
