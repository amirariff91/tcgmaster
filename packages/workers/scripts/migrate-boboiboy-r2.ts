import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isR2Configured, putToR2, withTransaction } from '@tcgmaster/shared';

interface CliOptions {
  dryRun: boolean;
  force: boolean;
  dir?: string;
  concurrency: number;
}

interface VerifiedUpload {
  filename: string;
  slug: string;
  legacyLocalPath: string;
  r2Key: string;
  cdnUrl: string;
  status: 'uploaded' | 'already-live' | 'dry-run';
}

const IMAGE_CDN = (
  process.env.PUBLIC_IMAGE_CDN ||
  process.env.NEXT_PUBLIC_IMAGE_CDN ||
  'https://images.tcgmaster.com'
).replace(/\/+$/, '');

function parseArgs(): CliOptions {
  const dryRun = process.argv.includes('--dry-run');
  const force = process.argv.includes('--force');

  const dirIdx = process.argv.indexOf('--dir');
  const dir = dirIdx >= 0 ? process.argv[dirIdx + 1] : undefined;

  const concIdx = process.argv.indexOf('--concurrency');
  const rawConc = concIdx >= 0 ? Number.parseInt(process.argv[concIdx + 1], 10) : 8;
  const concurrency = Number.isFinite(rawConc) && rawConc > 0 && rawConc <= 32 ? rawConc : 8;

  return { dryRun, force, dir, concurrency };
}

function resolveSourceDirectory(explicitDir?: string): string {
  const candidates = explicitDir
    ? [path.resolve(process.cwd(), explicitDir)]
    : [
        path.resolve(process.cwd(), 'apps/web/public/images/cards/boboiboy'),
        path.resolve(process.cwd(), 'public/images/cards/boboiboy'),
      ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
      return candidate;
    }
  }

  throw new Error(
    `BoBoiBoy images directory not found. Checked: ${candidates.join(', ')}`,
  );
}

