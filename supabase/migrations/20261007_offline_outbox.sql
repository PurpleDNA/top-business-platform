-- Offline outbox: server side.
--
-- Sales and payments recorded while offline are queued on the device (IndexedDB)
-- and replayed through POST /api/outbox once the network is back. Each replayed
-- item goes through one of the offline_* functions below, which:
--
--   1. Are idempotent. The device generates the id (sale id / payment client_id)
--      before queueing, so a retry after a lost response returns 'duplicate'
--      instead of creating a second row.
--   2. Validate against the CURRENT database state -- the device can't know what
--      other devices did while it was offline. Business-rule failures are
--      returned as {result: 'rejected', reason, message}, not raised, so the
--      caller can record them in outbox_rejections for an admin to review.
--   3. Record the time the sale/payment actually happened (device clock,
--      clamped to a sane range) instead of the time it reached the server.
--
-- Decisions (2026-10-07):
--   - Overselling is REJECTED (you cannot sell bread that was not baked); an
--     oversell means a data-entry mistake that an admin must correct.
--   - Only admins resolve rejections.
--   - v1 only queues NEW sales and payments for EXISTING customers. No offline
--     edits, deletes or customer creation.
--
-- Run in the Supabase SQL editor (or via `supabase db push`). Re-runnable.

BEGIN;

-- ----------------------------------------------------------------------------
-- Columns
-- ----------------------------------------------------------------------------
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS synced_at timestamptz;
COMMENT ON COLUMN public.sales.synced_at IS
  'Set when the sale was recorded offline and replayed later; created_at holds when it actually happened. NULL for online sales.';

ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS client_id uuid;
ALTER TABLE public.payments ADD COLUMN IF NOT EXISTS synced_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS payments_client_id_key ON public.payments (client_id);
COMMENT ON COLUMN public.payments.client_id IS
  'Device-generated id for payments recorded offline; makes replays idempotent. NULL for online payments.';
COMMENT ON COLUMN public.payments.synced_at IS
  'Set when the payment was recorded offline and replayed later; paid_at holds when it actually happened. NULL for online payments.';

-- ----------------------------------------------------------------------------
-- Rejected offline items, awaiting admin review
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.outbox_rejections (
  id uuid PRIMARY KEY,  -- the device-generated id of the rejected item
  kind text NOT NULL CHECK (kind IN ('sale', 'payment_for_sale', 'payment_distribute')),
  payload jsonb NOT NULL,
  reason text NOT NULL,
  message text,
  depends_on uuid,
  recorded_at timestamptz NOT NULL,
  submitted_by uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users (id),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  resolved_by uuid REFERENCES auth.users (id),
  resolution text CHECK (resolution IN ('resubmitted', 'discarded'))
);

COMMENT ON TABLE public.outbox_rejections IS
  'Offline sales/payments the server refused on replay (e.g. production closed, insufficient stock). Admins review and resolve them.';

CREATE INDEX IF NOT EXISTS outbox_rejections_unresolved_idx
  ON public.outbox_rejections (submitted_at)
  WHERE resolved_at IS NULL;

ALTER TABLE public.outbox_rejections ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can record their own rejections" ON public.outbox_rejections;
CREATE POLICY "Users can record their own rejections" ON public.outbox_rejections
  FOR INSERT TO authenticated WITH CHECK (submitted_by = auth.uid());

DROP POLICY IF EXISTS "Admins see all rejections, users see their own" ON public.outbox_rejections;
CREATE POLICY "Admins see all rejections, users see their own" ON public.outbox_rejections
  FOR SELECT TO authenticated USING (public.is_admin_or_higher() OR submitted_by = auth.uid());

DROP POLICY IF EXISTS "Admins resolve rejections" ON public.outbox_rejections;
CREATE POLICY "Admins resolve rejections" ON public.outbox_rejections
  FOR UPDATE TO authenticated
  USING (public.is_admin_or_higher())
  WITH CHECK (public.is_admin_or_higher());

-- ----------------------------------------------------------------------------
-- offline_create_sale
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.offline_create_sale(
  p_sale_id uuid,
  p_customer_id uuid,
  p_production_id uuid,
  p_amount numeric,
  p_amount_paid numeric,
  p_quantity_bought jsonb,
  p_recorded_at timestamptz
) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_prod productions%ROWTYPE;
  v_key text;
  v_qty numeric;
  v_left numeric;
  v_at timestamptz;
  v_payment_id bigint;
