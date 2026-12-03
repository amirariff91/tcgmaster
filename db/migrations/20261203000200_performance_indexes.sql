-- Migration: Missing performance indexes for search, catalog, card detail, artists, and set sorting.
-- Uses CREATE INDEX CONCURRENTLY so production Postgres remains online during cutover.
-- Run outside an explicit transaction block (`psql -f db/migrations/20261203000200_performance_indexes.sql`).

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Search & autocomplete trigram indexes (cards.number previously had ZERO index!)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cards_number_trgm
  ON cards USING gin (number gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cards_name_trgm
  ON cards USING gin (name gin_trgm_ops);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_sets_name_trgm
  ON sets USING gin (name gin_trgm_ops);

-- (Headline ranking is already served by prod's existing idx_cpc_headline (headline_cents DESC NULLS LAST);
--  a duplicate index here would only add write amplification.)

-- Card detail & 24h delta composite index (replaces separate single-column scans)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_price_history_card_recorded
  ON price_history (card_id, recorded_at DESC);

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_price_history_card_source_grade_recorded
  ON price_history (card_id, source, grade, recorded_at DESC);

-- Artists & rarity & related-cards indexes
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cards_artist
  ON cards (artist)
  WHERE artist IS NOT NULL AND artist <> '' AND artist <> 'Unknown';

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cards_rarity
  ON cards (rarity)
  WHERE rarity IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cards_set_ttl
  ON cards (set_id, price_cache_ttl DESC NULLS LAST);

-- Fast language filter expression index (fixes leading-wildcard `slug LIKE '%-ja'` seq scans)
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_cards_is_ja
  ON cards ((slug LIKE '%-ja'));
