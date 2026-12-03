/**
 * Artists service — single-query SQL aggregation (eliminating per-game N+1 loops
 * and double 37k-row `SELECT DISTINCT artist` table scans).
 */

import { CACHE_KEYS, CACHE_TTL, cachedFetch } from '../cache/valkey';
import { dbQuery } from '../db/client';
import artistProfilesJson from './artist-profiles.json';

export interface ArtistProfile {
  name: string;
  slug: string;
  japaneseName?: string;
  role?: string;
  country?: string;
  birth?: string;
  bio: string;
  notableWorks?: string[];
  games?: string[];
  photoUrl?: string;
}

export interface ArtistSummary {
  artist: string;
  slug: string;
  cardCount: number;
  gameSlug: string;
  gameName: string;
  role?: string;
  japaneseName?: string;
  country?: string;
  photoUrl?: string;
}

export interface ArtistCardItem {
  id: string;
  name: string;
  slug: string;
  number: string;
  rarity: string | null;
  imageUrl: string | null;
  setName: string;
  setSlug: string;
  gameSlug: string;
  gameName: string;
  priceUsd: number | null;
}

const curatedProfiles = artistProfilesJson as Record<string, Partial<ArtistProfile>>;

export function slugifyArtist(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
}

/**
 * Single SQL window-function query returning top 36 artists per active game
 * (replaces N+1 sequential per-game queries).
 */
export async function getTopArtistsByGame(): Promise<Record<string, ArtistSummary[]>> {
  return cachedFetch(CACHE_KEYS.artistsHub(), CACHE_TTL.artists, async () => {
    const rows = await dbQuery<{
      game_slug: string;
      game_name: string;
      artist: string;
      card_count: number;
      db_role: string | null;
      db_japanese_name: string | null;
      db_country: string | null;
      db_avatar_url: string | null;
    }>(`
      WITH ranked AS (
        SELECT
          g.slug AS game_slug,
          g.name AS game_name,
          c.artist,
          COUNT(*)::int AS card_count,
          ROW_NUMBER() OVER (PARTITION BY g.id ORDER BY COUNT(*) DESC, c.artist ASC) AS rn
        FROM cards c
        JOIN sets s ON s.id = c.set_id
        JOIN games g ON g.id = s.game_id
        WHERE g.is_active = true
          AND c.artist IS NOT NULL
          AND c.artist != ''
          AND c.artist != 'Unknown'
        GROUP BY g.id, g.slug, g.name, c.artist
        HAVING COUNT(*) >= 2
      )
      SELECT
        r.game_slug,
        r.game_name,
        r.artist,
        r.card_count,
        ap.role AS db_role,
        ap.japanese_name AS db_japanese_name,
        ap.country AS db_country,
        ap.avatar_url AS db_avatar_url
      FROM ranked r
      LEFT JOIN artist_profiles ap
        ON ap.slug = regexp_replace(lower(trim(r.artist)), '[^a-z0-9]+', '-', 'g')
      WHERE r.rn <= 36
      ORDER BY r.game_name ASC, r.card_count DESC
    `);

    const results: Record<string, ArtistSummary[]> = {};
    for (const row of rows) {
      const slug = slugifyArtist(row.artist);
      const curated = curatedProfiles[slug];
      if (!results[row.game_slug]) results[row.game_slug] = [];
      results[row.game_slug].push({
        artist: row.artist,
        slug,
        cardCount: row.card_count,
        gameSlug: row.game_slug,
        gameName: row.game_name,
        role: row.db_role || curated?.role,
        japaneseName: row.db_japanese_name || curated?.japaneseName,
        country: row.db_country || curated?.country || 'Japan',
        photoUrl: row.db_avatar_url || curated?.photoUrl,
      });
    }
    return results;
  });
}

