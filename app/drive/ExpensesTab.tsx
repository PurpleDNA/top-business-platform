"use client";

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { notify, messages } from "@/lib/notifications";
import { enqueue, itemBase } from "@/lib/outbox/client";
import { formatDateTime, formatNaira } from "@/app/services/utils";
import type { DriveView } from "@/lib/offline/view";
import { EmptyState, ProductionPicker, StateBadge } from "./shared";

export function ExpensesTab({ view, userId }: { view: DriveView; userId: string }) {
  const [productionId, setProductionId] = useState(view.openProductions[0]?.id ?? "");
  const [expense, setExpense] = useState("");
  const [amount, setAmount] = useState("");
  const [saving, setSaving] = useState(false);

  const expenses = view.expenses.filter((e) => e.production_id === productionId);
  const total = expenses.reduce((sum, e) => sum + e.amount, 0);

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
      <section className="space-y-2">
        <Label>Production</Label>
        <ProductionPicker
          productions={view.openProductions}
          value={productionId}
          onChange={setProductionId}
        />
      </section>

      {productionId && (
        <>
          <section className="space-y-2">
            <Input placeholder="What was it for? (fuel, loading…)" value={expense} onChange={(e) => setExpense(e.target.value)} />
            <Input
              type="number"
              inputMode="decimal"
              placeholder="Amount"
              className="no-spinners"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <Button type="button" onClick={save} disabled={saving} className="w-full cursor-pointer">
              Save expense
            </Button>
          </section>

          <section>
            <h2 className="mb-2 flex justify-between text-sm font-semibold">
              <span>Expenses for this production</span>
              <span>{formatNaira(total)}</span>
            </h2>
            {expenses.length === 0 ? (
              <EmptyState>No expenses yet.</EmptyState>
            ) : (
              <div className="divide-y rounded-md border">
                {expenses.map((e) => (
                  <div key={e.id} className="flex items-center justify-between px-3 py-2 text-sm">
                    <span>
                      {e.expense} <StateBadge state={e.state} />
                      <span className="block text-xs text-muted-foreground">{formatDateTime(e.created_at)}</span>
                    </span>
                    <span>{formatNaira(e.amount)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