BEGIN
  -- Serialize replays of the same item (two tabs / a retry racing the original).
  PERFORM pg_advisory_xact_lock(hashtextextended(p_sale_id::text, 0));

  IF EXISTS (SELECT 1 FROM sales WHERE id = p_sale_id) THEN
    RETURN jsonb_build_object('result', 'duplicate', 'sale_id', p_sale_id);
  END IF;

  -- Lock the production so concurrent sales see each other's stock usage.
  -- (Same lock update_sold_bread() takes, so the lock order is unchanged.)
  SELECT * INTO v_prod FROM productions WHERE id = p_production_id FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'production_not_found',
      'message', 'The production for this sale no longer exists');
  END IF;

  IF v_prod.open = false THEN
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'production_closed',
      'message', 'The production was closed before this sale was synced');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM customers WHERE id = p_customer_id) THEN
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'customer_not_found',
      'message', 'The customer for this sale no longer exists');
  END IF;

  IF p_amount < 0 OR p_amount_paid < 0 OR p_amount_paid > p_amount THEN
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'invalid_amount',
      'message', format('Invalid amounts: amount %s, paid %s', p_amount, p_amount_paid));
  END IF;

  -- You cannot sell bread that was not baked.
  FOR v_key, v_qty IN
    SELECT key, value::numeric FROM jsonb_each_text(COALESCE(p_quantity_bought, '{}'::jsonb))
  LOOP
    IF v_qty < 0 OR v_qty <> trunc(v_qty) THEN
      RETURN jsonb_build_object('result', 'rejected', 'reason', 'invalid_quantity',
        'message', format('Invalid %s quantity: %s', v_key, v_qty));
    END IF;

    v_left := COALESCE((v_prod.remaining_bread ->> v_key)::numeric, 0);
    IF v_qty > v_left THEN
      RETURN jsonb_build_object('result', 'rejected', 'reason', 'insufficient_stock',
        'message', format('Tried to sell %s %s but only %s were left', v_qty, v_key, v_left));
    END IF;
  END LOOP;

  -- Device clock can be wrong: keep it within [production start, now].
  v_at := LEAST(GREATEST(COALESCE(p_recorded_at, now()), v_prod.created_at), now());

  INSERT INTO sales (
    id, customer_id, production_id, amount, amount_paid, outstanding,
    quantity_bought, created_at, synced_at
  )
  VALUES (
    p_sale_id, p_customer_id, p_production_id, p_amount, p_amount_paid,
    p_amount - p_amount_paid, p_quantity_bought, v_at, now()
  );

  IF p_amount_paid > 0 THEN
    INSERT INTO payments (customer_id, production_id, sale_id, amount_paid, type, paid_at, synced_at)
    VALUES (p_customer_id, p_production_id, p_sale_id, p_amount_paid, 'on_demand', v_at, now())
    RETURNING id INTO v_payment_id;
  END IF;

  RETURN jsonb_build_object('result', 'applied', 'sale_id', p_sale_id, 'payment_id', v_payment_id);
END;
$$;

-- ----------------------------------------------------------------------------
-- offline_create_payment_for_sale  (wraps create_payment_for_sale_atomic)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.offline_create_payment_for_sale(
  p_client_id uuid,
  p_customer_id uuid,
  p_sale_id uuid,
  p_amount_paid numeric,
  p_production_id uuid,
  p_recorded_at timestamptz
) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_id::text, 0));

  IF EXISTS (SELECT 1 FROM payments WHERE client_id = p_client_id) THEN
    RETURN jsonb_build_object('result', 'duplicate', 'client_id', p_client_id);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM sales WHERE id = p_sale_id) THEN
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'sale_not_found',
      'message', 'The sale this payment is for does not exist');
  END IF;

  BEGIN
    v_res := public.create_payment_for_sale_atomic(p_customer_id, p_sale_id, p_amount_paid, p_production_id);
  EXCEPTION WHEN raise_exception THEN
    -- The wrapped function re-raises every error as raise_exception
    -- (closed production, overpayment, ...); treat them all as rejections.
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'payment_rejected', 'message', SQLERRM);
  END;

  UPDATE payments
  SET client_id = p_client_id,
      synced_at = now(),
      paid_at = LEAST(COALESCE(p_recorded_at, now()), now())
  WHERE id = (v_res ->> 'payment_id')::bigint;

  RETURN v_res || jsonb_build_object('result', 'applied', 'client_id', p_client_id);
END;
$$;

-- ----------------------------------------------------------------------------
-- offline_distribute_payment  (wraps distribute_payment_across_sales)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.offline_distribute_payment(
  p_client_id uuid,
  p_customer_id uuid,
  p_amount_paid numeric,
  p_production_id uuid,
  p_recorded_at timestamptz
) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_id::text, 0));

  IF EXISTS (SELECT 1 FROM payments WHERE client_id = p_client_id) THEN
    RETURN jsonb_build_object('result', 'duplicate', 'client_id', p_client_id);
  END IF;

  BEGIN
    v_res := public.distribute_payment_across_sales(p_customer_id, p_amount_paid, p_production_id)::jsonb;
  EXCEPTION WHEN raise_exception THEN
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'payment_rejected', 'message', SQLERRM);
  END;

  UPDATE payments
  SET client_id = p_client_id,
      synced_at = now(),
      paid_at = LEAST(COALESCE(p_recorded_at, now()), now())
  WHERE id = (v_res ->> 'payment_id')::bigint;

  RETURN v_res || jsonb_build_object('result', 'applied', 'client_id', p_client_id);
END;
$$;

REVOKE ALL ON FUNCTION public.offline_create_sale(uuid, uuid, uuid, numeric, numeric, jsonb, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.offline_create_payment_for_sale(uuid, uuid, uuid, numeric, uuid, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.offline_distribute_payment(uuid, uuid, numeric, uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.offline_create_sale(uuid, uuid, uuid, numeric, numeric, jsonb, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.offline_create_payment_for_sale(uuid, uuid, uuid, numeric, uuid, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.offline_distribute_payment(uuid, uuid, numeric, uuid, timestamptz) TO authenticated;

COMMIT;