export async function resolveArtistFromSlug(slug: string): Promise<string | null> {
  const curated = curatedProfiles[slug];
  if (curated?.name) return curated.name;

  return cachedFetch(`artist:slug:${slug}`, CACHE_TTL.artists, async () => {
    // 1. Fast indexed lookup on artist_profiles
    const profileRows = await dbQuery<{ display_name: string }>(
      `SELECT display_name FROM artist_profiles WHERE slug = $1 LIMIT 1`,
      [slug],
    );
    if (profileRows[0]?.display_name) return profileRows[0].display_name;

    // 2. Indexed case-insensitive search using spaced candidate
    const spaced = slug.replace(/-/g, '%');
    const candidateRows = await dbQuery<{ artist: string }>(
      `
        SELECT DISTINCT artist
        FROM cards
        WHERE artist IS NOT NULL AND artist != '' AND artist != 'Unknown'
          AND artist ILIKE $1
        LIMIT 50
      `,
      [`%${spaced}%`],
    );
    for (const row of candidateRows) {
      if (slugifyArtist(row.artist) === slug) return row.artist;
    }
    return null;
  });
}

export async function getArtistProfile(artistName: string, slug: string): Promise<ArtistProfile> {
  return cachedFetch(`artist:profile:${slug}`, CACHE_TTL.artists, async () => {
    try {
      const rows = await dbQuery<{
        display_name: string;
        japanese_name: string | null;
        role: string | null;
        country: string | null;
        birth_year: string | null;
        bio: string | null;
        avatar_url: string | null;
        notable_works: string[] | null;
        games_illustrated: string[] | null;
      }>(
        `
          SELECT display_name, japanese_name, role, country, birth_year, bio, avatar_url, notable_works, games_illustrated
          FROM artist_profiles
          WHERE slug = $1
          LIMIT 1
        `,
        [slug],
      );

      const p = rows[0];
      if (p && p.bio) {
        return {
          name: p.display_name || artistName,
          slug,
          japaneseName: p.japanese_name || undefined,
          role: p.role || undefined,
          country: p.country || 'Japan',
          birth: p.birth_year || undefined,
          bio: p.bio,
          photoUrl: p.avatar_url || undefined,
          notableWorks: p.notable_works || undefined,
          games: p.games_illustrated || undefined,
        };
      }
    } catch {
      // fall through
    }

    const curated = curatedProfiles[slug];
    if (curated && curated.bio) {
      return {
        name: curated.name || artistName,
        slug,
        japaneseName: curated.japaneseName,
        role: curated.role,
        country: curated.country,
        birth: curated.birth,
        bio: curated.bio,
        notableWorks: curated.notableWorks,
        games: curated.games,
        photoUrl: curated.photoUrl,
      };
    }

    return {
      name: artistName,
      slug,
      role: 'Trading Card Game Illustrator',
      bio: `${artistName} is a commercial illustrator whose artwork is featured across official Trading Card Game card releases.`,
    };
  });
}

export async function getCardsByArtist(artistName: string): Promise<ArtistCardItem[]> {
  const rows = await dbQuery<{
    id: string;
    name: string;
    slug: string;
    number: string;
    rarity: string | null;
    image_url: string | null;
    local_image_url: string | null;
    set_name: string;
    set_slug: string;
    game_slug: string;
    game_name: string;
    headline_cents: number | null;
  }>(
    `
      SELECT c.id, c.name, c.slug, c.number, c.rarity, c.image_url, c.local_image_url,
             s.name AS set_name, s.slug AS set_slug,
             g.slug AS game_slug, g.name AS game_name,
             cpc.headline_cents
      FROM cards c
      JOIN sets s ON s.id = c.set_id
      JOIN games g ON g.id = s.game_id
      LEFT JOIN card_price_current cpc ON cpc.card_id = c.id
      WHERE c.artist = $1 OR c.artist ILIKE $1
      ORDER BY cpc.headline_cents DESC NULLS LAST, c.name ASC
    `,
    [artistName],
  );

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    slug: r.slug,
    number: r.number,
    rarity: r.rarity,
    imageUrl: r.local_image_url || r.image_url,
    setName: r.set_name,
    setSlug: r.set_slug,
    gameSlug: r.game_slug,
    gameName: r.game_name,
    priceUsd: r.headline_cents != null && r.headline_cents > 0 ? r.headline_cents / 100 : null,
  }));
}
