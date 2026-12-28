"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { notify, messages } from "@/lib/notifications";
import { enqueue, itemBase, QueueEditError, updateQueued } from "@/lib/outbox/client";
import { getColorClasses } from "@/lib/utils";
import { formatNaira } from "@/app/services/utils";
import type { DriveView, ViewCustomer } from "@/lib/offline/view";
import type { QueuedSale } from "./DriveApp";
import { CustomerPicker } from "./CustomerPicker";
import { ProductionPicker } from "./shared";

export function SellTab({
  view,
  userId,
  editing,
  onDoneEditing,
}: {
  view: DriveView;
  userId: string;
  /** A queued (unsynced) sale being edited; null for a new sale. */
  editing: QueuedSale | null;
  onDoneEditing: () => void;
}) {
  const [productionId, setProductionId] = useState(
    editing?.payload.production_id ?? view.openProductions[0]?.id ?? ""
  );
  const [customer, setCustomer] = useState<ViewCustomer | null>(
    editing ? (view.customers.find((c) => c.id === editing.payload.customer_id) ?? null) : null
  );
  const [qty, setQty] = useState<Record<string, string>>(
    editing
      ? Object.fromEntries(Object.entries(editing.payload.quantity).map(([k, v]) => [k, String(v)]))
      : {}
  );
  const editingPaidInFull = editing ? editing.payload.amount_paid >= editing.payload.amount : false;
  const [paidInFull, setPaidInFull] = useState(editingPaidInFull);
  const [amountPaid, setAmountPaid] = useState(
    editing && !editingPaidInFull ? String(editing.payload.amount_paid || "") : ""
  );
  const [saving, setSaving] = useState(false);

  const production = view.productions.find((p) => p.id === productionId) ?? null;
  const colors = Object.keys(view.prices);

  // Stock left for this sale: local remaining, plus what this sale itself
  // already took if we're editing it.
  const available = (color: string) => {
    const left = production?.remaining[color] ?? 0;
    const own =
      editing && editing.payload.production_id === productionId
        ? (editing.payload.quantity[color] ?? 0)
        : 0;
    return left + own;
  };

  const quantity = Object.fromEntries(
    colors.map((c) => [c, Math.max(0, Math.floor(Number(qty[c] || 0)))])
  ) as Record<string, number>;
  const amount = colors.reduce((sum, c) => sum + quantity[c] * view.prices[c], 0);
  const paid = paidInFull ? amount : Number(amountPaid || 0);
  const overStock = colors.filter((c) => quantity[c] > available(c));
  const overPaid = paid > amount;

  function reset() {
    setCustomer(null);
    setQty({});
    setPaidInFull(false);
    setAmountPaid("");
  }

  async function save() {
    if (!production) return notify.error("Pick a production.");
    if (!customer) return notify.error("Pick or add a customer.");
    if (amount <= 0) return notify.error(messages.sale.invalidAmount);
    if (overStock.length > 0) return notify.error(`Not enough ${overStock.join(", ")} left.`);
    if (overPaid || !Number.isFinite(paid) || paid < 0) return notify.error(messages.sale.overpayment);

    const payload = {
      customer_id: customer.id,
      production_id: production.id,
      amount,
      amount_paid: paid,
      quantity: Object.fromEntries(Object.entries(quantity).filter(([, q]) => q > 0)),
    };
    // A sale for a customer who hasn't synced yet must go after them.
    const depends_on = customer.state === "synced" ? undefined : customer.id;

    setSaving(true);
    try {
      if (editing) {
        await updateQueued<QueuedSale>(editing.id, { payload, depends_on });
        notify.success(messages.offline.saleUpdated);
        onDoneEditing();
      } else {
        await enqueue({ ...itemBase(userId), kind: "sale", depends_on, payload });
        notify.success(messages.offline.saleSaved);
        reset();
      }
    } catch (error) {
      notify.error(error instanceof QueueEditError ? error.message : messages.offline.queueFailed);
    } finally {
      setSaving(false);
    }
  }

  if (colors.length === 0) {
    return (
      <p className="rounded-md border border-dashed p-4 text-sm">
        No bread prices on this phone yet. Connect to the internet once to update.
      </p>
    );
  }

  return (
    <div className="space-y-5">
      {editing && (
        <div className="flex items-center justify-between rounded-md bg-amber-100 px-3 py-2 text-sm text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">
          Changing a pending sale
          <button type="button" className="underline cursor-pointer" onClick={onDoneEditing}>
            Cancel
          </button>
        </div>
      )}

      <section className="space-y-2">
        <Label>Production</Label>
        <ProductionPicker
          productions={view.openProductions}
          value={productionId}
          onChange={setProductionId}
        />
      </section>

      {production && (
        <section
          className="grid gap-2"
          // Up to 5 breads share one line; a 6th starts a second line.
          style={{ gridTemplateColumns: `repeat(${Math.min(colors.length, 5)}, minmax(0, 1fr))` }}
        >
          {colors.map((color) => {
            const classes = getColorClasses(color);
            const over = quantity[color] > available(color);
            return (
              <div key={color} className="flex min-w-0 flex-col items-center gap-1">
                <span className="max-w-full truncate text-sm capitalize">{color}</span>
                <Input
                  type="number"
                  inputMode="numeric"
                  value={qty[color] ?? ""}
                  onChange={(e) => setQty((prev) => ({ ...prev, [color]: e.target.value }))}
                  className={`h-14 w-full px-1 text-center text-lg md:text-lg no-spinners ${classes.bg} ${classes.darkBg} ${
                    over ? "border-2 border-red-500" : ""
                  }`}
                />
                <span className={`whitespace-nowrap text-xs ${over ? "text-red-500" : "text-muted-foreground"}`}>
                  {available(color)} left
                </span>
              </div>
            );
          })}
        </section>
      )}

      <section className="space-y-2">
        <Label>Customer</Label>
        <CustomerPicker
          customers={view.customers}
          value={customer}
          onChange={setCustomer}
          userId={userId}
        />
      </section>

      <section className="space-y-3 rounded-md border p-3">
        <div className="flex items-center justify-between text-lg font-semibold">
          <span>Total</span>
          <span>{formatNaira(amount)}</span>
        </div>
        {/* The whole row is the button, not just the switch. */}
        <Label
          htmlFor="paid-in-full"
          className="flex cursor-pointer items-center justify-between rounded-md bg-muted px-3 py-3"
        >
          Paid in full
          <Switch
            id="paid-in-full"
            checked={paidInFull}
            onCheckedChange={setPaidInFull}
            className="data-[state=unchecked]:bg-muted-foreground/40"
          />
        </Label>
        {!paidInFull && (
          <div className="space-y-1">
            <Input
              type="number"
              inputMode="decimal"
              placeholder="Amount paid now"
              className={`no-spinners ${overPaid ? "border-red-500" : ""}`}
              value={amountPaid}
              onChange={(e) => setAmountPaid(e.target.value)}
            />
            <p className={`text-xs ${overPaid ? "text-red-500" : "text-muted-foreground"}`}>
              {overPaid
                ? messages.sale.overpayment
                : `Remaining: ${formatNaira(Math.max(0, amount - paid))}`}
            </p>
          </div>
        )}
      </section>

      <Button
        type="button"
        onClick={save}
        disabled={saving || !production}
        className="w-full py-6 text-base font-bungee cursor-pointer"
      >
        {editing ? "Update sale" : "Save sale"}
      </Button>
    </div>
  );
}
