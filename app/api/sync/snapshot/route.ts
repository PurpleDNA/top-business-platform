import { NextResponse } from "next/server";
import { createClient } from "@/supabase/server";

// The working set the offline-first driver app keeps in IndexedDB (see
// docs/adr/0001-offline-first-driver-app.md). The device REPLACES its local
// copy with this on every pull, so anything not returned here drops off it.
//
//   - all customers (with the server-computed debt)
//   - open productions + the most recent closed one
//   - their sales, payments and expenses, plus payments from the same period
//     that were taken while no production was open
//   - bread prices
//
// Runs under the caller's RLS. The queries aren't one transaction, so a write
// landing mid-snapshot can show up in one list and not another; the next pull
// corrects it. (Moving this into a single SQL function would fix that.)

const PAGE = 1000; // PostgREST's default max rows per request

type Supabase = Awaited<ReturnType<typeof createClient>>;

// Fetch every row of a query, a page at a time.
async function fetchAll<T>(
  build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

async function workingProductions(supabase: Supabase) {
  const [open, lastClosed] = await Promise.all([
    supabase.from("productions").select("*").eq("open", true).order("created_at", { ascending: false }),
    supabase
      .from("productions")
      .select("*")
      .eq("open", false)
      .order("created_at", { ascending: false })
      .limit(1),
  ]);
  if (open.error) throw new Error(open.error.message);
  if (lastClosed.error) throw new Error(lastClosed.error.message);
  return [...(open.data ?? []), ...(lastClosed.data ?? [])];
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }

  // The SW reports how many items are still queued on the device after its
  // push; admins see this before closing a production.
  const pending = Number(request.headers.get("x-outbox-pending"));
  const now = new Date().toISOString();
  await supabase.from("sync_status").upsert({
    user_id: user.id,
    last_pull_at: now,
    pending_count: Number.isFinite(pending) && pending >= 0 ? pending : 0,
    updated_at: now,
  });

  try {
    const [customers, productions] = await Promise.all([
      fetchAll((from, to) =>
        supabase.from("customers").select("*").order("name").range(from, to)
      ),
      workingProductions(supabase),
    ]);

    const productionIds = productions.map((p) => p.id as string);
    const none = productionIds.length === 0;
    const since = productions.map((p) => p.created_at as string).sort()[0];

    const [sales, payments, expenses] = none
      ? [[], [], []]
      : await Promise.all([
          fetchAll((from, to) =>
            supabase.from("sales").select("*").in("production_id", productionIds).range(from, to)
          ),
          fetchAll((from, to) =>
            supabase
              .from("payments")
              .select("*")
              .or(
                `production_id.in.(${productionIds.join(",")}),and(production_id.is.null,paid_at.gte."${since}")`
              )
              .order("id")
              .range(from, to)
          ),
          fetchAll((from, to) =>
            supabase.from("expenses").select("*").in("production_id", productionIds).range(from, to)
          ),
        ]);

    // bread_price is admin-only under current RLS. Don't fail the whole pull
    // over it: null tells the device to keep the prices it already has.
    const priceResult = await supabase.from("bread_price").select("color, price");
    const prices = priceResult.error ? null : priceResult.data;

    return NextResponse.json({
      user_id: user.id,
      generated_at: new Date().toISOString(),
      customers,
      productions,
      sales,
      payments,
      expenses,
      prices,
    });
  } catch (error) {
    console.error("sync snapshot failed", error);
    return NextResponse.json(
      { error: "Snapshot failed", detail: error instanceof Error ? error.message : String(error) },
      { status: 503 }
    );
  }
}
