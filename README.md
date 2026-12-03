# TCGMaster

Multi-TCG market price intelligence, competitive deck tracking, and collection management for **Pokémon, One Piece, Dragon Ball Fusion World, Riftbound, and Monsta Galaxy**.

## Architecture (Bun Workspaces · Coolify Self-Hosted)

```text
packages/
  shared/    # Plain Postgres 16 (pg), fail-open Valkey + LRU cache, Better Auth,
             # canonical domain invariants (CardIdentity, CanonicalGrade, PositiveUsd, CardPath),
             # search/sorting/currency/security modules, Zod v4 schemas, Cloudflare R2 helpers
  workers/   # Independent PM2 Bun scraper & cron workers (ecosystem.config.cjs),
             # /proc-based PID-reuse-safe Chrome orphan reaper, batched UNNEST writes,
             # Valkey rate-limiter, alert/Limitless crons, R2 migration scripts
apps/
  web/       # Astro 7.4 (@astrojs/node + Vite 8/Rolldown + Tailwind v4 + React 19 islands +
             # @sentry/astro + native GTM/GSC) behind Cloudflare HTML Edge Cache
db/
  migrations/ # Numbered PostgreSQL 16 migrations + atomic quarantine_and_move_history RPC
```

## Local Development

```bash
cp .env.example .env.local
PUPPETEER_SKIP_DOWNLOAD=1 bun install
bun run dev          # Astro 7 dev server on http://localhost:3000
bun run typecheck    # tsc --noEmit (shared, workers) + astro check (web)
bun run test         # Vitest unit + fast-check property-based + exhaustive state tests
bun run build        # Astro 7 standalone production build
```

## Production Deployment (Coolify)

- **Web (`Dockerfile`)**: Lean Node 22 standalone Astro 7 runner (zero Puppeteer/Chromium/Supabase). Set `DATABASE_URL`, `REDIS_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `PUBLIC_GTM_ID`, `PUBLIC_GSC_VERIFICATION`, `PUBLIC_IMAGE_CDN`, `SENTRY_DSN`, `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_PURGE_TOKEN`, `CRON_SECRET`.
- **Workers (`Dockerfile.scraper`)**: Bun + Chromium under `tini` + `pm2-runtime ecosystem.config.cjs` (capped DB pools per worker).
- **Database**: Apply `db/migrations/*.sql` against Postgres 16. Never delete directly from `price_history`; use `SELECT quarantine_and_move_history(...)`.
