"use client";

import { formatNaira } from "@/app/services/utils";
import type { DriveView } from "@/lib/offline/view";
import type { QueuedSale } from "./DriveApp";
import { ActivityList, BreadChips, formatDay, SentMark } from "./shared";

/** Every sale on this phone, pending ones first. Pending sales can be changed. */
export function SalesTab({
  view,
  onEditSale,
}: {
  view: DriveView;
  onEditSale: (item: QueuedSale) => void;
}) {
  const customerNames = new Map(view.customers.map((c) => [c.id, c.name]));

  function edit(id: string) {
    const item = view.queue.find((i): i is QueuedSale => i.kind === "sale" && i.id === id);
    if (item) onEditSale(item);
  }

  return (
    <section>
      <h2 className="mb-2 text-sm font-semibold">Sales</h2>
      <ActivityList items={view.sales} empty="No sales yet." onEdit={(s) => edit(s.id)}>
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
  );
}
