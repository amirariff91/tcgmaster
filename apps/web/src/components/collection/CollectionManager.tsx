import * as React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { cdnImageUrl } from '@tcgmaster/shared/client';
import { FormattedPrice } from '../ui/FormattedPrice';

interface CollectionSummary {
  id: string;
  name: string;
  type: string;
  items_count: number | null;
  total_value: number | null;
  total_cost_basis: number | null;
}

interface CollectionItem {
  id: string;
  grade: string;
  cost_basis: number | null;
  current_value: number | null;
  cards: {
    id: string;
    name: string;
    slug: string;
    number: string;
    image_url: string | null;
    local_image_url: string | null;
    sets?: { name: string; slug: string; games?: { slug: string } | null } | null;
  } | null;
}

export function CollectionManager({ initialCollections }: { initialCollections: CollectionSummary[] }) {
  const [collections, setCollections] = React.useState(initialCollections);
  const [activeId, setActiveId] = React.useState<string | null>(initialCollections[0]?.id ?? null);
  const [items, setItems] = React.useState<CollectionItem[]>([]);
  const [newName, setNewName] = React.useState('');
  const [loadingItems, setLoadingItems] = React.useState(false);

  const loadItems = React.useCallback(async (id: string) => {
    setLoadingItems(true);
    try {
      const res = await fetch(`/api/collections/${id}`);
      if (!res.ok) return;
      const json = await res.json();
      setItems(json.data?.collection_items || []);
    } finally {
      setLoadingItems(false);
    }
  }, []);

  React.useEffect(() => {
    if (activeId) loadItems(activeId);
  }, [activeId, loadItems]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    const res = await fetch('/api/collections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName.trim(), type: 'personal' }),
    });
    if (res.ok) {
      const json = await res.json();
      setCollections((prev) => [json.data, ...prev]);
      setActiveId(json.data.id);
      setNewName('');
    }
  };

  const handleRemoveItem = async (itemId: string) => {
    if (!activeId) return;
    const res = await fetch(`/api/collections/${activeId}/items`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item_id: itemId }),
    });
    if (res.ok) {
      setItems((prev) => prev.filter((it) => it.id !== itemId));
    }
  };

  return (
    <div className="space-y-8">
      <form onSubmit={handleCreate} className="flex flex-wrap gap-3">
        <input
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="New binder or collection name..."
          className="flex-1 min-w-[220px] rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-white focus:border-orange-500 focus:outline-none"
        />
        <button
          type="submit"
          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-orange-500 to-amber-500 px-5 py-2.5 text-xs font-bold text-white"
        >
          <Plus className="w-4 h-4" /> New Collection
        </button>
      </form>

      <div className="flex flex-wrap gap-2">
        {collections.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => setActiveId(c.id)}
            className={`rounded-xl border px-4 py-2.5 text-left transition-all ${
              activeId === c.id
                ? 'border-orange-500 bg-orange-500/15 text-white'
                : 'border-white/10 bg-white/[0.03] text-zinc-300 hover:bg-white/10'
            }`}
          >
            <p className="text-sm font-bold">{c.name}</p>
            <p className="text-[11px] text-zinc-400">
              {c.items_count ?? 0} cards &middot; <FormattedPrice usd={c.total_value} />
            </p>
          </button>
        ))}
      </div>

      {loadingItems ? (
        <p className="text-sm text-zinc-400">Loading items...</p>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-12 text-center space-y-3">
          <p className="text-zinc-400 text-sm">This collection is empty.</p>
          <a href="/search" className="inline-block rounded-full bg-orange-500 px-5 py-2 text-xs font-bold text-white">
            Browse Cards to Add
          </a>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
          {items.map((item) => {
            const card = item.cards;
            const img = card ? cdnImageUrl(card.local_image_url || card.image_url, 320) : '';
            const href =
              card?.sets?.games?.slug && card.sets.slug
                ? `/${card.sets.games.slug}/${card.sets.slug}/${card.slug}`
                : '#';
            return (
              <div key={item.id} className="rounded-2xl border border-white/10 bg-[#0b1329]/80 overflow-hidden flex flex-col">
                <a href={href} className="aspect-[63/88] bg-black/40 block">
                  {img && <img src={img} alt={card?.name || ''} loading="lazy" className="w-full h-full object-cover" />}
                </a>
                <div className="p-3 space-y-1 flex-1 flex flex-col justify-between">
                  <div>
                    <p className="text-xs font-bold text-white line-clamp-2">{card?.name || 'Card'}</p>
                    <p className="text-[10px] uppercase text-orange-400 font-bold mt-0.5">{item.grade}</p>
                  </div>
                  <div className="pt-2 border-t border-white/5 flex items-center justify-between">
                    <FormattedPrice usd={item.current_value ?? item.cost_basis} className="text-xs font-mono font-bold text-emerald-400" />
                    <button
                      type="button"
                      onClick={() => handleRemoveItem(item.id)}
                      aria-label="Remove item"
                      className="text-zinc-500 hover:text-red-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
