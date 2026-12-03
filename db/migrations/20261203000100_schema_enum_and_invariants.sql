-- Migration: Schema-enum parity, formal DB CHECK constraints, confirmed-mapping non-downgrade trigger,
-- and atomic transactional `quarantine_and_move_history` RPC (enforcing NO DELETE DATA in Postgres).

-- 1. Ensure `price_source` enum includes every active scraper source
DO $$
DECLARE
  src text;
BEGIN
  FOREACH src IN ARRAY ARRAY[
    'tcgplayer', 'pricecharting', 'yuyutei', 'cardrush', 'snkrdunk',
    'cardmarket', 'carousell_my', 'monsta_official', 'alt', 'fanatics',
    'tcgrepublic', 'ebay'
  ]
  LOOP
    BEGIN
      EXECUTE format('ALTER TYPE price_source ADD VALUE IF NOT EXISTS %L', src);
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
END $$;

-- 2. Expand price_quarantine.reason CHECK constraint to match TS QuarantineReason union exactly
ALTER TABLE price_quarantine DROP CONSTRAINT IF EXISTS price_quarantine_reason_check;
ALTER TABLE price_quarantine
  ADD CONSTRAINT price_quarantine_reason_check
  CHECK (reason IN (
    'number-mismatch',
    'language-mismatch',
    'title-drift',
    'variant-mismatch',
    'ratio-vs-median',
    'corrupted-variant-aggregation',
    'no-evidence',
    'sold-out',
    'manual-mapping-correction',
    'invalid-price',
    'unsupported-grade'
  ));

-- 3. Quarantine (NEVER silently delete!) any legacy non-positive or non-canonical rows before enabling CHECKs
DO $$
DECLARE
  valid_grades CONSTANT text[] := ARRAY[
    'raw','psa7','psa8','psa9','psa95','psa10',
    'bgs8','bgs85','bgs9','bgs95','bgs10','bgs10bl',
    'cgc8','cgc85','cgc9','cgc95','cgc10','cgc10p',
    'ars8','ars9','ars10','ars10plus'
  ];
BEGIN
  -- Bypass append-only trigger strictly inside this audited migration block if present
  SET LOCAL tcgmaster.allow_quarantine_move = 'on';

  INSERT INTO price_quarantine (
    card_id, source, grade, price, price_native, currency, price_kind, reason, evidence, observed_at
  )
  SELECT
    ph.card_id,
    ph.source,
    CASE WHEN ph.grade = ANY(valid_grades) THEN ph.grade ELSE 'raw' END,
    CASE WHEN ph.price IS NOT NULL AND ph.price >= 0 AND ph.price = ph.price THEN ph.price ELSE 0 END,
    ph.price_native,
    ph.currency,
    ph.price_kind,
    CASE
      WHEN ph.price IS NULL OR ph.price <= 0 OR ph.price <> ph.price THEN 'invalid-price'
      ELSE 'unsupported-grade'
    END,
    jsonb_build_object(
      'migrated_from', 'price_history',
      'original_grade', ph.grade,
      'original_price', ph.price,
      'recorded_at', ph.recorded_at
    ),
    ph.recorded_at
  FROM price_history ph
  WHERE ph.price IS NULL
     OR ph.price <= 0
     OR ph.price <> ph.price
     OR NOT (ph.grade = ANY(valid_grades));

  DELETE FROM price_history ph
  WHERE ph.price IS NULL
     OR ph.price <= 0
     OR ph.price <> ph.price
     OR NOT (ph.grade = ANY(valid_grades));
END $$;

-- 4. Formal price_history invariants (positive finite price + closed canonical grade vocabulary)
ALTER TABLE price_history DROP CONSTRAINT IF EXISTS price_history_price_positive_check;
ALTER TABLE price_history
  ADD CONSTRAINT price_history_price_positive_check
  CHECK (price > 0 AND price = price);

ALTER TABLE price_history DROP CONSTRAINT IF EXISTS price_history_grade_canonical_check;
ALTER TABLE price_history
  ADD CONSTRAINT price_history_grade_canonical_check
  CHECK (grade IN (
    'raw','psa7','psa8','psa9','psa95','psa10',
    'bgs8','bgs85','bgs9','bgs95','bgs10','bgs10bl',
    'cgc8','cgc85','cgc9','cgc95','cgc10','cgc10p',
    'ars8','ars9','ars10','ars10plus'
  ));

-- 5. Formal card_price_current coherence constraint
--    (headline_cents IS NULL) <=> (headline_source IS NULL), positive cents, and headline_source exists in source_prices
UPDATE card_price_current
SET headline_cents = NULL,
    headline_source = NULL,
    headline_kind = NULL,
    headline_currency = NULL,
    headline_grade = NULL
