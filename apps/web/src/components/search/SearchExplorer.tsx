import * as React from 'react';
import { Search, SlidersHorizontal } from 'lucide-react';
import { cdnImageUrl, formatDisplayNumber } from '@tcgmaster/shared/client';
import { FormattedPrice } from '../ui/FormattedPrice';
import { trackCardClicked, trackSearchPerformed } from '../../lib/analytics';

export interface SearchCardItem {
  id: string;
  name: string;
  slug: string;
  path: string;
  game: string;
  setName: string;
  setSlug: string;
  number: string;
  rarity: string | null;
  imageUrl: string | null;
  marketPrice: number | null;
  psa10Price?: number | null;
}

interface SearchExplorerProps {
  initialQuery: string;
  initialGame: string;
  initialLang: string;
  initialSort: string;
  initialResults: SearchCardItem[];
  initialTotalCount: number;
  initialHasMore: boolean;
}

const GAMES = [
  { slug: 'all', label: 'All Games' },
  { slug: 'one-piece', label: 'One Piece' },
  { slug: 'pokemon', label: 'Pokémon' },
  { slug: 'dbfw', label: 'Dragon Ball FW' },
  { slug: 'riftbound', label: 'Riftbound' },
  { slug: 'boboiboy', label: 'Monsta Galaxy' },
];

