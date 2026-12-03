import * as React from 'react';

export interface CuratorCardRow {
  id: string;
  name: string;
  number: string;
  slug: string;
  curation_status: string | null;
  pricecharting_url: string | null;
  snkrdunk_url: string | null;
  yuyutei_url: string | null;
  cardrush_url: string | null;
}

export function SourcesCuratorTable({ initialCards }: { initialCards: CuratorCardRow[] }) {
  const [rows, setRows] = React.useState(initialCards);
  const [savingId, setSavingId] = React.useState<string | null>(null);
  const [msg, setMsg] = React.useState('');

  const handleSave = async (row: CuratorCardRow) => {
    setSavingId(row.id);
    setMsg('');
    try {
      const res = await fetch(`/api/cards/${row.id}/sources`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pricecharting_url: row.pricecharting_url || '',
          snkrdunk_url: row.snkrdunk_url || '',
          yuyutei_url: row.yuyutei_url || '',
          cardrush_url: row.cardrush_url || '',
        }),
      });
      setMsg(res.ok ? `Saved source URLs for ${row.name}` : 'Save failed');
    } finally {
      setSavingId(null);
    }
  };

  const updateField = (id: string, field: keyof CuratorCardRow, value: string) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, [field]: value } : r)));
  };

  return (
    <div className="space-y-4">
      {msg && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-200">
          {msg}
        </div>
      )}
      <div className="overflow-x-auto rounded-2xl border border-white/10">
        <table className="w-full text-left text-xs">
          <thead className="bg-white/5 text-zinc-400 uppercase">
            <tr>
              <th className="p-3">Card</th>
              <th className="p-3">PriceCharting URL</th>
              <th className="p-3">Yuyu-tei URL</th>
              <th className="p-3">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {rows.map((row) => (
              <tr key={row.id} className="bg-[#0b1329]/70">
                <td className="p-3 whitespace-nowrap">
                  <p className="font-bold text-white">{row.name}</p>
                  <p className="text-zinc-500">{row.number} &middot; {row.curation_status || 'pending'}</p>
                </td>
                <td className="p-3">
                  <input
                    type="url"
                    value={row.pricecharting_url || ''}
                    onChange={(e) => updateField(row.id, 'pricecharting_url', e.target.value)}
                    className="w-full min-w-[220px] rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-white"
                  />
                </td>
                <td className="p-3">
                  <input
                    type="url"
                    value={row.yuyutei_url || ''}
                    onChange={(e) => updateField(row.id, 'yuyutei_url', e.target.value)}
                    className="w-full min-w-[220px] rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-white"
                  />
                </td>
                <td className="p-3">
                  <button
                    type="button"
                    disabled={savingId === row.id}
                    onClick={() => handleSave(row)}
                    className="rounded-lg bg-orange-500 px-3 py-1.5 font-bold text-white disabled:opacity-50"
                  >
                    {savingId === row.id ? 'Saving...' : 'Save'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
