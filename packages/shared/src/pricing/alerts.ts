/**
 * Price Alerts Service (plain Postgres, zero Supabase types).
 * Fixes:
 *  - Selects `pa.trigger_count` and uses atomic SQL `COALESCE(trigger_count, 0) + 1`.
 *  - Guards `baseline_price > 0` and finite prices to prevent division-by-zero `+Infinity%`.
 *  - Exposes pure `evaluateAlertTrigger` for property-based testing.
 */

import { dbQuery } from '../db/client';
import type { PriceAlertRecord } from '../domain/types';
import { lookupGraded, normalizeGrade } from './grades';

export interface TriggeredAlert {
  alertId: string;
  userId: string;
  cardId: string;
  cardName: string;
  setName: string;
  grade: string;
  previousPrice: number;
  currentPrice: number;
  percentChange: number;
  direction: 'up' | 'down';
  deliveryMethod: 'email' | 'push' | 'both';
}

export interface AlertEvaluationInput {
  baselinePrice: number | null;
  currentPrice: number | null;
  thresholdPercent: number;
  direction: 'up' | 'down' | 'both';
}

export interface AlertEvaluationResult {
  triggered: boolean;
  percentChange: number | null;
  moveDirection: 'up' | 'down' | null;
}

export function evaluateAlertTrigger(input: AlertEvaluationInput): AlertEvaluationResult {
  const { baselinePrice, currentPrice, thresholdPercent, direction } = input;
  if (
    baselinePrice === null ||
    currentPrice === null ||
    !Number.isFinite(baselinePrice) ||
    !Number.isFinite(currentPrice) ||
    !Number.isFinite(thresholdPercent) ||
    baselinePrice <= 0 ||
    currentPrice <= 0 ||
    thresholdPercent <= 0
  ) {
    return { triggered: false, percentChange: null, moveDirection: null };
  }

  const percentChange = ((currentPrice - baselinePrice) / baselinePrice) * 100;
  if (!Number.isFinite(percentChange)) {
    return { triggered: false, percentChange: null, moveDirection: null };
  }

  const absChange = Math.abs(percentChange);
  const thresholdMet = absChange >= thresholdPercent;
  const moveDirection: 'up' | 'down' | null =
    percentChange > 0 ? 'up' : percentChange < 0 ? 'down' : null;

  const directionMatch =
    moveDirection !== null &&
    (direction === 'both' || direction === moveDirection);

  return {
    triggered: thresholdMet && directionMatch,
    percentChange,
    moveDirection,
  };
}

interface AlertCheckRow {
  id: string;
  user_id: string;
  card_id: string;
  grade: string;
  threshold_percent: number;
  direction: 'up' | 'down' | 'both';
  baseline_price: number | null;
  delivery_method: 'email' | 'push' | 'both';
  trigger_count: number;
  card_name: string;
  set_name: string;
  headline_cents: number | null;
  graded_prices: Record<string, { average?: number | null }> | null;
}

interface CurrentPriceRow {
  headline_cents: number | null;
  graded_prices: Record<string, { average?: number | null }> | null;
}

interface UserAlertRow extends PriceAlertRecord {
  card_name: string;
  card_image_url: string | null;
  card_local_image_url: string | null;
  set_name: string;
  headline_cents: number | null;
}

/**
 * Single joined query for all active alerts + current prices (eliminates N+1 per-alert query).
 */
