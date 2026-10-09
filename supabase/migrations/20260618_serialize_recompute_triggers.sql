-- Serialize the aggregate-recompute triggers to close a lost-update race.
--
-- update_sold_bread() and update_customer_total_debt() each recompute a parent
-- aggregate by re-running SUM(...) over child sales rows. Under READ COMMITTED,
-- two concurrent sales against the SAME production (or SAME customer) each run
-- their SUM without seeing the other's uncommitted row; the last writer wins
-- and silently drops the other transaction's contribution -- corrupting
-- productions.sold_bread / remaining_bread and customers.sales_debt.
--
-- Fix: take a row lock on the parent (production / customer) at the top of each
-- trigger. The second writer blocks until the first commits, then re-sums and
-- sees the now-committed row, so the total is always correct.
--
-- Lock ordering: trigger fire order is alphabetical, so trigger_update_sold_bread
-- runs before update_debt_on_*; every sale therefore locks production first,
-- then customer -- a consistent global order, so no deadlock.
--
-- Run in the Supabase SQL editor (or via `supabase db push`). Re-runnable.

BEGIN;

-- ----------------------------------------------------------------------------
-- productions.sold_bread  (recompute over sales of one production)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_sold_bread() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
  -- Serialize concurrent recomputes for this production.
  PERFORM 1 FROM productions
  WHERE id = COALESCE(NEW.production_id, OLD.production_id)
  FOR UPDATE;

  UPDATE productions
  SET sold_bread = COALESCE(
    (
      SELECT jsonb_object_agg(bread_type, total_quantity)
      FROM (
        SELECT
          key AS bread_type,
          SUM((value)::int) AS total_quantity
        FROM sales
        CROSS JOIN LATERAL jsonb_each_text(sales.quantity_bought)
        WHERE sales.production_id = COALESCE(NEW.production_id, OLD.production_id)
        GROUP BY key
      ) aggregated
    ),
    '{}'::jsonb
  )
  WHERE id = COALESCE(NEW.production_id, OLD.production_id);

  RETURN COALESCE(NEW, OLD);
END;
$$;

-- ----------------------------------------------------------------------------
-- customers.sales_debt  (recompute over sales of one customer)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_customer_total_debt() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
BEGIN
  -- Serialize concurrent recomputes for this customer.
  PERFORM 1 FROM customers
  WHERE id = COALESCE(NEW.customer_id, OLD.customer_id)
  FOR UPDATE;

  UPDATE customers
  SET sales_debt = (
    SELECT COALESCE(SUM(remaining), 0)
    FROM sales
    WHERE customer_id = COALESCE(NEW.customer_id, OLD.customer_id)
  )
  WHERE id = COALESCE(NEW.customer_id, OLD.customer_id);

  RETURN NEW;
END;
$$;

COMMIT;
