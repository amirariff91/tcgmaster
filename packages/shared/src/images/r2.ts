import { AwsClient } from 'aws4fetch';

const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID;
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID;
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY;
const R2_BUCKET = process.env.R2_BUCKET || 'tcgmaster-card-images';
const IMAGE_CDN = (
  process.env.PUBLIC_IMAGE_CDN ||
  process.env.NEXT_PUBLIC_IMAGE_CDN ||
  'https://images.tcgmaster.com'
).replace(/\/+$/, '');

const CARD_IMAGE_CACHE_CONTROL = 'public, max-age=2592000, s-maxage=31536000';
const SAFE_KEY_RE = /^[A-Za-z0-9._/-]+$/;

function r2BucketEndpoint(): string {
  return `https://${process.env.R2_ACCOUNT_ID || R2_ACCOUNT_ID}.r2.cloudflarestorage.com/${process.env.R2_BUCKET || R2_BUCKET}`;
}

export function isR2Configured(): boolean {
  return Boolean(
    (process.env.R2_ACCOUNT_ID || R2_ACCOUNT_ID) &&
    (process.env.R2_ACCESS_KEY_ID || R2_ACCESS_KEY_ID) &&
    (process.env.R2_SECRET_ACCESS_KEY || R2_SECRET_ACCESS_KEY),
  );
}

let _client: AwsClient | null = null;
function client(): AwsClient {
  if (!_client) {
    _client = new AwsClient({
      accessKeyId: (process.env.R2_ACCESS_KEY_ID || R2_ACCESS_KEY_ID)!,
      secretAccessKey: (process.env.R2_SECRET_ACCESS_KEY || R2_SECRET_ACCESS_KEY)!,
      service: 's3',
      region: 'auto',
    });
  }
  return _client;
}

type Body = ArrayBuffer | Uint8Array | Buffer | Blob;

export async function putToR2(key: string, body: Body, contentType: string): Promise<string> {
  if (!isR2Configured()) throw new Error('R2 PUT: R2 is not configured');
  if (!SAFE_KEY_RE.test(key) || key.includes('..') || key.startsWith('/')) {
    throw new Error(`R2 putToR2: unsafe object key ${JSON.stringify(key)}`);
  }
  const endpoint = `${r2BucketEndpoint()}/${key}`;
  const payload = body instanceof Blob ? new Uint8Array(await body.arrayBuffer()) : body;
  const res = await client().fetch(endpoint, {
    method: 'PUT',
    body: payload as BodyInit,
    headers: { 'Content-Type': contentType, 'Cache-Control': CARD_IMAGE_CACHE_CONTROL },
  });
  if (!res.ok) throw new Error(`R2 PUT ${key} failed: ${res.status}`);
  return `${IMAGE_CDN}/${key}`;
}

export async function storeCardImage(opts: {
  key: string;
  body: Body;
  contentType: string;
}): Promise<string> {
  return putToR2(opts.key, opts.body, opts.contentType);
}
