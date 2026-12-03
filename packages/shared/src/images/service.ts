import { dbQuery } from '../db/client';
import { storeCardImage } from './r2';

export interface ImageResult {
  url: string;
  isLocal: boolean;
  error?: string;
}

export async function getCardImageUrl(
  cardId: string,
  sourceUrl: string,
  options?: { forceDownload?: boolean },
): Promise<ImageResult> {
  if (!options?.forceDownload) {
    const cardRows = await dbQuery<{ local_image_url: string | null }>(
      `SELECT local_image_url FROM cards WHERE id = $1 LIMIT 1`,
      [cardId],
    );
    if (cardRows[0]?.local_image_url) {
      return { url: cardRows[0].local_image_url, isLocal: true };
    }
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15_000);
    let response: Response;
    try {
      response = await fetch(sourceUrl, { signal: controller.signal });
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}`);
    }

    const contentType = response.headers.get('content-type') || 'image/png';
    const extension = contentType.includes('jpeg') || contentType.includes('jpg')
      ? 'jpg'
      : contentType.includes('webp')
        ? 'webp'
        : 'png';
    const body = new Uint8Array(await response.arrayBuffer());
    const localUrl = await storeCardImage({
      key: `cards/${cardId}.${extension}`,
      body,
      contentType,
    });

    await dbQuery(
      `UPDATE cards SET local_image_url = $1, image_fetched_at = $2 WHERE id = $3`,
      [localUrl, new Date().toISOString(), cardId],
    );

    return { url: localUrl, isLocal: true };
  } catch (error) {
    return {
      url: sourceUrl,
      isLocal: false,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}