export async function checkAllAlerts(): Promise<{
  checked: number;
  triggered: number;
  errors: string[];
}> {
  const errors: string[] = [];
  let checked = 0;
  let triggered = 0;

  try {
    const alerts = await dbQuery<AlertCheckRow>(`
      SELECT
        pa.id,
        pa.user_id,
        pa.card_id,
        pa.grade,
        pa.threshold_percent::float8 AS threshold_percent,
        pa.direction,
        pa.baseline_price::float8 AS baseline_price,
        pa.delivery_method,
        COALESCE(pa.trigger_count, 0) AS trigger_count,
        c.name AS card_name,
        s.name AS set_name,
        cpc.headline_cents,
        cpc.graded_prices
      FROM price_alerts pa
      JOIN cards c ON c.id = pa.card_id
      JOIN sets s ON s.id = c.set_id
      LEFT JOIN card_price_current cpc ON cpc.card_id = pa.card_id
      WHERE pa.is_active = true
    `);

    for (const alert of alerts) {
      try {
        checked++;
        const grade = normalizeGrade(alert.grade);
        const currentPrice =
          grade === 'raw'
            ? alert.headline_cents !== null && alert.headline_cents > 0
              ? alert.headline_cents / 100
              : null
            : lookupGraded(alert.graded_prices, grade)?.average ?? null;

        const evaluation = evaluateAlertTrigger({
          baselinePrice: alert.baseline_price,
          currentPrice,
          thresholdPercent: alert.threshold_percent,
          direction: alert.direction,
        });

        if (!evaluation.triggered || evaluation.percentChange === null || evaluation.moveDirection === null || currentPrice === null || alert.baseline_price === null) {
          continue;
        }

        const triggeredAlert: TriggeredAlert = {
          alertId: alert.id,
          userId: alert.user_id,
          cardId: alert.card_id,
          cardName: alert.card_name,
          setName: alert.set_name,
          grade,
          previousPrice: alert.baseline_price,
          currentPrice,
          percentChange: evaluation.percentChange,
          direction: evaluation.moveDirection,
          deliveryMethod: alert.delivery_method,
        };

        await queueAlertNotification(triggeredAlert);

        await dbQuery(
          `
            UPDATE price_alerts
            SET last_triggered = $1,
                trigger_count = COALESCE(trigger_count, 0) + 1,
                baseline_price = $2
            WHERE id = $3 AND user_id = $4
          `,
          [new Date().toISOString(), currentPrice, alert.id, alert.user_id],
        );

        triggered++;
      } catch (err) {
        errors.push(`Alert ${alert.id}: ${err instanceof Error ? err.message : 'Unknown error'}`);
      }
    }
  } catch (error) {
    errors.push(error instanceof Error ? error.message : 'Unknown error');
  }

  return { checked, triggered, errors };
}

async function queueAlertNotification(alert: TriggeredAlert): Promise<void> {
  const direction = alert.direction === 'up' ? 'increased' : 'decreased';
  const sign = alert.direction === 'up' ? '+' : '';

  await dbQuery(
    `
      INSERT INTO notification_queue (user_id, type, title, body, data)
      VALUES ($1, 'price_alert', $2, $3, $4)
    `,
    [
      alert.userId,
      `Price Alert: ${alert.cardName}`,
      `${alert.cardName} (${alert.grade}) has ${direction} by ${sign}${alert.percentChange.toFixed(1)}%. Now $${alert.currentPrice.toLocaleString()}.`,
      JSON.stringify({
        alertId: alert.alertId,
        cardId: alert.cardId,
        previousPrice: alert.previousPrice,
        currentPrice: alert.currentPrice,
        percentChange: alert.percentChange,
      }),
    ],
  );
}

