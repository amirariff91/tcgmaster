# syntax=docker/dockerfile:1
# Lean Astro 7.4 Web Container (zero Puppeteer, zero Chromium, zero Supabase, zero devDeps)

FROM oven/bun:1.4-slim AS builder
WORKDIR /app

ENV PUPPETEER_SKIP_DOWNLOAD=1
ENV ASTRO_BUILD=1

COPY package.json bun.lock tsconfig.base.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/workers/package.json ./packages/workers/
COPY apps/web/package.json ./apps/web/

RUN bun install --frozen-lockfile

COPY packages/shared ./packages/shared
COPY apps/web ./apps/web

ARG PUBLIC_IMAGE_CDN
ARG PUBLIC_GTM_ID
ARG PUBLIC_GSC_VERIFICATION
ARG SENTRY_DSN
ENV PUBLIC_IMAGE_CDN=$PUBLIC_IMAGE_CDN
ENV PUBLIC_GTM_ID=$PUBLIC_GTM_ID
ENV PUBLIC_GSC_VERIFICATION=$PUBLIC_GSC_VERIFICATION
ENV SENTRY_DSN=$SENTRY_DSN

RUN bun --filter @tcgmaster/web build

# Prune dev/worker dependencies for production runtime
FROM oven/bun:1.4-slim AS prod-deps
WORKDIR /app
ENV PUPPETEER_SKIP_DOWNLOAD=1
COPY package.json bun.lock ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/web/package.json ./apps/web/
# Exclude packages/workers so Puppeteer/Chromium/cheerio are never installed in web runner
RUN bun -e '
  const p = JSON.parse(await Bun.file("package.json").text());
  p.workspaces = ["packages/shared", "apps/web"];
  await Bun.write("package.json", JSON.stringify(p, null, 2));
' && bun install --production

FROM node:22-slim AS runner
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=3000

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=builder /app/packages/shared ./packages/shared
COPY --from=builder /app/apps/web/dist ./apps/web/dist
COPY --from=builder /app/apps/web/package.json ./apps/web/package.json

EXPOSE 3000

CMD ["node", "apps/web/dist/server/entry.mjs"]
