-- Offline-first driver app: roles, outbox kinds, production close rule,
-- driver sync status, admin review of rejections.
-- See docs/adr/0001-offline-first-driver-app.md.
--
-- Requires 20261007_offline_outbox.sql. Run in the Supabase SQL editor (or via
-- `supabase db push`). Re-runnable.

BEGIN;

-- ============================================================================
-- 1. The driver role
-- ============================================================================
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE public.users ADD CONSTRAINT users_role_check
  CHECK (role = ANY (ARRAY['user'::text, 'driver'::text, 'admin'::text, 'super-admin'::text]));

-- SECURITY DEFINER so it can be used inside policies on any table without
-- tripping over the users table's own RLS.
CREATE OR REPLACE FUNCTION public.has_role(p_roles text[]) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path = public
    AS $$
  SELECT EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role = ANY (p_roles));
$$;

REVOKE ALL ON FUNCTION public.has_role(text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_role(text[]) TO authenticated;

-- Super-admins manage users, so they must be able to see drivers too
-- (same policy as before, with 'driver' added to the visible roles).
DROP POLICY IF EXISTS "Super admins restricted view" ON public.users;
CREATE POLICY "Super admins restricted view" ON public.users FOR SELECT USING (
  public.is_super_admin() AND (
    (role = ANY (ARRAY['user'::text, 'driver'::text, 'admin'::text]))
    OR ((role = 'super-admin'::text) AND ((id = auth.uid()) OR public.is_created_by_ancestor(id, auth.uid())))
  )
);

-- ============================================================================
-- 2. Who can write operations
--
-- Creating sales, payments, customers and expenses: the driver and admins.
-- Deleting them: admins only (the driver only deletes items still queued on
-- the device). UPDATE policies are left open on purpose: the payment RPCs and
-- the sold_bread trigger run as the caller and update sales / customers /
-- productions on the driver's behalf.
-- ============================================================================
DROP POLICY IF EXISTS "Authenticated users can insert sales" ON public.sales;
DROP POLICY IF EXISTS "Operators can insert sales" ON public.sales;
CREATE POLICY "Operators can insert sales" ON public.sales FOR INSERT TO authenticated
  WITH CHECK (public.has_role(ARRAY['driver', 'admin', 'super-admin']));

DROP POLICY IF EXISTS "Authenticated users can insert payments" ON public.payments;
DROP POLICY IF EXISTS "Operators can insert payments" ON public.payments;
CREATE POLICY "Operators can insert payments" ON public.payments FOR INSERT TO authenticated
  WITH CHECK (public.has_role(ARRAY['driver', 'admin', 'super-admin']));

DROP POLICY IF EXISTS "Authenticated users can insert customers" ON public.customers;
DROP POLICY IF EXISTS "Operators can insert customers" ON public.customers;
CREATE POLICY "Operators can insert customers" ON public.customers FOR INSERT TO authenticated
  WITH CHECK (public.has_role(ARRAY['driver', 'admin', 'super-admin']));

DROP POLICY IF EXISTS "Authenticated users can insert expenses" ON public.expenses;
DROP POLICY IF EXISTS "Operators can insert expenses" ON public.expenses;
CREATE POLICY "Operators can insert expenses" ON public.expenses FOR INSERT TO authenticated
  WITH CHECK (public.has_role(ARRAY['driver', 'admin', 'super-admin']));

DROP POLICY IF EXISTS "Authenticated users can delete sales" ON public.sales;
DROP POLICY IF EXISTS "Admins can delete sales" ON public.sales;
CREATE POLICY "Admins can delete sales" ON public.sales FOR DELETE TO authenticated
  USING (public.is_admin_or_higher());

DROP POLICY IF EXISTS "Authenticated users can delete payments" ON public.payments;
DROP POLICY IF EXISTS "Admins can delete payments" ON public.payments;
CREATE POLICY "Admins can delete payments" ON public.payments FOR DELETE TO authenticated
  USING (public.is_admin_or_higher());

DROP POLICY IF EXISTS "Authenticated users can delete customers" ON public.customers;
DROP POLICY IF EXISTS "Admins can delete customers" ON public.customers;
CREATE POLICY "Admins can delete customers" ON public.customers FOR DELETE TO authenticated
  USING (public.is_admin_or_higher());

DROP POLICY IF EXISTS "Authenticated users can delete expenses" ON public.expenses;
DROP POLICY IF EXISTS "Admins can delete expenses" ON public.expenses;
CREATE POLICY "Admins can delete expenses" ON public.expenses FOR DELETE TO authenticated
  USING (public.is_admin_or_higher());

-- The driver prices sales offline, so they need to read prices.
DROP POLICY IF EXISTS "admin and super-admins can select bread prices" ON public.bread_price;
DROP POLICY IF EXISTS "Operators can select bread prices" ON public.bread_price;
CREATE POLICY "Operators can select bread prices" ON public.bread_price FOR SELECT TO authenticated
  USING (public.has_role(ARRAY['driver', 'admin', 'super-admin']));

-- ============================================================================
-- 3. New outbox kinds: customers and expenses
-- ============================================================================
ALTER TABLE public.customers ADD COLUMN IF NOT EXISTS synced_at timestamptz;
COMMENT ON COLUMN public.customers.synced_at IS
  'Set when the customer was created through the outbox; created_at holds when it actually happened.';

ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS client_id uuid;
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS synced_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS expenses_client_id_key ON public.expenses (client_id);
COMMENT ON COLUMN public.expenses.client_id IS
  'Device-generated id for expenses created through the outbox; makes replays idempotent.';

ALTER TABLE public.outbox_rejections DROP CONSTRAINT IF EXISTS outbox_rejections_kind_check;
ALTER TABLE public.outbox_rejections ADD CONSTRAINT outbox_rejections_kind_check
  CHECK (kind IN ('sale', 'payment_for_sale', 'payment_distribute', 'customer', 'expense'));

CREATE OR REPLACE FUNCTION public.offline_create_customer(
  p_customer_id uuid,
  p_name text,
  p_phone_number text,
  p_initial_debt numeric,
  p_recorded_at timestamptz
) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_customer_id::text, 0));

  IF EXISTS (SELECT 1 FROM customers WHERE id = p_customer_id) THEN
    RETURN jsonb_build_object('result', 'duplicate', 'customer_id', p_customer_id);
  END IF;

  IF p_name IS NULL OR btrim(p_name) = '' THEN
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'invalid_customer',
      'message', 'Customer name is empty');
  END IF;

  IF COALESCE(p_initial_debt, 0) < 0 THEN
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'invalid_amount',
      'message', format('Invalid initial debt: %s', p_initial_debt));
  END IF;

  INSERT INTO customers (id, name, phone_number, initial_debt, created_at, synced_at)
  VALUES (
    p_customer_id, btrim(p_name), NULLIF(btrim(COALESCE(p_phone_number, '')), ''),
    COALESCE(p_initial_debt, 0), LEAST(COALESCE(p_recorded_at, now()), now()), now()
  );

  RETURN jsonb_build_object('result', 'applied', 'customer_id', p_customer_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.offline_create_expense(
  p_client_id uuid,
  p_production_id uuid,
  p_expense text,
  p_amount numeric,
  p_recorded_at timestamptz
) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_prod productions%ROWTYPE;
  v_id bigint;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_client_id::text, 0));

  IF EXISTS (SELECT 1 FROM expenses WHERE client_id = p_client_id) THEN
    RETURN jsonb_build_object('result', 'duplicate', 'client_id', p_client_id);
  END IF;

  SELECT * INTO v_prod FROM productions WHERE id = p_production_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'production_not_found',
      'message', 'The production for this expense no longer exists');
  END IF;
  IF v_prod.open = false THEN
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'production_closed',
      'message', 'The production was closed before this expense was synced');
  END IF;

  IF p_expense IS NULL OR btrim(p_expense) = '' OR p_amount IS NULL OR p_amount <= 0 THEN
    RETURN jsonb_build_object('result', 'rejected', 'reason', 'invalid_expense',
      'message', format('Invalid expense: "%s", amount %s', p_expense, p_amount));
  END IF;

  INSERT INTO expenses (production_id, expense, amount, created_at, client_id, synced_at)
  VALUES (
    p_production_id, btrim(p_expense), p_amount,
    LEAST(GREATEST(COALESCE(p_recorded_at, now()), v_prod.created_at), now()),
    p_client_id, now()
  )
  RETURNING id INTO v_id;

  RETURN jsonb_build_object('result', 'applied', 'client_id', p_client_id, 'expense_id', v_id);
