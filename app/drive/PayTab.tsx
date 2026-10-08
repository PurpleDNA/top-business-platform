"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { notify, messages } from "@/lib/notifications";
import { enqueue, itemBase } from "@/lib/outbox/client";
import { formatDateTime, formatNaira } from "@/app/services/utils";
import type { DriveView, ViewCustomer } from "@/lib/offline/view";
import { CustomerPicker } from "./CustomerPicker";
import { StateBadge } from "./shared";

export function PayTab({
  view,
  userId,
  initialCustomerId,
}: {
  view: DriveView;
  userId: string;
  initialCustomerId: string | null;
}) {
  const [customer, setCustomer] = useState<ViewCustomer | null>(
    view.customers.find((c) => c.id === initialCustomerId) ?? null
  );
  const [saleId, setSaleId] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [saving, setSaving] = useState(false);

  // Fresh figures for the chosen customer (the view updates as things sync).
  const current = customer ? (view.customers.find((c) => c.id === customer.id) ?? customer) : null;
  const unpaidSales = current
    ? view.sales.filter((s) => s.customer_id === current.id && s.owed > 0)
    : [];
  const sale = unpaidSales.find((s) => s.id === saleId) ?? null;
  const limit = sale ? sale.owed : (current?.debt ?? 0);
  const value = Number(amount || 0);

  async function save() {
    if (!current) return notify.error("Pick a customer.");
    if (!Number.isFinite(value) || value <= 0) return notify.error(messages.payment.invalidAmount);
    if (value > limit) return notify.error(`That's more than the ${formatNaira(limit)} owed.`);

    // Payments are booked against the current open production, like the dashboard does.
    const productionId = view.openProductions[0]?.id ?? null;
    const base = itemBase(userId);
    setSaving(true);
    try {
      if (sale) {
        await enqueue({
          ...base,
          kind: "payment_for_sale",
          // Must go after the sale (or its customer) if those haven't synced yet.
          depends_on: sale.state !== "synced" ? sale.id : current.state !== "synced" ? current.id : undefined,
          payload: {
            customer_id: current.id,
            sale_id: sale.id,
            amount_paid: value,
            production_id: productionId,
          },
        });
      } else {
        await enqueue({
          ...base,
          kind: "payment_distribute",
          depends_on: current.state !== "synced" ? current.id : undefined,
          payload: { customer_id: current.id, amount_paid: value, production_id: productionId },
        });
      }
      notify.success(messages.offline.paymentSaved);
      setCustomer(null);
      setSaleId(null);
      setAmount("");
    } catch {
      notify.error(messages.offline.queueFailed);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <section className="space-y-2">
        <Label>Customer</Label>
        <CustomerPicker
          customers={view.customers}
          value={current}
          onChange={(c) => {
            setCustomer(c);
            setSaleId(null);
          }}
          userId={userId}
        />
      </section>

      {current && (
        <section className="space-y-2">
          <Label>Pay towards</Label>
          <div className="divide-y rounded-md border">
            <label className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer">
              <input type="radio" checked={saleId === null} onChange={() => setSaleId(null)} />
              <span>
                Oldest debts first
                <span className="block text-xs text-muted-foreground">
                  Total owed {formatNaira(current.debt)}
                </span>
              </span>
            </label>
            {unpaidSales.map((s) => (
              <label key={s.id} className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer">
                <input type="radio" checked={saleId === s.id} onChange={() => setSaleId(s.id)} />
                <span className="flex-1">
                  Sale of {formatNaira(s.amount)} <StateBadge state={s.state} />
                  <span className="block text-xs text-muted-foreground">{formatDateTime(s.created_at)}</span>
                </span>
                <span className="text-red-600">{formatNaira(s.owed)}</span>
              </label>
            ))}
          </div>
        </section>
      )}

      <section className="space-y-1">
        <Label>Amount</Label>
        <Input
          type="number"
          inputMode="decimal"
          className={`no-spinners ${value > limit ? "border-red-500" : ""}`}
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
        {current && (
          <p className={`text-xs ${value > limit ? "text-red-500" : "text-muted-foreground"}`}>
            Up to {formatNaira(limit)}
          </p>
        )}
      </section>

      <Button
        type="button"
        onClick={save}
        disabled={saving || !current}
        className="w-full py-6 text-base font-bungee cursor-pointer"
      >
        Save payment
      </Button>
    </div>
  );
}
