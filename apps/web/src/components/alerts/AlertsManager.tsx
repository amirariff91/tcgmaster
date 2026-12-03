import * as React from 'react';
import { Bell, BellOff, Trash2 } from 'lucide-react';
import type { PriceAlertRecord } from '@tcgmaster/shared/client';
import { FormattedPrice } from '../ui/FormattedPrice';

interface AlertEntry {
  alert: PriceAlertRecord;
  card: {
    name: string;
    setName: string;
    imageUrl: string | null;
    currentPrice: number | null;
  };
}

export function AlertsManager({ initialAlerts }: { initialAlerts: AlertEntry[] }) {
  const [alerts, setAlerts] = React.useState(initialAlerts);

  const handleToggle = async (id: string) => {
    const res = await fetch(`/api/alerts/${id}`, { method: 'PATCH' });
    if (res.ok) {
      const json = await res.json();
      setAlerts((prev) =>
        prev.map((row) =>
          row.alert.id === id ? { ...row, alert: { ...row.alert, is_active: json.is_active } } : row,
        ),
      );
    }
  };

  const handleDelete = async (id: string) => {
    const res = await fetch(`/api/alerts/${id}`, { method: 'DELETE' });
    if (res.ok) {
      setAlerts((prev) => prev.filter((row) => row.alert.id !== id));
    }
  };

  if (alerts.length === 0) {
    return (
      <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-12 text-center space-y-3">
        <p className="text-zinc-400 text-sm">You have no price alerts yet.</p>
        <a href="/search" className="inline-block rounded-full bg-orange-500 px-5 py-2 text-xs font-bold text-white">
          Find a Card to Watch
        </a>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {alerts.map(({ alert, card }) => (
        <div
          key={alert.id}
          className="rounded-2xl border border-white/10 bg-[#0b1329]/80 px-5 py-4 flex flex-wrap items-center justify-between gap-4"
        >
          <div className="space-y-1">
            <p className="text-sm font-bold text-white">{card.name}</p>
            <p className="text-xs text-zinc-400">
              {card.setName} &middot; {alert.grade.toUpperCase()} &middot; Trigger at &plusmn;{alert.threshold_percent}% ({alert.direction})
            </p>
            <p className="text-xs text-zinc-500">
              Baseline: <FormattedPrice usd={alert.baseline_price} /> &middot; Current:{' '}
              <FormattedPrice usd={card.currentPrice} className="text-emerald-400 font-mono" /> &middot; Triggered {alert.trigger_count}x
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleToggle(alert.id)}
              aria-label={alert.is_active ? 'Pause alert' : 'Activate alert'}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold ${
                alert.is_active
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                  : 'border-white/10 bg-white/5 text-zinc-400'
              }`}
            >
              {alert.is_active ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
              {alert.is_active ? 'Active' : 'Paused'}
            </button>
            <button
              type="button"
              onClick={() => handleDelete(alert.id)}
              aria-label="Delete alert"
              className="rounded-xl border border-red-500/20 bg-red-500/10 p-2 text-red-300 hover:bg-red-500/20"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
