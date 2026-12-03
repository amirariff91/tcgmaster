# TCGMaster Agent Guide

## Architecture (Self-Hosted Coolify)
- **Monorepo (Bun workspaces)**:
  - `packages/shared` — Postgres 16 (`pg`), Valkey (`ioredis`, fail-open), canonical domain invariants (`CardIdentity`, `CanonicalGrade`, `PositiveUsd`, `CardPath`), pricing/search/sorting/security modules, Zod schemas, Cloudflare R2 helpers.
  - `packages/workers` — Independent PM2 Bun scraper/cron workers (`ecosystem.config.cjs`) with capped DB pools and `/proc`-based Chrome orphan reaper.
  - `apps/web` — Astro 7.4 (`@astrojs/node` + React 19 islands + Tailwind v4 + Better Auth + `@sentry/astro` + GTM) deployed on Coolify (`miccy-nano`) behind Cloudflare HTML Edge Cache.
- **Database**: Plain Postgres 16 (`db/migrations/`), not Supabase. Check `.env.example` for configuration.

## Data Preservation Policy
- **NO DELETE DATA**: Never delete rows directly from `price_history`. Always call the atomic Postgres RPC `quarantine_and_move_history(card_id, source, reason, notes)` (which moves rows into `price_quarantine` inside one transaction and scrubs `card_price_current`).

## Verification
- Run `bun run typecheck`, `bun run test`, and `bun run build`.
- Only launch browser subagents when the user explicitly requests screenshots or visual verification.