export function SearchExplorer({
  initialQuery,
  initialGame,
  initialLang,
  initialSort,
  initialResults,
  initialTotalCount,
  initialHasMore,
}: SearchExplorerProps) {
  const [query, setQuery] = React.useState(initialQuery);
  const [game, setGame] = React.useState(initialGame);
  const [lang, setLang] = React.useState(initialLang);
  const [sort, setSort] = React.useState(initialSort);
  const [results, setResults] = React.useState<SearchCardItem[]>(initialResults);
  const [totalCount, setTotalCount] = React.useState(initialTotalCount);
  const [page, setPage] = React.useState(1);
  const [hasMore, setHasMore] = React.useState(initialHasMore);
  const [loading, setLoading] = React.useState(false);

  const fetchResults = React.useCallback(
    async (opts: { q: string; game: string; lang: string; sort: string; page: number; append: boolean }) => {
      setLoading(true);
      try {
        const params = new URLSearchParams();
        if (opts.q.trim()) params.set('q', opts.q.trim());
        if (opts.game && opts.game !== 'all') params.set('game', opts.game);
        if (opts.lang && opts.lang !== 'all') params.set('lang', opts.lang);
        if (opts.sort && opts.sort !== 'relevance') params.set('sort', opts.sort);
        params.set('page', String(opts.page));
        params.set('pageSize', '24');

        const url = `/search${params.toString() ? `?${params.toString()}` : ''}`;
        if (!opts.append) window.history.replaceState(null, '', url);

        const res = await fetch(`/api/search?${params.toString()}`);
        if (!res.ok) return;
        const json = await res.json();
        const mapped: SearchCardItem[] = (json.results || []).map((r: Record<string, unknown>) => ({
          id: String(r.id),
          name: String(r.name),
          slug: String(r.cardSlug || r.slug),
          path: String(r.slug),
          game: String(r.game),
          setName: String(r.setName || ''),
          setSlug: String(r.setSlug || ''),
          number: String(r.number || ''),
          rarity: (r.rarity as string | null) ?? null,
          imageUrl: (r.image_url as string | null) ?? null,
          marketPrice: typeof r.price === 'number' ? r.price : null,
          psa10Price: typeof r.psa10_price === 'number' ? r.psa10_price : null,
        }));

        setResults((prev) => (opts.append ? [...prev, ...mapped] : mapped));
        setTotalCount(json.pagination?.totalCount ?? mapped.length);
        setHasMore(Boolean(json.pagination?.hasMore));
        setPage(opts.page);
        if (!opts.append && opts.q.trim()) {
          trackSearchPerformed(opts.q.trim(), json.pagination?.totalCount);
        }
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    fetchResults({ q: query, game, lang, sort, page: 1, append: false });
  };

  return (
    <div className="space-y-6">
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-zinc-400 absolute left-4 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search card name, code (OP05-119, 151/165), rarity..."
              className="w-full rounded-2xl border border-white/15 bg-white/5 pl-11 pr-4 py-3 text-sm text-white placeholder:text-zinc-500 focus:border-orange-500 focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={loading}
            className="rounded-2xl bg-gradient-to-r from-orange-500 to-amber-500 px-6 py-3 text-sm font-bold text-white hover:from-orange-400 hover:to-amber-400 disabled:opacity-50"
          >
            Search
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <span className="inline-flex items-center gap-1 text-zinc-500 font-semibold">
            <SlidersHorizontal className="w-3.5 h-3.5" /> Filters:
          </span>
          {GAMES.map((g) => (
            <button
              key={g.slug}
              type="button"
              onClick={() => {
                setGame(g.slug);
                fetchResults({ q: query, game: g.slug, lang, sort, page: 1, append: false });
              }}
              className={`px-3 py-1.5 rounded-full border font-semibold transition-all ${
                game === g.slug
                  ? 'bg-orange-500 text-white border-orange-400'
                  : 'bg-white/5 text-zinc-300 border-white/10 hover:bg-white/10'
              }`}
            >
              {g.label}
            </button>
          ))}

          <select
            aria-label="Language filter"
            value={lang}
            onChange={(e) => {
              const next = e.target.value;
              setLang(next);
              fetchResults({ q: query, game, lang: next, sort, page: 1, append: false });
            }}
            className="ml-auto rounded-xl border border-white/10 bg-[#0b1329] px-3 py-1.5 text-xs text-zinc-200"
          >
            <option value="all">All Languages</option>
            <option value="en">English</option>
            <option value="ja">Japanese</option>
          </select>

          <select
            aria-label="Sort order"
            value={sort}
            onChange={(e) => {
              const next = e.target.value;
              setSort(next);
              fetchResults({ q: query, game, lang, sort: next, page: 1, append: false });
            }}
            className="rounded-xl border border-white/10 bg-[#0b1329] px-3 py-1.5 text-xs text-zinc-200"
          >
            <option value="relevance">Relevance</option>
            <option value="price-desc">Price: High to Low</option>
            <option value="price-asc">Price: Low to High</option>
            <option value="recent">Recently Updated</option>
            <option value="name-asc">Name A–Z</option>
          </select>
        </div>
      </form>

      <div className="flex items-center justify-between text-xs text-zinc-400">
        <span>
          Showing <strong className="text-white">{results.length}</strong> of{' '}
          <strong className="text-white">{totalCount.toLocaleString()}</strong> cards
        </span>
        {loading && <span className="text-orange-400">Updating...</span>}
      </div>

      {results.length === 0 ? (
        <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-12 text-center text-zinc-400">
          No matching cards found. Try a card name, set number (e.g. OP05-119), or clear filters.
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
          {results.map((card) => (
            <a
              key={card.id}
              href={`/${card.path}`}
              onClick={() => trackCardClicked({ id: card.id, name: card.name, game: card.game, set: card.setSlug })}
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
                  <p className="text-xs font-bold text-white line-clamp-2 group-hover:text-orange-300 transition-colors">
                    {card.name}
                  </p>
                  <p className="text-[11px] text-zinc-400 truncate mt-0.5">
                    {card.setName} &middot; #{formatDisplayNumber(card.game, card.number)}
                  </p>
                </div>
                <div className="pt-2 flex items-baseline justify-between border-t border-white/5">
                  <span className="text-[10px] uppercase text-zinc-500 font-semibold">Raw</span>
                  <FormattedPrice
                    usd={card.marketPrice}
                    className="text-sm font-black text-emerald-400 font-mono"
                    fallback="—"
                  />
                </div>
              </div>
            </a>
          ))}
        </div>
      )}

      {hasMore && (
        <div className="pt-4 text-center">
          <button
            type="button"
            disabled={loading}
            onClick={() => fetchResults({ q: query, game, lang, sort, page: page + 1, append: true })}
            className="rounded-full border border-orange-500/40 bg-orange-500/10 hover:bg-orange-500/20 px-8 py-3 text-sm font-bold text-orange-300 disabled:opacity-50"
          >
            {loading ? 'Loading...' : 'Load More Cards'}
          </button>
        </div>
      )}
    </div>
  );
}
