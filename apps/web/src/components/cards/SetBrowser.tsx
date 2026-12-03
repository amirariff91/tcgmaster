import * as React from 'react';
import { cdnImageUrl, formatDisplayNumber } from '@tcgmaster/shared/client';
import { FormattedPrice } from '../ui/FormattedPrice';
import { trackCardClicked, trackSetViewed } from '../../lib/analytics';

export interface SetCardRow {
  id: string;
  name: string;
  slug: string;
  number: string;
  rarity: string | null;
  imageUrl: string | null;
  priceUsd: number | null;
}

interface SetBrowserProps {
  gameSlug: string;
  setSlug: string;
  cardCount: number | null;
  cards: SetCardRow[];
}

export function SetBrowser({ gameSlug, setSlug, cardCount, cards }: SetBrowserProps) {
  const [filter, setFilter] = React.useState('');
  const [rarity, setRarity] = React.useState('all');
  const [sort, setSort] = React.useState<'price-desc' | 'price-asc' | 'number' | 'name'>('price-desc');

  React.useEffect(() => {
    trackSetViewed(setSlug, gameSlug);
  }, [setSlug, gameSlug]);

  const rarities = React.useMemo(() => {
    const s = new Set<string>();
    for (const c of cards) if (c.rarity) s.add(c.rarity);
    return [...s].sort();
  }, [cards]);

  const visible = React.useMemo(() => {
    const q = filter.trim().toLowerCase();
    const list = cards.filter((c) => {
      if (rarity !== 'all' && c.rarity !== rarity) return false;
      if (q && !c.name.toLowerCase().includes(q) && !c.number.toLowerCase().includes(q)) return false;
      return true;
    });

    return [...list].sort((a, b) => {
      if (sort === 'price-desc') return (b.priceUsd ?? -1) - (a.priceUsd ?? -1);
      if (sort === 'price-asc') return (a.priceUsd ?? Infinity) - (b.priceUsd ?? Infinity);
      if (sort === 'name') return a.name.localeCompare(b.name);
      return a.number.localeCompare(b.number, 'en', { numeric: true });
    });
  }, [cards, filter, rarity, sort]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter cards in this set by name or number..."
          className="flex-1 min-w-[220px] rounded-xl border border-white/10 bg-white/5 px-4 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:border-orange-500 focus:outline-none"
        />
        {rarities.length > 0 && (
          <select
            aria-label="Filter by rarity"
            value={rarity}
            onChange={(e) => setRarity(e.target.value)}
            className="rounded-xl border border-white/10 bg-[#0b1329] px-3 py-2.5 text-xs text-zinc-200"
          >
            <option value="all">All Rarities</option>
            {rarities.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        )}
        <select
          aria-label="Sort cards"
          value={sort}
          onChange={(e) => setSort(e.target.value as typeof sort)}
          className="rounded-xl border border-white/10 bg-[#0b1329] px-3 py-2.5 text-xs text-zinc-200"
        >
          <option value="price-desc">Price: High to Low</option>
          <option value="price-asc">Price: Low to High</option>
          <option value="number">Card Number</option>
          <option value="name">Name A–Z</option>
        </select>
      </div>

      <p className="text-xs text-zinc-400">
        Showing <strong className="text-white">{visible.length}</strong> of {cards.length} cards
      </p>

      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
        {visible.map((card) => (
          <a
            key={card.id}
            href={`/${gameSlug}/${setSlug}/${card.slug}`}
            onClick={() => trackCardClicked({ id: card.id, name: card.name, game: gameSlug, set: setSlug })}
            className="group rounded-2xl border border-white/10 bg-[#0b1329]/80 hover:border-orange-500/40 overflow-hidden transition-all hover:-translate-y-1 flex flex-col"
          >
            <div className="aspect-[63/88] bg-black/40 relative overflow-hidden">
              {card.imageUrl ? (
                <img
                  src={cdnImageUrl(card.imageUrl, 320)}
                  alt={card.name}
                  loading="lazy"
                  decoding="async"
                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center text-xs text-zinc-600 p-3 text-center">
                  {card.name}
                </div>
              )}
            </div>
            <div className="p-3 space-y-1 flex-1 flex flex-col justify-between">
              <div>
                <p className="text-xs font-bold text-white line-clamp-2 group-hover:text-orange-300">{card.name}</p>
                <p className="text-[11px] text-zinc-400 mt-0.5">
                  #{formatDisplayNumber(gameSlug, card.number, cardCount ?? undefined)}
                  {card.rarity ? ` · ${card.rarity}` : ''}
                </p>
              </div>
              <div className="pt-2 border-t border-white/5 flex items-baseline justify-between">
                <span className="text-[10px] uppercase text-zinc-500">Raw</span>
                <FormattedPrice usd={card.priceUsd} className="text-sm font-black text-emerald-400 font-mono" />
              </div>
            </div>
          </a>
        ))}
      </div>
    </div>
  );
}
