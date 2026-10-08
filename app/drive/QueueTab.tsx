"use client";

import { Pencil, Trash2 } from "lucide-react";
import { notify, messages } from "@/lib/notifications";
import { QueueEditError, removeQueued } from "@/lib/outbox/client";
import { formatDateTime, formatNaira } from "@/app/services/utils";
import type { QueuedItem } from "@/lib/outbox/schema";
import type { DriveView } from "@/lib/offline/view";
import type { QueuedSale } from "./DriveApp";
import { EmptyState, StateBadge } from "./shared";

function describe(item: QueuedItem, view: DriveView): { title: string; detail: string } {
  const customerName = (id: string) => view.customers.find((c) => c.id === id)?.name ?? "Unknown customer";
  switch (item.kind) {
    case "sale":
      return {
        title: `Sale · ${customerName(item.payload.customer_id)}`,
        detail: `${Object.entries(item.payload.quantity)
          .map(([color, q]) => `${q} ${color}`)
          .join(", ")} · ${formatNaira(item.payload.amount)} (paid ${formatNaira(item.payload.amount_paid)})`,
      };
    case "payment_for_sale":
    case "payment_distribute":
      return {
        title: `Payment · ${customerName(item.payload.customer_id)}`,
        detail: formatNaira(item.payload.amount_paid),
      };
    case "customer":
      return {
        title: `New customer · ${item.payload.name}`,
        detail: item.payload.phone_number ?? "No phone",
      };
    case "expense":
      return { title: `Expense · ${item.payload.expense}`, detail: formatNaira(item.payload.amount) };
  }
}

export function QueueTab({
  view,
  onEditSale,
}: {
  view: DriveView;
  onEditSale: (item: QueuedSale) => void;
}) {
  async function remove(item: QueuedItem) {
    if (!window.confirm("Delete this unsynced item? It will never reach the server.")) return;
    try {
      await removeQueued(item.id);
      notify.success(messages.offline.itemDeleted);
    } catch (error) {
      notify.error(error instanceof QueueEditError ? error.message : messages.offline.queueFailed);
    }
  }

  if (view.queue.length === 0) {
    return <EmptyState>Everything is synced.</EmptyState>;
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">
        These are saved on this phone and sync automatically when you&apos;re online. You can still
        change or delete them until they sync.
      </p>
      <div className="divide-y rounded-md border">
        {view.queue.map((item) => {
          const { title, detail } = describe(item, view);
          const locked = item.status === "sending";
          return (
            <div key={item.id} className="flex items-center gap-2 px-3 py-3">
              <div className="flex-1 text-sm">
                <p className="font-medium">
                  {title} <StateBadge state={locked ? "sending" : "pending"} />
                </p>
                <p className="text-xs text-muted-foreground">{detail}</p>
                <p className="text-xs text-muted-foreground">{formatDateTime(item.recorded_at)}</p>
              </div>
              {item.kind === "sale" && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => onEditSale(item)}
                  className="rounded-md p-2 hover:bg-muted disabled:opacity-40 cursor-pointer"
                  title="Edit"
                >
                  <Pencil size={16} />
                </button>
              )}
              <button
                type="button"
                disabled={locked}
                onClick={() => void remove(item)}
                className="rounded-md p-2 text-red-600 hover:bg-muted disabled:opacity-40 cursor-pointer"
                title="Delete"
              >
                <Trash2 size={16} />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