END;
$$;

REVOKE ALL ON FUNCTION public.offline_create_customer(uuid, text, text, numeric, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.offline_create_expense(uuid, uuid, text, numeric, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.offline_create_customer(uuid, text, text, numeric, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.offline_create_expense(uuid, uuid, text, numeric, timestamptz) TO authenticated;

-- ============================================================================
-- 4. A production can't be closed until its cash has been collected
-- ============================================================================
ALTER TABLE public.productions ADD COLUMN IF NOT EXISTS cash_collected_at timestamptz;
ALTER TABLE public.productions ADD COLUMN IF NOT EXISTS cash_collected_by uuid REFERENCES auth.users (id);
COMMENT ON COLUMN public.productions.cash_collected_at IS
  'When an admin confirmed collecting the cash from the driver. Required before the production can be closed.';

CREATE OR REPLACE FUNCTION public.enforce_cash_collected_before_close() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF OLD.open IS TRUE AND NEW.open IS FALSE AND NEW.cash_collected_at IS NULL THEN
    RAISE EXCEPTION 'Cash has not been collected for this production. Mark the cash as collected before closing it.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS productions_require_cash_before_close ON public.productions;
CREATE TRIGGER productions_require_cash_before_close
  BEFORE UPDATE OF open ON public.productions
  FOR EACH ROW EXECUTE FUNCTION public.enforce_cash_collected_before_close();

CREATE OR REPLACE FUNCTION public.set_cash_collected(p_production_id uuid, p_collected boolean)
RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT public.is_admin_or_higher() THEN
    RAISE EXCEPTION 'Only admins can confirm cash collection';
  END IF;

  UPDATE productions
  SET cash_collected_at = CASE WHEN p_collected THEN COALESCE(cash_collected_at, now()) END,
      cash_collected_by = CASE WHEN p_collected THEN COALESCE(cash_collected_by, auth.uid()) END
  WHERE id = p_production_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Production not found';
  END IF;

  RETURN jsonb_build_object('status', 'SUCCESS', 'collected', p_collected);
END;
$$;

REVOKE ALL ON FUNCTION public.set_cash_collected(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_cash_collected(uuid, boolean) TO authenticated;

-- ============================================================================
-- 5. Driver sync status (shown to admins before closing a production)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.sync_status (
  user_id uuid PRIMARY KEY DEFAULT auth.uid() REFERENCES auth.users (id) ON DELETE CASCADE,
  last_push_at timestamptz,
  last_pull_at timestamptz,
  pending_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.sync_status IS
  'Last time each device user pushed/pulled, and how many items were still queued on their device at the last pull.';

ALTER TABLE public.sync_status ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users write their own sync status" ON public.sync_status;
CREATE POLICY "Users write their own sync status" ON public.sync_status
  FOR ALL TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS "Admins read all sync status" ON public.sync_status;
CREATE POLICY "Admins read all sync status" ON public.sync_status
  FOR SELECT TO authenticated
  USING (public.is_admin_or_higher());

-- Drivers with their sync status, for admins (users RLS hides names otherwise).
CREATE OR REPLACE FUNCTION public.driver_sync_status()
RETURNS TABLE (
  user_id uuid,
  display_name text,
  last_push_at timestamptz,
  last_pull_at timestamptz,
  pending_count integer
)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path = public
    AS $$
BEGIN
  IF NOT public.is_admin_or_higher() THEN
    RAISE EXCEPTION 'Only admins can view driver sync status';
  END IF;

  RETURN QUERY
  SELECT u.id,
         COALESCE(NULLIF(u.display_name, ''), NULLIF(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), u.email),
         s.last_push_at, s.last_pull_at, COALESCE(s.pending_count, 0)
  FROM public.users u
  LEFT JOIN public.sync_status s ON s.user_id = u.id
  WHERE u.role = 'driver'
  ORDER BY 2;
END;
$$;

REVOKE ALL ON FUNCTION public.driver_sync_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_sync_status() TO authenticated;

-- ============================================================================
-- 6. Admin review of rejected outbox items
--
-- Resubmitting reuses the item's ORIGINAL id: a rejected item was never
-- written, so the id is free, and a payment that depends on a resubmitted
-- sale (by sale id) then finds it. The row lock + resolved check make a
-- double-click harmless.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.resubmit_outbox_rejection(p_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
DECLARE
  v_row outbox_rejections%ROWTYPE;
  v_p jsonb;
  v_res jsonb;
BEGIN
  IF NOT public.is_admin_or_higher() THEN
    RAISE EXCEPTION 'Only admins can resubmit rejected items';
  END IF;

  SELECT * INTO v_row FROM outbox_rejections WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rejected item not found';
  END IF;
  IF v_row.resolved_at IS NOT NULL THEN
    RETURN jsonb_build_object('result', 'already_resolved', 'resolution', v_row.resolution);
  END IF;

  v_p := v_row.payload;

  CASE v_row.kind
    WHEN 'sale' THEN
      v_res := public.offline_create_sale(
        v_row.id, (v_p ->> 'customer_id')::uuid, (v_p ->> 'production_id')::uuid,
        (v_p ->> 'amount')::numeric, (v_p ->> 'amount_paid')::numeric,
        v_p -> 'quantity', v_row.recorded_at);
    WHEN 'payment_for_sale' THEN
      v_res := public.offline_create_payment_for_sale(
        v_row.id, (v_p ->> 'customer_id')::uuid, (v_p ->> 'sale_id')::uuid,
        (v_p ->> 'amount_paid')::numeric, (v_p ->> 'production_id')::uuid, v_row.recorded_at);
    WHEN 'payment_distribute' THEN
      v_res := public.offline_distribute_payment(
        v_row.id, (v_p ->> 'customer_id')::uuid, (v_p ->> 'amount_paid')::numeric,
        (v_p ->> 'production_id')::uuid, v_row.recorded_at);
    WHEN 'customer' THEN
      v_res := public.offline_create_customer(
        v_row.id, v_p ->> 'name', v_p ->> 'phone_number',
        (v_p ->> 'initial_debt')::numeric, v_row.recorded_at);
    WHEN 'expense' THEN
      v_res := public.offline_create_expense(
        v_row.id, (v_p ->> 'production_id')::uuid, v_p ->> 'expense',
        (v_p ->> 'amount')::numeric, v_row.recorded_at);
  END CASE;

  IF v_res ->> 'result' IN ('applied', 'duplicate') THEN
    UPDATE outbox_rejections
    SET resolved_at = now(), resolved_by = auth.uid(), resolution = 'resubmitted'
    WHERE id = p_id;
  ELSE
    -- Still rejected: record the current reason so the admin sees what's left to fix.
    UPDATE outbox_rejections
    SET reason = COALESCE(v_res ->> 'reason', reason), message = COALESCE(v_res ->> 'message', message)
    WHERE id = p_id;
  END IF;

  RETURN v_res;
END;
$$;

CREATE OR REPLACE FUNCTION public.discard_outbox_rejection(p_id uuid) RETURNS jsonb
    LANGUAGE plpgsql
    AS $$
BEGIN
  IF NOT public.is_admin_or_higher() THEN
    RAISE EXCEPTION 'Only admins can discard rejected items';
  END IF;

  UPDATE outbox_rejections
  SET resolved_at = now(), resolved_by = auth.uid(), resolution = 'discarded'
  WHERE id = p_id AND resolved_at IS NULL;

  RETURN jsonb_build_object('result', CASE WHEN FOUND THEN 'discarded' ELSE 'already_resolved' END);
END;
$$;

REVOKE ALL ON FUNCTION public.resubmit_outbox_rejection(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.discard_outbox_rejection(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resubmit_outbox_rejection(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.discard_outbox_rejection(uuid) TO authenticated;

COMMIT;
