import 'dotenv/config';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkAllAlerts } from '@tcgmaster/shared';

const DEFAULT_INTERVAL_MS = 4 * 60 * 60 * 1000; // 4 hours

function getIntervalMs(): number {
  const configured = Number(process.env.ALERTS_CRON_INTERVAL_MS);
  if (Number.isFinite(configured) && configured >= 60_000) {
    return configured;
  }
  return DEFAULT_INTERVAL_MS;
}

export async function runAlertsCheckOnce(): Promise<{
  checked: number;
  triggered: number;
  errors: string[];
}> {
  const startedAt = Date.now();
  const result = await checkAllAlerts();
  const elapsedMs = Date.now() - startedAt;

  console.log(
    `[cron-check-alerts] Completed in ${elapsedMs}ms: checked=${result.checked}, triggered=${result.triggered}, errors=${result.errors.length}`,
  );
  if (result.errors.length > 0) {
    for (const err of result.errors.slice(0, 10)) {
      console.error(`[cron-check-alerts] error: ${err}`);
    }
  }
  return result;
}

async function main(): Promise<void> {
  const runOnce = process.argv.includes('--once');
  const intervalMs = getIntervalMs();
  let stopped = false;

  const stop = () => {
    stopped = true;
    process.exit(0);
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);

  console.log(
    `[cron-check-alerts] Starting price alerts worker (interval=${Math.round(intervalMs / 60_000)}m, once=${runOnce})`,
  );

  while (!stopped) {
    try {
      await runAlertsCheckOnce();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('[cron-check-alerts] Unexpected error:', message);
    }

    if (runOnce || stopped) break;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isMain) {
  main().catch((err) => {
    console.error('[cron-check-alerts] Fatal error:', err);
    process.exit(1);
  });
}
