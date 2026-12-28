"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { notify, messages } from "@/lib/notifications";
import { enqueue, itemBase } from "@/lib/outbox/client";
import { formatNaira } from "@/app/services/utils";
import type { DriveView } from "@/lib/offline/view";
import { ActivityList, CenteredForm, formatDay, ProductionPicker, SentMark } from "./shared";

export function ExpensesTab({ view, userId }: { view: DriveView; userId: string }) {
  const [productionId, setProductionId] = useState(view.openProductions[0]?.id ?? "");
  const [expense, setExpense] = useState("");
  const [amount, setAmount] = useState("");
  const [saving, setSaving] = useState(false);

  const total = view.expenses
    .filter((e) => e.production_id === productionId)
    .reduce((sum, e) => sum + e.amount, 0);

  async function save() {
    const value = Number(amount || 0);
    if (!productionId) return notify.error("Pick a production.");
    if (!expense.trim()) return notify.error("Say what the expense was for.");
    if (!Number.isFinite(value) || value <= 0) return notify.error("Enter a valid amount.");

    setSaving(true);
    try {
      await enqueue({
        ...itemBase(userId),
        kind: "expense",
        payload: { production_id: productionId, expense: expense.trim(), amount: value },
      });
      notify.success(messages.offline.expenseSaved);
      setExpense("");
      setAmount("");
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
          <Label>Production</Label>
          <ProductionPicker
            productions={view.openProductions}
            value={productionId}
            onChange={setProductionId}
          />
        </section>

        {productionId && (
          <section className="space-y-2">
            <Input
              placeholder="What was it for? (fuel, loading…)"
              value={expense}
              onChange={(e) => setExpense(e.target.value)}
            />
            <Input
              type="number"
              inputMode="decimal"
              placeholder="Amount"
              className="no-spinners"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <Button
              type="button"
              onClick={save}
              disabled={saving}
              className="w-full py-6 text-base font-bungee cursor-pointer"
            >
              Save expense
            </Button>
            <p className="text-center text-xs text-muted-foreground">
              Spent on this production: {formatNaira(total)}
            </p>
          </section>
        )}
      </CenteredForm>

      <section>
        <h2 className="mb-2 text-sm font-semibold">Expenses</h2>
        <ActivityList items={view.expenses} empty="No expenses yet.">
          {(e) => (
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0">
                <span className="break-words font-medium">{e.expense}</span>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  {formatDay(e.created_at)} <SentMark state={e.state} />
                </span>
              </span>
              <span>{formatNaira(e.amount)}</span>
            </div>
          )}
        </ActivityList>
      </section>
    </div>
  );
}
