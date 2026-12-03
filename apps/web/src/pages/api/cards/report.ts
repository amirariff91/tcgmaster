import type { APIRoute } from 'astro';
import {
  cardReportSchema,
  dbQuery,
  getValkeyClient,
  parsePositivePriceCents,
} from '@tcgmaster/shared';

export const POST: APIRoute = async ({ request }) => {
  // Best-effort IP rate limit (5 reports/min) via local Valkey — strictly fail-open
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'anonymous';
  const valkey = getValkeyClient();
  if (valkey) {
    try {
      const key = `ratelimit:report:${ip}`;
      const count = await valkey.incr(key);
      if (count === 1) await valkey.expire(key, 60);
      if (count > 5) {
        return Response.json(
          { error: 'Too many reports submitted. Please wait a moment before trying again.' },
          { status: 429 },
        );
      }
    } catch {
      // fail open
    }
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: 'Invalid JSON payload' }, { status: 400 });
  }

  const parsed = cardReportSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: 'Invalid report payload', details: parsed.error.issues },
      { status: 400 },
    );
  }

  const { cardId, category, expectedPrice, suggestedUrl, description } = parsed.data;
  const parsedExpectedCents =
    expectedPrice !== undefined && expectedPrice !== null && expectedPrice !== ''
      ? parsePositivePriceCents(expectedPrice)
      : null;

  if (expectedPrice !== undefined && expectedPrice !== null && expectedPrice !== '' && parsedExpectedCents === null) {
    return Response.json({ error: 'expectedPrice must be a valid positive price' }, { status: 400 });
  }

  try {
    const cardRows = await dbQuery<{
      id: string;
      headline_cents: number | null;
      headline_source: string | null;
    }>(
      `
        SELECT c.id, cpc.headline_cents, cpc.headline_source
        FROM cards c
        LEFT JOIN card_price_current cpc ON cpc.card_id = c.id
        WHERE c.id = $1
        LIMIT 1
      `,
      [cardId],
    );

    const card = cardRows[0];
    if (!card) {
      return Response.json({ error: 'Card not found' }, { status: 404 });
    }

    await dbQuery(
      `
        INSERT INTO card_accuracy_reports (
          card_id, category, expected_price_cents, suggested_url, description,
          current_price_snapshot, current_source_snapshot, status, created_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', NOW())
      `,
      [
        cardId,
        category,
        parsedExpectedCents,
        suggestedUrl || null,
        description || null,
        card.headline_cents ?? null,
        card.headline_source ?? null,
      ],
    );

    return Response.json({
      success: true,
      message: 'Thank you! Your accuracy report has been logged and queued for audit.',
    });
  } catch (error) {
    console.error('[api/cards/report] error:', error);
    return Response.json({ error: 'Failed to submit report' }, { status: 500 });
  }
};
