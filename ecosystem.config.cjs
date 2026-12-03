/**
 * PM2 Ecosystem Config — TCGMaster 24/7 Scraper & Cron Supervision
 *
 * Connection pool budget across all 13 workers:
 *   4 lockstep workers * 3  = 12 connections
 *   9 background/cron  * 2  = 18 connections
 *   Total worker cap        = 30 connections (well below Postgres max_connections = 100)
 *
 * Every worker sets `kill_timeout: 12000` (> 8s Chrome force-close deadline) to
 * guarantee clean browser teardown on PM2 restarts.
 */

const SAFE_MODE = process.env.SAFE_MODE === '1';

module.exports = {
  apps: [
    // ─────────────────────────────────────────────
    // Lockstep Set-by-Set Multi-TCG Workers (Runs Simultaneously)
    // ─────────────────────────────────────────────
    {
      name: 'worker-onepiece',
      script: 'bun',
      args: 'run packages/workers/src/jobs/run-lockstep-worker.ts --game one-piece --loop',
      env: {
        SAFE_MODE: SAFE_MODE ? '1' : '0',
        DATABASE_POOL_MAX: '3',
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 5000,
      exp_backoff_restart_delay: 5000,
      max_restarts: 50,
      min_uptime: '10s',
      log_file: './logs/worker-onepiece.log',
      error_file: './logs/worker-onepiece-error.log',
      time: true,
    },
    {
      name: 'worker-pokemon',
      script: 'bun',
      args: 'run packages/workers/src/jobs/run-lockstep-worker.ts --game pokemon --loop',
      env: {
        SAFE_MODE: SAFE_MODE ? '1' : '0',
        DATABASE_POOL_MAX: '3',
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 5000,
      exp_backoff_restart_delay: 5000,
      max_restarts: 50,
      min_uptime: '10s',
      log_file: './logs/worker-pokemon.log',
      error_file: './logs/worker-pokemon-error.log',
      time: true,
    },
    {
      name: 'worker-dbfw',
      script: 'bun',
      args: 'run packages/workers/src/jobs/run-lockstep-worker.ts --game dbfw --loop',
      env: {
        SAFE_MODE: SAFE_MODE ? '1' : '0',
        DATABASE_POOL_MAX: '3',
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 5000,
      exp_backoff_restart_delay: 5000,
      max_restarts: 50,
      min_uptime: '10s',
      log_file: './logs/worker-dbfw.log',
      error_file: './logs/worker-dbfw-error.log',
      time: true,
    },
    {
      name: 'worker-riftbound',
      script: 'bun',
      args: 'run packages/workers/src/jobs/run-lockstep-worker.ts --game riftbound --loop',
      env: {
        SAFE_MODE: SAFE_MODE ? '1' : '0',
        DATABASE_POOL_MAX: '3',
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 5000,
      exp_backoff_restart_delay: 5000,
      max_restarts: 50,
      min_uptime: '10s',
      log_file: './logs/worker-riftbound.log',
      error_file: './logs/worker-riftbound-error.log',
      time: true,
    },

    // ─────────────────────────────────────────────
    // Persist source identities before the pricers fetch by anchor
    // ─────────────────────────────────────────────
    {
      name: 'scraper-resolver',
      script: 'bun',
      args: 'run packages/workers/src/jobs/resolver.ts --source pricecharting --loop',
      env: {
        RESOLVER_SLEEP_MS: '20000',
        DATABASE_POOL_MAX: '2',
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 5000,
      exp_backoff_restart_delay: 5000,
      max_restarts: 50,
      min_uptime: '10s',
      log_file: './logs/scraper-resolver.log',
      error_file: './logs/scraper-resolver-error.log',
      time: true,
    },

    // ─────────────────────────────────────────────
    // Vision Artist Extractor (Ollama Cloud)
    // ─────────────────────────────────────────────
    {
      name: 'artist-vision',
      script: 'bun',
      args: 'run packages/workers/src/jobs/extract-artists.ts',
      env: {
        SAFE_MODE: SAFE_MODE ? '1' : '0',
        DATABASE_POOL_MAX: '2',
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 10000,
      max_restarts: 30,
      min_uptime: '10s',
      log_file: './logs/artist-vision.log',
      error_file: './logs/artist-vision-error.log',
      time: true,
    },

    // ─────────────────────────────────────────────
    // Variant Mapper (Ollama Cloud)
    // ─────────────────────────────────────────────
    {
      name: 'variant-mapper',
      script: 'bun',
      args: 'run packages/workers/src/jobs/generate-variant-mapping.ts',
      env: {
        SAFE_MODE: SAFE_MODE ? '1' : '0',
        DATABASE_POOL_MAX: '2',
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 10000,
      max_restarts: 30,
      min_uptime: '10s',
      log_file: './logs/variant-mapper.log',
      error_file: './logs/variant-mapper-error.log',
      time: true,
    },

    // ─────────────────────────────────────────────
    // Image Downloader — Background Worker (with exponential failure backoff)
    // ─────────────────────────────────────────────
    {
      name: 'image-downloader',
      script: 'bun',
      args: 'run packages/workers/src/jobs/image-downloader.ts',
      env: {
        SAFE_MODE: SAFE_MODE ? '1' : '0',
        DATABASE_POOL_MAX: '2',
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 5000,
      max_restarts: 50,
      min_uptime: '10s',
      log_file: './logs/image-downloader.log',
      error_file: './logs/image-downloader-error.log',
      time: true,
    },

    // ─────────────────────────────────────────────
    // Snkrdunk Historical Price Backfill Worker
    // ─────────────────────────────────────────────
    {
      name: 'historical-snkrdunk',
      script: 'bun',
      args: 'run packages/workers/src/jobs/historical-snkrdunk-worker.ts',
      env: {
        SAFE_MODE: SAFE_MODE ? '1' : '0',
        DATABASE_POOL_MAX: '2',
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 5000,
      max_restarts: 50,
      min_uptime: '10s',
      log_file: './logs/historical-snkrdunk.log',
      error_file: './logs/historical-snkrdunk-error.log',
      time: true,
    },

    // ─────────────────────────────────────────────
    // PriceCharting Historical Price Backfill Worker
    // ─────────────────────────────────────────────
    {
      name: 'historical-pc',
      script: 'bun',
      args: 'run packages/workers/src/jobs/historical-pc-worker.ts',
      env: {
        SAFE_MODE: SAFE_MODE ? '1' : '0',
        DATABASE_POOL_MAX: '2',
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 5000,
      max_restarts: 50,
      min_uptime: '10s',
      log_file: './logs/historical-pc.log',
      error_file: './logs/historical-pc-error.log',
      time: true,
    },

    // ─────────────────────────────────────────────
    // Population Scrapers (PSA, BGS, CGC, TAG)
    // ─────────────────────────────────────────────
    {
      name: 'pop-scraper-master',
      script: 'bun',
      args: 'run packages/workers/src/jobs/pop/master.ts',
      env: {
        DATABASE_POOL_MAX: '2',
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 15000,
      exp_backoff_restart_delay: 5000,
      max_restarts: 50,
      min_uptime: '30s',
      max_memory_restart: '1000M',
      log_file: './logs/pop-scraper-master.log',
      error_file: './logs/pop-scraper-master-error.log',
      time: true,
    },

    // ─────────────────────────────────────────────
    // Migrated Scheduled Cron Jobs (Zero Inngest)
    // ─────────────────────────────────────────────
    {
      name: 'cron-check-alerts',
      script: 'bun',
      args: 'run packages/workers/src/jobs/check-alerts-cron.ts',
      env: {
        DATABASE_POOL_MAX: '2',
        ALERTS_CRON_INTERVAL_MS: '14400000', // 4 hours
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 10000,
      max_restarts: 30,
      min_uptime: '10s',
      log_file: './logs/cron-check-alerts.log',
      error_file: './logs/cron-check-alerts-error.log',
      time: true,
    },
    {
      name: 'cron-sync-limitless',
      script: 'bun',
      args: 'run packages/workers/src/jobs/sync-limitless-cron.ts',
      env: {
        DATABASE_POOL_MAX: '2',
        LIMITLESS_CRON_INTERVAL_MS: '43200000', // 12 hours
      },
      watch: false,
      autorestart: true,
      kill_timeout: 12000,
      restart_delay: 10000,
      max_restarts: 30,
      min_uptime: '10s',
      log_file: './logs/cron-sync-limitless.log',
      error_file: './logs/cron-sync-limitless-error.log',
      time: true,
    },
  ],
};
