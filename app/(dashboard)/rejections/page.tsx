import { createClient } from "@/supabase/server";
import { isAdmin } from "@/app/services/roles";
import { listOpenRejections } from "@/app/services/offline_admin";
import { formatDateTime, formatNaira } from "@/app/services/utils";
import { RejectionActions } from "./RejectionActions";

export const dynamic = "force-dynamic";

const REASONS: Record<string, string> = {
  production_closed: "Production was already closed",
  production_not_found: "Production no longer exists",
  insufficient_stock: "Not enough bread left",
  customer_not_found: "Customer no longer exists",
  sale_not_found: "Sale no longer exists",
  invalid_amount: "Invalid amount",
  invalid_quantity: "Invalid quantity",
  invalid_customer: "Invalid customer details",
  invalid_expense: "Invalid expense",
  payment_rejected: "Payment refused",
  dependency_rejected: "Depends on another rejected item",
};

const KINDS: Record<string, string> = {
  sale: "Sale",
  payment_for_sale: "Payment (one sale)",
  payment_distribute: "Payment (oldest debts first)",
  customer: "New customer",
  expense: "Expense",
};

// Review queue for offline items the server refused (docs/adr/0001-offline-first-driver-app.md).
export default async function RejectionsPage() {
  if (!(await isAdmin())) {
    return <p className="p-8 text-muted-foreground">Only admins can review rejected items.</p>;
  }

  const rejections = await listOpenRejections();

  // Customer names for the summaries.
  const customerIds = [
    ...new Set(
      rejections
        .map((r) => r.payload.customer_id)
        .filter((id): id is string => typeof id === "string")
    ),
  ];
  const supabase = await createClient();
  const { data: customers } = customerIds.length
    ? await supabase.from("customers").select("id, name").in("id", customerIds)
    : { data: [] };
  const nameOf = (id: unknown) =>
    customers?.find((c) => c.id === id)?.name ?? "a customer not on the server yet";

  const summary = (kind: string, p: Record<string, unknown>) => {
    switch (kind) {
      case "sale":
        return `${Object.entries((p.quantity as Record<string, number>) ?? {})
          .map(([color, q]) => `${q} ${color}`)
          .join(", ")} to ${nameOf(p.customer_id)} · ${formatNaira(p.amount)} (paid ${formatNaira(p.amount_paid)})`;
      case "payment_for_sale":
      case "payment_distribute":
        return `${formatNaira(p.amount_paid)} from ${nameOf(p.customer_id)}`;
      case "customer":
        return `${p.name}${p.phone_number ? ` · ${p.phone_number}` : ""}`;
      case "expense":
        return `${p.expense} · ${formatNaira(p.amount)}`;
      default:
        return "";
    }
  };

  return (
    <div className="container mx-auto px-4 py-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <div>
          <h1 className="text-3xl font-bold text-foreground mb-2">Rejected offline items</h1>
          <p className="text-muted-foreground">
            Things recorded on a device that the server refused when they synced. Fix the cause
            (for example reopen the production or correct the stock), then resubmit — or discard
            the item if it shouldn&apos;t count.
          </p>
        </div>

        {rejections.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-center text-muted-foreground">
            Nothing to review.
          </p>
        ) : (
          <div className="divide-y rounded-md border">
            {rejections.map((r) => (
              <div key={r.id} className="flex flex-col gap-3 p-4 md:flex-row md:items-center">
                <div className="flex-1 space-y-1">
                  <p className="font-semibold">
                    {KINDS[r.kind] ?? r.kind}: {summary(r.kind, r.payload)}
                  </p>
                  <p className="text-sm text-red-600">
                    {REASONS[r.reason] ?? r.reason}
                    {r.message ? ` — ${r.message}` : ""}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Happened {formatDateTime(r.recorded_at)} · synced {formatDateTime(r.submitted_at)}
                  </p>
                </div>
                <RejectionActions id={r.id} />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
