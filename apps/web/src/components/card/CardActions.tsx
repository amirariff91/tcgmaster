import * as React from 'react';
import { Bell, Flag, FolderPlus, Check } from 'lucide-react';
import { trackQuickAddUsed } from '../../lib/analytics';

interface CardActionsProps {
  cardId: string;
  cardName: string;
  isSignedIn: boolean;
}

export function CardActions({ cardId, cardName, isSignedIn }: CardActionsProps) {
  const [statusMsg, setStatusMsg] = React.useState<string | null>(null);
  const [reportOpen, setReportOpen] = React.useState(false);
  const [category, setCategory] = React.useState('wrong_price');
  const [expectedPrice, setExpectedPrice] = React.useState('');
  const [suggestedUrl, setSuggestedUrl] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [submitting, setSubmitting] = React.useState(false);

  const handleQuickAdd = async () => {
    if (!isSignedIn) {
      window.location.href = `/login?redirectTo=${encodeURIComponent(window.location.pathname)}`;
      return;
    }
    setSubmitting(true);
    try {
      const colRes = await fetch('/api/collections');
      const colJson = await colRes.json();
      const firstCol = colJson.data?.[0];
      if (!firstCol) {
        window.location.href = '/collection';
        return;
      }
      const addRes = await fetch(`/api/collections/${firstCol.id}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ card_id: cardId, grade: 'raw' }),
      });
      if (addRes.ok) {
        trackQuickAddUsed(cardId, firstCol.id);
        setStatusMsg(`Added ${cardName} to ${firstCol.name}`);
      } else {
        setStatusMsg('Could not add card to collection.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateAlert = async () => {
    if (!isSignedIn) {
      window.location.href = `/login?redirectTo=${encodeURIComponent(window.location.pathname)}`;
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch('/api/alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardId, grade: 'raw', thresholdPercent: 10, direction: 'both' }),
      });
      setStatusMsg(res.ok ? '10% price alert created!' : 'Could not create alert.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleReportSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const res = await fetch('/api/cards/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cardId, category, expectedPrice, suggestedUrl, description }),
      });
      const json = await res.json();
      setStatusMsg(res.ok ? json.message : json.error || 'Report failed');
      if (res.ok) setReportOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2.5">
        <button
          type="button"
          disabled={submitting}
          onClick={handleQuickAdd}
          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 px-4 py-2.5 text-xs font-bold text-white hover:from-orange-400 hover:to-amber-400 disabled:opacity-50"
        >
          <FolderPlus className="w-4 h-4" /> Add to Collection
        </button>
        <button
          type="button"
          disabled={submitting}
          onClick={handleCreateAlert}
          className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 hover:bg-white/10 px-4 py-2.5 text-xs font-bold text-zinc-200 disabled:opacity-50"
        >
          <Bell className="w-4 h-4" /> Watch Price (10%)
        </button>
        <button
          type="button"
          onClick={() => setReportOpen((o) => !o)}
          className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] hover:bg-white/10 px-4 py-2.5 text-xs font-semibold text-zinc-400 hover:text-white"
        >
          <Flag className="w-3.5 h-3.5" /> Report Price Issue
        </button>
      </div>

      {statusMsg && (
        <div className="inline-flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          <Check className="w-3.5 h-3.5" /> {statusMsg}
        </div>
      )}

      {reportOpen && (
        <form onSubmit={handleReportSubmit} className="rounded-2xl border border-white/15 bg-[#0b1329] p-4 space-y-3">
          <p className="text-xs font-bold uppercase tracking-wider text-orange-400">Report Data Issue</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white"
            >
              <option value="wrong_price">Wrong Price</option>
              <option value="variant_mismatch">Variant Mismatch</option>
              <option value="incorrect_link">Incorrect Source Link</option>
              <option value="grade_confusion">Grade Confusion</option>
              <option value="metadata_error">Metadata Error</option>
              <option value="other">Other</option>
            </select>
            <input
              type="text"
              value={expectedPrice}
              onChange={(e) => setExpectedPrice(e.target.value)}
              placeholder="Expected USD price (optional, e.g. 24.50)"
              className="rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white"
            />
          </div>
          <input
            type="url"
            value={suggestedUrl}
            onChange={(e) => setSuggestedUrl(e.target.value)}
            placeholder="Reference marketplace URL (optional)"
            className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white"
          />
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Details (optional)"
            rows={2}
            className="w-full rounded-xl border border-white/10 bg-black/40 px-3 py-2 text-xs text-white"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setReportOpen(false)}
              className="rounded-lg px-3 py-1.5 text-xs text-zinc-400 hover:text-white"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-orange-500 px-4 py-1.5 text-xs font-bold text-white"
            >
              Submit Report
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
