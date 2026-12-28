"use client";

import { formatNaira } from "@/app/services/utils";
import type { DriveView, ViewSale } from "@/lib/offline/view";
import type { QueuedSale } from "./DriveApp";
import {
  ActivityList,
  BreadChips,
  EmptyState,
  formatDay,
  productionLabel,
  SentMark,
} from "./shared";

/**
 * Every sale on this phone, grouped by production (newest first), pending ones
 * on top of each group. Pending sales can be changed.
 */
export function SalesTab({
  view,
  onEditSale,
}: {
  view: DriveView;
  onEditSale: (item: QueuedSale) => void;
}) {
  const customerNames = new Map(view.customers.map((c) => [c.id, c.name]));

  const groups: { id: string; title: string; sales: ViewSale[] }[] = view.productions.map((p) => ({
    id: p.id,
    title: p.open ? productionLabel(p) : `${productionLabel(p)} · closed`,
    sales: view.sales.filter((s) => s.production_id === p.id),
  }));
  // A pending sale can outlive its production on this phone; never hide it.
  const known = new Set(view.productions.map((p) => p.id));
  groups.push({
    id: "other",
    title: "Older production",
    sales: view.sales.filter((s) => !known.has(s.production_id)),
  });
  const shown = groups.filter((g) => g.sales.length > 0);

  function edit(id: string) {
    const item = view.queue.find((i): i is QueuedSale => i.kind === "sale" && i.id === id);
    if (item) onEditSale(item);
  }

  if (shown.length === 0) return <EmptyState>No sales yet.</EmptyState>;

  return (
    <div className="space-y-6">
      {shown.map((group) => (
        <section key={group.id}>
          <h2 className="mb-2 flex justify-between gap-3 text-sm font-semibold">
            <span>{group.title}</span>
            <span>{formatNaira(group.sales.reduce((sum, s) => sum + s.amount, 0))}</span>
          </h2>
          <ActivityList items={group.sales} empty="No sales yet." onEdit={(s) => edit(s.id)}>
            {(s) => (
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <p className="break-words font-medium">
                    {customerNames.get(s.customer_id) ?? "Customer"}
                  </p>
                  <BreadChips quantity={s.quantity} prices={view.prices} />
                  <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    {formatDay(s.created_at)} <SentMark state={s.state} />
                  </p>
                </div>
                <div className="text-right">
                  {formatNaira(s.amount)}
                  {s.owed > 0 && (
                    <span className="block text-xs text-red-600">owes {formatNaira(s.owed)}</span>
                  )}
                </div>
              </div>
            )}
          </ActivityList>
        </section>
      ))}
    </div>
  );
}