WHERE (headline_cents IS NULL) <> (headline_source IS NULL)
   OR (headline_cents IS NOT NULL AND headline_cents <= 0)
   OR (headline_source IS NOT NULL AND NOT (source_prices ? headline_source));

ALTER TABLE card_price_current DROP CONSTRAINT IF EXISTS card_price_current_headline_coherence_check;
ALTER TABLE card_price_current
  ADD CONSTRAINT card_price_current_headline_coherence_check
  CHECK (
    (headline_cents IS NULL) = (headline_source IS NULL)
    AND (headline_cents IS NULL OR headline_cents > 0)
    AND (headline_source IS NULL OR source_prices ? headline_source)
  );

-- 6. Formal price_alerts arithmetic safety constraints (prevents div-by-zero +Infinity% notifications)
UPDATE price_alerts
SET baseline_price = NULL
WHERE baseline_price IS NOT NULL AND baseline_price <= 0;

ALTER TABLE price_alerts DROP CONSTRAINT IF EXISTS price_alerts_threshold_check;
ALTER TABLE price_alerts
  ADD CONSTRAINT price_alerts_threshold_check
  CHECK (threshold_percent > 0 AND threshold_percent <= 100);

ALTER TABLE price_alerts DROP CONSTRAINT IF EXISTS price_alerts_baseline_positive_check;
ALTER TABLE price_alerts
  ADD CONSTRAINT price_alerts_baseline_positive_check
  CHECK (baseline_price IS NULL OR baseline_price > 0);

-- 7. Atomic non-downgrade trigger on card_source_mapping (eliminates TOCTOU race)
CREATE OR REPLACE FUNCTION prevent_confirmed_mapping_downgrade()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.confidence = 'confirmed'
     AND NEW.confidence <> 'confirmed'
     AND COALESCE(current_setting('tcgmaster.force_mapping_downgrade', true), '') <> 'on' THEN
    RAISE EXCEPTION 'Cannot silently downgrade confirmed card_source_mapping for (%, %)', OLD.card_id, OLD.source
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_confirmed_mapping_downgrade ON card_source_mapping;
CREATE TRIGGER trg_prevent_confirmed_mapping_downgrade
BEFORE UPDATE ON card_source_mapping
FOR EACH ROW EXECUTE FUNCTION prevent_confirmed_mapping_downgrade();

-- 8. Atomic transactional quarantine RPC (enforces NO DELETE DATA mathematically inside Postgres)
--    Copies matching price_history rows -> price_quarantine, removes them from price_history,
--    and scrubs the corrupted source from card_price_current in ONE atomic transaction.
CREATE OR REPLACE FUNCTION quarantine_and_move_history(
  p_card_id uuid,
  p_source price_source,
  p_reason text DEFAULT 'manual-mapping-correction',
  p_notes text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  moved_count integer := 0;
BEGIN
  PERFORM set_config('tcgmaster.allow_quarantine_move', 'on', true);

  WITH moved AS (
    INSERT INTO price_quarantine (
      card_id, source, grade, price, price_native, currency, price_kind, reason, evidence, observed_at
    )
    SELECT
      ph.card_id,
      ph.source,
      ph.grade,
      ph.price,
      ph.price_native,
      ph.currency,
      ph.price_kind,
      p_reason,
      jsonb_build_object(
        'moved_via', 'quarantine_and_move_history',
        'notes', p_notes,
        'original_recorded_at', ph.recorded_at
      ),
      ph.recorded_at
    FROM price_history ph
    WHERE ph.card_id = p_card_id AND ph.source = p_source
    RETURNING 1
  )
  SELECT COUNT(*)::int INTO moved_count FROM moved;

  DELETE FROM price_history
  WHERE card_id = p_card_id AND source = p_source;

  UPDATE card_price_current
  SET source_prices = source_prices - p_source::text,
      headline_cents = CASE WHEN headline_source = p_source::text THEN NULL ELSE headline_cents END,
      headline_source = CASE WHEN headline_source = p_source::text THEN NULL ELSE headline_source END,
      headline_kind = CASE WHEN headline_source = p_source::text THEN NULL ELSE headline_kind END,
      headline_currency = CASE WHEN headline_source = p_source::text THEN NULL ELSE headline_currency END,
      headline_grade = CASE WHEN headline_source = p_source::text THEN NULL ELSE headline_grade END,
      computed_at = NOW()
  WHERE card_id = p_card_id;

  RETURN moved_count;
END;
$$;