async function checkHttp200(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15_000);
  try {
    let res = await fetch(url, { method: 'HEAD', signal: controller.signal });
    if (res.status === 405) {
      res = await fetch(url, { method: 'GET', signal: controller.signal });
    }
    return res.status === 200;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function runPool<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;

  async function runWorker(): Promise<void> {
    while (true) {
      const current = nextIdx++;
      if (current >= items.length) return;
      results[current] = await worker(items[current], current);
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

export async function migrateBoboiboyToR2(opts: CliOptions): Promise<void> {
  const sourceDir = resolveSourceDirectory(opts.dir);
  const files = fs
    .readdirSync(sourceDir)
    .filter((name) => /\.(jpe?g)$/i.test(name))
    .sort((a, b) => a.localeCompare(b));

  console.log('========================================================================');
  console.log('BoBoiBoy Card Images -> Cloudflare R2 Migration');
  console.log(`- Source Directory: ${sourceDir}`);
  console.log(`- JPG Files Found:  ${files.length}`);
  console.log(`- Target CDN Base:  ${IMAGE_CDN}/cards/boboiboy/`);
  console.log(`- Mode:             ${opts.dryRun ? 'DRY RUN (no uploads or DB writes)' : 'LIVE'}`);
  console.log(`- Concurrency:      ${opts.concurrency}`);
  console.log('========================================================================\n');

  if (files.length === 0) {
    console.log('No JPG files found to migrate.');
    return;
  }

  if (!opts.dryRun && !isR2Configured()) {
    throw new Error(
      'R2 credentials are not configured (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY). Aborting.',
    );
  }

  const failures: Array<{ filename: string; error: string }> = [];

  const outcomes = await runPool(files, opts.concurrency, async (filename): Promise<VerifiedUpload | null> => {
    const filePath = path.join(sourceDir, filename);
    const slug = filename.replace(/\.[^.]+$/, '');
    const r2Key = `cards/boboiboy/${filename}`;
    const legacyLocalPath = `/images/cards/boboiboy/${filename}`;
    const expectedCdnUrl = `${IMAGE_CDN}/${r2Key}`;

    if (opts.dryRun) {
      return {
        filename,
        slug,
        legacyLocalPath,
        r2Key,
        cdnUrl: expectedCdnUrl,
        status: 'dry-run',
      };
    }

    try {
      // Idempotency: if already reachable at HTTP 200 on R2 CDN and not forced, skip re-upload
      if (!opts.force && (await checkHttp200(expectedCdnUrl))) {
        return {
          filename,
          slug,
          legacyLocalPath,
          r2Key,
          cdnUrl: expectedCdnUrl,
          status: 'already-live',
        };
      }

      const body = fs.readFileSync(filePath);
      const cdnUrl = await putToR2(r2Key, body, 'image/jpeg');

      // Mandatory HTTP 200 verification before any DB cutover
      const verified = await checkHttp200(cdnUrl);
      if (!verified) {
        failures.push({
          filename,
          error: `CDN verification did not return HTTP 200 for ${cdnUrl}`,
        });
        return null;
      }

      return {
        filename,
        slug,
        legacyLocalPath,
        r2Key,
        cdnUrl,
        status: 'uploaded',
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      failures.push({ filename, error: message });
      return null;
    }
  });

  const verifiedUploads = outcomes.filter((item): item is VerifiedUpload => item !== null);
  const uploadedCount = verifiedUploads.filter((u) => u.status === 'uploaded').length;
  const alreadyLiveCount = verifiedUploads.filter((u) => u.status === 'already-live').length;

  console.log(
    `Upload/Verification phase complete: verified=${verifiedUploads.length}/${files.length} (uploaded=${uploadedCount}, alreadyLive=${alreadyLiveCount}, failed=${failures.length})`,
  );

  if (failures.length > 0) {
    for (const f of failures.slice(0, 20)) {
      console.error(`  FAIL ${f.filename}: ${f.error}`);
    }
    throw new Error(
      `Aborting DB transaction because ${failures.length} image(s) failed upload or HTTP 200 verification.`,
    );
  }

  if (opts.dryRun) {
    console.log('\n[DRY RUN] Sample planned updates:');
    for (const sample of verifiedUploads.slice(0, 5)) {
      console.log(`  slug=${sample.slug} | ${sample.legacyLocalPath} -> ${sample.cdnUrl}`);
    }
    console.log(
      `[DRY RUN] Would upload ${verifiedUploads.length} JPGs and update cards.local_image_url inside a single transaction.`,
    );
    return;
  }

  // Transactional DB cutover: update cards.local_image_url atomically
  const updatedRows = await withTransaction(async (client) => {
    const payload = verifiedUploads.map((u) => ({
      slug: u.slug,
      legacy_path: u.legacyLocalPath,
      cdn_url: u.cdnUrl,
    }));

    const res = await client.query<{ id: string }>(
      `UPDATE cards c
       SET local_image_url = m.cdn_url,
           image_fetched_at = NOW(),
           updated_at = NOW()
       FROM jsonb_to_recordset($1::jsonb) AS m(
         slug text,
         legacy_path text,
         cdn_url text
       )
       WHERE (c.slug = m.slug OR c.local_image_url = m.legacy_path OR c.image_url = m.legacy_path)
         AND c.local_image_url IS DISTINCT FROM m.cdn_url
       RETURNING c.id`,
      [JSON.stringify(payload)],
    );

    return res.rowCount ?? res.rows.length;
  });

  console.log(`\nTransaction committed! Updated ${updatedRows} card row(s) to R2 CDN URLs.`);
}

const isMain =
  Boolean(process.argv[1]) &&
  path.resolve(fileURLToPath(import.meta.url)) === path.resolve(process.argv[1]);

if (isMain) {
  const opts = parseArgs();
  migrateBoboiboyToR2(opts)
    .then(() => {
      process.exit(0);
    })
    .catch((err: unknown) => {
      console.error('BoBoiBoy R2 migration failed:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}
