"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { notify, messages } from "@/lib/notifications";
import { enqueue, itemBase } from "@/lib/outbox/client";
import { formatNaira } from "@/app/services/utils";
import type { DriveView, ViewCustomer } from "@/lib/offline/view";
import { CustomerPicker } from "./CustomerPicker";
import { ActivityList, CenteredForm, formatDay, SentMark } from "./shared";

/** Every payment clears the customer's oldest debts first. */
export function PayTab({
  view,
  userId,
  initialCustomerId,
  onSaved,
}: {
  view: DriveView;
  userId: string;
  initialCustomerId: string | null;
  onSaved: () => void;
}) {
  const [customer, setCustomer] = useState<ViewCustomer | null>(
    view.customers.find((c) => c.id === initialCustomerId) ?? null
  );
  const [amount, setAmount] = useState("");
  const [saving, setSaving] = useState(false);

  // Fresh figures for the chosen customer (the view updates as things send).
  const current = customer ? (view.customers.find((c) => c.id === customer.id) ?? customer) : null;
  const owed = current?.debt ?? 0;
  const value = Number(amount || 0);

  // Money paid at the time of a sale is shown on that sale (Sales page).
  const payments = view.payments.filter((p) => !p.with_sale);
  const customerNames = new Map(view.customers.map((c) => [c.id, c.name]));

  async function save() {
    if (!current) return notify.error("Pick a customer.");
    if (!Number.isFinite(value) || value <= 0) return notify.error(messages.payment.invalidAmount);
    if (value > owed) return notify.error(`That's more than the ${formatNaira(owed)} owed.`);

    setSaving(true);
    try {
      await enqueue({
        ...itemBase(userId),
        kind: "payment_distribute",
        // Must go after the customer if they haven't been sent yet. Their
        // pending sales are earlier in the queue, so they're sent first anyway.
        depends_on: current.state !== "synced" ? current.id : undefined,
        payload: {
          customer_id: current.id,
          amount_paid: value,
          // Booked against the current open production, like the dashboard does.
          production_id: view.openProductions[0]?.id ?? null,
        },
      });
      notify.success(messages.offline.paymentSaved);
      setCustomer(null);
      setAmount("");
      onSaved();
    } catch {
      notify.error(messages.offline.queueFailed);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <CenteredForm>
        <section className="space-y-2">
          <Label>Customer</Label>
          <CustomerPicker
            customers={view.customers}
            value={current}
            onChange={setCustomer}
            userId={userId}
          />
        </section>

        {current && (
          <section className="rounded-md border p-3 text-center">
            <p className="text-sm text-muted-foreground">Owes</p>
            <p className="text-2xl font-bold">{formatNaira(owed)}</p>
          </section>
        )}

        <section className="space-y-1">
          <Label>Amount paid</Label>
          <Input
            type="number"
            inputMode="decimal"
            className={`py-6 text-lg md:text-lg no-spinners ${value > owed ? "border-red-500" : ""}`}
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />
          {current && value > owed && (
            <p className="text-xs text-red-500">More than they owe.</p>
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
      </CenteredForm>

      <section>
        <h2 className="mb-2 text-sm font-semibold">Payments</h2>
        <ActivityList items={payments} empty="No payments yet.">
          {(p) => (
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0">
                <span className="break-words font-medium">
                  {customerNames.get(p.customer_id) ?? "Customer"}
                </span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  {formatDay(p.paid_at)} <SentMark state={p.state} />
                </span>
              </span>
              <span>{formatNaira(p.amount)}</span>
            </div>
          )}
        </ActivityList>
      </section>
    </div>
  );
}
