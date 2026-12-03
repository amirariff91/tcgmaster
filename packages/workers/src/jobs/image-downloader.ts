import 'dotenv/config';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dbQuery, getCardImageUrl } from '@tcgmaster/shared';

const BATCH_SIZE = 10;
const DELAY_BETWEEN_BATCHES_MS = 10_000;
const DELAY_WHEN_IDLE_MS = 60_000;
const INITIAL_RETRY_DELAY_MS = 60_000; // 1 minute on first failure
const MAX_RETRY_DELAY_MS = 24 * 60 * 60 * 1000; // 24 hour cap
const MAX_RETRY_ATTEMPTS = 5;
const MAX_TRACKED_FAILURES = 20_000;

interface FailureState {
  attempts: number;
  nextRetryAt: number;
}

/**
 * Exponential retry backoff tracker for broken external image URLs.
 * Prevents a handful of dead external URLs from permanently starving the queue.
 */
export class FailedImageTracker {
  private readonly failures = new Map<string, FailureState>();

  recordFailure(cardId: string, nowMs: number = Date.now()): FailureState {
    const prev = this.failures.get(cardId);
    const attempts = (prev?.attempts ?? 0) + 1;
    const delayMs =
      attempts >= MAX_RETRY_ATTEMPTS
        ? MAX_RETRY_DELAY_MS
        : Math.min(INITIAL_RETRY_DELAY_MS * 2 ** (attempts - 1), MAX_RETRY_DELAY_MS);
    const state: FailureState = {
      attempts,
      nextRetryAt: nowMs + delayMs,
    };
    this.failures.set(cardId, state);
    this.pruneIfNeeded(nowMs);
    return state;
  }

  recordSuccess(cardId: string): void {
    this.failures.delete(cardId);
  }

  isCoolingDown(cardId: string, nowMs: number = Date.now()): boolean {
    const state = this.failures.get(cardId);
    if (!state) return false;
    return state.nextRetryAt > nowMs;
  }

  getSkipIds(nowMs: number = Date.now()): string[] {
    const skip: string[] = [];
    for (const [cardId, state] of this.failures.entries()) {
      if (state.nextRetryAt > nowMs) {
        skip.push(cardId);
      }
    }
    return skip;
  }

  get size(): number {
    return this.failures.size;
  }

  private pruneIfNeeded(nowMs: number): void {
    if (this.failures.size <= MAX_TRACKED_FAILURES) return;
    for (const [cardId, state] of this.failures.entries()) {
      if (state.nextRetryAt <= nowMs) {
        this.failures.delete(cardId);
      }
    }
  }
}

async function run(): Promise<void> {
  const tracker = new FailedImageTracker();

  console.log('Image Downloader Worker Started');
  console.log(
    `Config: Batch Size=${BATCH_SIZE}, Delay=${DELAY_BETWEEN_BATCHES_MS}ms, MaxRetries=${MAX_RETRY_ATTEMPTS}`,
  );

  while (true) {
    try {
      const skipIds = tracker.getSkipIds();

      // Exclude currently cooling-down card IDs AND order oldest updated_at first
      // so broken external URLs can never permanently block healthy cards behind them.
      const cards = await dbQuery<{ id: string; name: string; image_url: string }>(
        `SELECT id, name, image_url
         FROM cards
         WHERE local_image_url IS NULL
           AND image_url IS NOT NULL
           AND (cardinality($2::uuid[]) = 0 OR NOT (id = ANY($2::uuid[])))
         ORDER BY updated_at ASC NULLS FIRST
         LIMIT $1`,
        [BATCH_SIZE, skipIds],
      );

      if (cards.length === 0) {
        console.log(
          `No eligible cards need image downloading (${skipIds.length} cooling down). Idle sleeping for 1m...`,
        );
        await new Promise((r) => setTimeout(r, DELAY_WHEN_IDLE_MS));
        continue;
      }

      console.log(`Processing batch of ${cards.length} cards...`);

      for (const card of cards) {
        if (!card.image_url) continue;

        try {
          console.log(`Downloading image for ${card.name} (${card.id})...`);
          const result = await getCardImageUrl(card.id, card.image_url);

          if (result.isLocal) {
            tracker.recordSuccess(card.id);
            console.log(`  OK Stored image: ${result.url}`);
          } else {
            const state = tracker.recordFailure(card.id);
            const waitMin = Math.round((state.nextRetryAt - Date.now()) / 60_000);
            console.warn(
              `  ! Failed to download (${result.error || 'unknown'}) — attempt ${state.attempts}/${MAX_RETRY_ATTEMPTS}, cooling down ${waitMin}m`,
            );
            // Bump updated_at so broken URLs rotate to the tail even across worker restarts
            await dbQuery(`UPDATE cards SET updated_at = NOW() WHERE id = $1`, [card.id]).catch(
              () => {},
            );
          }
        } catch (err: unknown) {
          const state = tracker.recordFailure(card.id);
          const message = err instanceof Error ? err.message : String(err);
          console.error(
            `  ERROR Processing ${card.name} (attempt ${state.attempts}/${MAX_RETRY_ATTEMPTS}):`,
            message,
          );
          await dbQuery(`UPDATE cards SET updated_at = NOW() WHERE id = $1`, [card.id]).catch(
            () => {},
          );
        }

        await new Promise((r) => setTimeout(r, 500));
      }

      console.log(
        `Batch complete. Waiting ${DELAY_BETWEEN_BATCHES_MS / 1000}s before next batch...`,
      );
      await new Promise((r) => setTimeout(r, DELAY_BETWEEN_BATCHES_MS));
    } catch (loopError: unknown) {
      console.error('Unexpected error in worker loop:', loopError);
      await new Promise((r) => setTimeout(r, DELAY_WHEN_IDLE_MS));
    }
  }
}

const isMain =
  Boolean(process.argv[1]) &&
  resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);

if (isMain) {
  run().catch((err) => {
    console.error('Fatal worker error:', err);
    process.exit(1);
  });
}