export async function createPriceAlert(params: {
  userId: string;
  cardId: string;
  variantId?: string;
  grade?: string;
  gradingCompanyId?: string;
  thresholdPercent: number;
  direction?: 'up' | 'down' | 'both';
  deliveryMethod?: 'email' | 'push' | 'both';
}): Promise<PriceAlertRecord> {
  const currentPriceRows = await dbQuery<CurrentPriceRow>(
    `SELECT headline_cents, graded_prices FROM card_price_current WHERE card_id = $1 LIMIT 1`,
    [params.cardId],
  );
  const currentPrice = currentPriceRows[0] || null;
  const normalizedGrade = normalizeGrade(params.grade);

  let baselinePrice: number | null = null;
  if (currentPrice) {
    const candidate =
      normalizedGrade === 'raw'
        ? currentPrice.headline_cents !== null && currentPrice.headline_cents > 0
          ? currentPrice.headline_cents / 100
          : null
        : lookupGraded(currentPrice.graded_prices, normalizedGrade)?.average ?? null;
    if (candidate !== null && Number.isFinite(candidate) && candidate > 0) {
      baselinePrice = candidate;
    }
  }

  const rows = await dbQuery<PriceAlertRecord>(
    `
      INSERT INTO price_alerts (
        user_id, card_id, variant_id, grade, grading_company_id,
        threshold_percent, direction, baseline_price, delivery_method
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      RETURNING
        id, user_id, card_id, variant_id, grade, grading_company_id,
        threshold_percent::float8 AS threshold_percent,
        direction,
        baseline_price::float8 AS baseline_price,
        is_active, last_triggered,
        COALESCE(trigger_count, 0) AS trigger_count,
        delivery_method, created_at
    `,
    [
      params.userId,
      params.cardId,
      params.variantId ?? null,
      normalizedGrade,
      params.gradingCompanyId ?? null,
      params.thresholdPercent,
      params.direction || 'both',
      baselinePrice,
      params.deliveryMethod || 'email',
    ],
  );

  const created = rows[0];
  if (!created) throw new Error('Alert insert returned no row');
  return created;
}

export async function getUserAlerts(userId: string): Promise<Array<{
  alert: PriceAlertRecord;
  card: {
    name: string;
    setName: string;
    imageUrl: string | null;
    currentPrice: number | null;
  };
}>> {
  const rows = await dbQuery<UserAlertRow>(
    `
      SELECT
        pa.id, pa.user_id, pa.card_id, pa.variant_id, pa.grade, pa.grading_company_id,
        pa.threshold_percent::float8 AS threshold_percent,
        pa.direction,
        pa.baseline_price::float8 AS baseline_price,
        pa.is_active, pa.last_triggered,
        COALESCE(pa.trigger_count, 0) AS trigger_count,
        pa.delivery_method, pa.created_at,
        c.name AS card_name,
        c.image_url AS card_image_url,
        c.local_image_url AS card_local_image_url,
        s.name AS set_name,
        cpc.headline_cents
      FROM price_alerts pa
      JOIN cards c ON c.id = pa.card_id
      JOIN sets s ON s.id = c.set_id
      LEFT JOIN card_price_current cpc ON cpc.card_id = pa.card_id
      WHERE pa.user_id = $1
      ORDER BY pa.created_at DESC
    `,
    [userId],
  );

  return rows.map((row) => ({
    alert: {
      id: row.id,
      user_id: row.user_id,
      card_id: row.card_id,
      variant_id: row.variant_id,
      grade: row.grade,
      grading_company_id: row.grading_company_id,
      threshold_percent: row.threshold_percent,
      direction: row.direction,
      baseline_price: row.baseline_price,
      is_active: row.is_active,
      last_triggered: row.last_triggered,
      trigger_count: row.trigger_count,
      delivery_method: row.delivery_method,
      created_at: row.created_at,
    },
    card: {
      name: row.card_name,
      setName: row.set_name,
      imageUrl: row.card_local_image_url || row.card_image_url || null,
      currentPrice: row.headline_cents && row.headline_cents > 0 ? row.headline_cents / 100 : null,
    },
  }));
}

export async function deletePriceAlert(alertId: string, userId: string): Promise<boolean> {
  const rows = await dbQuery<{ id: string }>(
    `DELETE FROM price_alerts WHERE id = $1 AND user_id = $2 RETURNING id`,
    [alertId, userId],
  );
  return rows.length > 0;
}

export async function toggleAlertActive(alertId: string, userId: string): Promise<{ found: boolean; is_active?: boolean }> {
  const rows = await dbQuery<{ is_active: boolean }>(
    `
      UPDATE price_alerts
      SET is_active = NOT is_active
      WHERE id = $1 AND user_id = $2
      RETURNING is_active
    `,
    [alertId, userId],
  );
  if (!rows[0]) return { found: false };
  return { found: true, is_active: rows[0].is_active };
}
