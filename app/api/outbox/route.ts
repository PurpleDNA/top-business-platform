import { NextResponse } from "next/server";
import { revalidateTag } from "next/cache";
import { createClient } from "@/supabase/server";
import { revalidateAllPaths } from "@/app/services/revalidate";
import {
  OutboxBatchSchema,
  type OutboxItem,
  type OutboxResult,
} from "@/lib/outbox/schema";

// Replays sales/payments that were recorded offline and queued on the device.
// A plain route handler (not a server action) so the service worker can call it.
//
// Items are processed strictly in order, each in its own DB transaction, and
// every item gets one result:
//   applied   - written now
//   duplicate - already written by an earlier attempt (treat as success)
//   rejected  - broke a business rule; stored in outbox_rejections for an admin.
//               The device may drop it once it gets this result.
//   retry     - transient failure; the device keeps it and sends it again.
// After the first retry, the remaining items are also returned as retry, so a
// payment never overtakes the sale it depends on. (Items belonging to another
// user come back as retry/wrong_user without blocking the rest.)

type Supabase = Awaited<ReturnType<typeof createClient>>;

function callRpc(supabase: Supabase, item: OutboxItem) {
  switch (item.kind) {
    case "sale":
      return supabase.rpc("offline_create_sale", {
        p_sale_id: item.id,
        p_customer_id: item.payload.customer_id,
        p_production_id: item.payload.production_id,
        p_amount: item.payload.amount,
        p_amount_paid: item.payload.amount_paid,
        p_quantity_bought: item.payload.quantity,
        p_recorded_at: item.recorded_at,
      });
    case "payment_for_sale":
      return supabase.rpc("offline_create_payment_for_sale", {
        p_client_id: item.id,
        p_customer_id: item.payload.customer_id,
        p_sale_id: item.payload.sale_id,
        p_amount_paid: item.payload.amount_paid,
        p_production_id: item.payload.production_id,
        p_recorded_at: item.recorded_at,
      });
    case "payment_distribute":
      return supabase.rpc("offline_distribute_payment", {
        p_client_id: item.id,
        p_customer_id: item.payload.customer_id,
        p_amount_paid: item.payload.amount_paid,
        p_production_id: item.payload.production_id,
        p_recorded_at: item.recorded_at,
      });
    case "customer":
      return supabase.rpc("offline_create_customer", {
        p_customer_id: item.id,
        p_name: item.payload.name,
        p_phone_number: item.payload.phone_number,
        p_initial_debt: item.payload.initial_debt,
        p_recorded_at: item.recorded_at,
      });
    case "expense":
      return supabase.rpc("offline_create_expense", {
        p_client_id: item.id,
        p_production_id: item.payload.production_id,
        p_expense: item.payload.expense,
        p_amount: item.payload.amount,
        p_recorded_at: item.recorded_at,
      });
  }
}

// Roles allowed to record operations (docs/adr/0001-offline-first-driver-app.md).
// RLS enforces the same on insert; checking here gives the device a clear 403
// instead of every item failing.
const OPERATOR_ROLES = ["driver", "admin", "super-admin"];

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from("users")
    .select("role")
    .eq("id", user.id)
    .single();
  if (!OPERATOR_ROLES.includes(profile?.role ?? "")) {
    return NextResponse.json(
      { error: "Your role can't record sales, payments, customers or expenses" },
      { status: 403 }
    );
  }

  const parsed = OutboxBatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid outbox batch", issues: parsed.error.issues },
      { status: 400 }
    );
  }
  const { items } = parsed.data;

  // Items rejected on an earlier attempt (the device may not have heard back)
  // stay rejected: re-evaluating them could now succeed and leave both a row
  // and a rejection behind. Same lookup covers rejected dependencies.
  // Rejections an admin resubmitted successfully no longer count.
  const lookupIds = [
    ...new Set(items.flatMap((i) => (i.depends_on ? [i.id, i.depends_on] : [i.id]))),
  ];
  const { data: priorRejections, error: lookupError } = await supabase
    .from("outbox_rejections")
    .select("id, reason, message")
    .in("id", lookupIds)
    .or("resolution.is.null,resolution.neq.resubmitted");
  if (lookupError) {
    console.error("outbox: prior-rejection lookup failed", lookupError);
    return NextResponse.json(
      { error: "Could not check prior rejections", detail: lookupError.message },
      { status: 503 }
    );
  }
  const rejected = new Map<string, { reason: string; message: string | null }>(
    (priorRejections ?? []).map((r) => [r.id, { reason: r.reason, message: r.message }])
  );

  const results: OutboxResult[] = [];
  let blocked = false;
  let anyApplied = false;

  const recordRejection = async (item: OutboxItem, reason: string, message: string) => {
    const { error } = await supabase.from("outbox_rejections").upsert(
      {
        id: item.id,
        kind: item.kind,
        payload: item.payload,
        reason,
        message,
        depends_on: item.depends_on ?? null,
        recorded_at: item.recorded_at,
        submitted_by: user.id,
      },
      { onConflict: "id", ignoreDuplicates: true }
    );
    return !error;
  };

  for (const item of items) {
    if (blocked) {
      results.push({ id: item.id, result: "retry", reason: "blocked_by_earlier_item" });
      continue;
    }

    // Queued by someone else on this device: leave it for them to sync.
    if (item.user_id !== user.id) {
      results.push({ id: item.id, result: "retry", reason: "wrong_user" });
      continue;
    }

    const prior = rejected.get(item.id);
    if (prior) {
      results.push({
        id: item.id,
        result: "rejected",
        reason: prior.reason,
        message: prior.message ?? undefined,
      });
      continue;
    }

    if (item.depends_on && rejected.has(item.depends_on)) {
      const message = "The sale this payment depends on was rejected";
      if (!(await recordRejection(item, "dependency_rejected", message))) {
        blocked = true;
        results.push({ id: item.id, result: "retry", reason: "rejection_not_recorded" });
        continue;
      }
      rejected.set(item.id, { reason: "dependency_rejected", message });
      results.push({ id: item.id, result: "rejected", reason: "dependency_rejected", message });
      continue;
    }

    const { data, error } = await callRpc(supabase, item);
    if (error || !data) {
      blocked = true;
      results.push({ id: item.id, result: "retry", reason: "server_error", message: error?.message });
      continue;
    }

    if (data.result === "applied" || data.result === "duplicate") {
      anyApplied ||= data.result === "applied";
      results.push({ id: item.id, result: data.result });
      continue;
    }

    // data.result === "rejected"
    if (!(await recordRejection(item, data.reason, data.message))) {
      // Not safely stored for an admin yet, so the device must keep it.
      blocked = true;
      results.push({ id: item.id, result: "retry", reason: "rejection_not_recorded" });
      continue;
    }
    rejected.set(item.id, { reason: data.reason, message: data.message });
    results.push({ id: item.id, result: "rejected", reason: data.reason, message: data.message });
  }

  // Lets admins see when the driver last synced (shown before closing a production).
  await supabase
    .from("sync_status")
    .upsert({ user_id: user.id, last_push_at: new Date().toISOString(), updated_at: new Date().toISOString() });

  if (anyApplied) {
    revalidateTag("sales", {});
    revalidateTag("salesByProd", {});
    revalidateTag("payments", {});
    revalidateTag("customers", {});
    revalidateTag("productions", {});
    revalidateTag("last10", {});
    await revalidateAllPaths();
  }

  return NextResponse.json({ results });
}
