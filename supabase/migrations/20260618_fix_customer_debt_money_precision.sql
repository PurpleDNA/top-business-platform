-- Fix money-integrity defects in the customer debt pipeline.
--
-- Two structural bugs in the sales/customers schema silently corrupt the
-- debt numbers shown on the dashboard and on every customer record:
--
--   1. customers.total_debt is declared `integer` but is generated from
--      numeric inputs (sales_debt + initial_debt). Every fractional debt is
--      rounded to the nearest whole naira, and get_total_business_outstanding()
--      sums these rounded integers -- so the business-wide outstanding drifts
--      from the true numeric total, and total_debt can read 0 while has_debt
--      (computed from the raw numeric sum) reads TRUE for the same customer.
--
--   2. sales.amount_paid is nullable with no default. `remaining` and `paid`
--      are GENERATED AS (amount - amount_paid); when amount_paid IS NULL,
--      remaining IS NULL, and update_customer_total_debt() does
--      SUM(remaining) -- which skips NULLs -- so that sale's debt silently
--      vanishes from the customer's sales_debt.
--
-- Run in the Supabase SQL editor (or via `supabase db push`). Idempotent-safe
-- to re-run except for the DROP/ADD of total_debt, which is guarded below.

BEGIN;

-- ----------------------------------------------------------------------------
-- 1. sales.amount_paid: backfill NULLs, then enforce DEFAULT 0 + NOT NULL.
--    The backfill UPDATE recomputes the STORED generated columns (remaining,
--    paid) for the affected rows and fires update_customer_total_debt(),
--    which retroactively restores any debt that had silently vanished.
-- ----------------------------------------------------------------------------
UPDATE public.sales
SET amount_paid = 0
WHERE amount_paid IS NULL;

ALTER TABLE public.sales ALTER COLUMN amount_paid SET DEFAULT 0;
ALTER TABLE public.sales ALTER COLUMN amount_paid SET NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. customers.total_debt: integer -> numeric.
--    A STORED generated column's type cannot be altered in place, so drop and
--    re-add. No view / RLS policy / index depends on it (only plpgsql
--    functions, which resolve column references at runtime), so this is safe.
--    has_debt is an independent generated column and is left untouched.
-- ----------------------------------------------------------------------------
ALTER TABLE public.customers DROP COLUMN IF EXISTS total_debt;

ALTER TABLE public.customers
  ADD COLUMN total_debt numeric
  GENERATED ALWAYS AS (COALESCE(sales_debt, 0) + COALESCE(initial_debt, 0)) STORED;

COMMENT ON COLUMN public.customers.total_debt IS
  'Total owed = sales_debt + initial_debt. numeric to preserve kobo and stay '
  'consistent with has_debt.';

COMMIT;

-- ----------------------------------------------------------------------------
-- OPTIONAL (review before applying): tighten the "paid" threshold.
--
-- `paid` is currently GENERATED AS ((amount - amount_paid) < 1), so a sale with
-- up to 0.99 still owing is flagged paid -- yet that 0.99 still flows into
-- sales_debt via SUM(remaining). If you bill in whole naira, change the
-- threshold to <= 0 so "paid" and "owes nothing" agree. Uncomment to apply.
--
-- ALTER TABLE public.sales DROP COLUMN paid;
-- ALTER TABLE public.sales
--   ADD COLUMN paid boolean
--   GENERATED ALWAYS AS ((amount - amount_paid) <= 0) STORED;
