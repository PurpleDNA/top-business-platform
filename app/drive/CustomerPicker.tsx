"use client";

import { useState } from "react";
import { CircleCheck, Search, UserPlus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { notify, messages } from "@/lib/notifications";
import { enqueue, itemBase } from "@/lib/outbox/client";
import { searchCustomers } from "@/lib/offline/replica";
import type { ViewCustomer } from "@/lib/offline/view";
import { StateBadge } from "./shared";

/** Queue a new customer and return it as the app will show it. */
export async function addCustomer(
  userId: string,
  fields: { name: string; phone: string; initialDebt: number }
): Promise<ViewCustomer> {
  const base = itemBase(userId);
  const payload = {
    name: fields.name.trim(),
    phone_number: fields.phone.trim() || null,
    initial_debt: fields.initialDebt,
  };
  await enqueue({ ...base, kind: "customer", payload });
  return {
    id: base.id,
    ...payload,
    sales_debt: 0,
    total_debt: payload.initial_debt,
    has_debt: payload.initial_debt > 0,
    created_at: base.recorded_at,
    updated_at: base.recorded_at,
    state: "pending",
    debt: payload.initial_debt,
  };
}

export function AddCustomerForm({
  userId,
  initialName = "",
  onAdded,
  onCancel,
}: {
  userId: string;
  initialName?: string;
  onAdded: (customer: ViewCustomer) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [phone, setPhone] = useState("");
  const [debt, setDebt] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!name.trim()) {
      notify.error("Enter the customer's name.");
      return;
    }
    const initialDebt = Number(debt || 0);
    if (!Number.isFinite(initialDebt) || initialDebt < 0) {
      notify.error("Enter a valid previous debt (or leave it empty).");
      return;
    }
    setSaving(true);
    try {
      const customer = await addCustomer(userId, { name, phone, initialDebt });
      notify.success(messages.offline.customerSaved);
      onAdded(customer);
    } catch {
      notify.error(messages.offline.queueFailed);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2 rounded-md border-2 border-primary p-3">
      <p className="text-base font-bold">New customer</p>
      <Input placeholder="Name" value={name} onChange={(e) => setName(e.target.value)} />
      <Input
        placeholder="Phone (optional)"
        inputMode="tel"
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
      />
      <Input
        placeholder="Previous debt, if any"
        type="number"
        inputMode="decimal"
        className="no-spinners"
        value={debt}
        onChange={(e) => setDebt(e.target.value)}
      />
      <div className="flex gap-2">
        <Button type="button" onClick={save} disabled={saving} className="flex-1 cursor-pointer">
          Save customer
        </Button>
        <Button type="button" variant="outline" onClick={onCancel} className="cursor-pointer">
          Cancel
        </Button>
      </div>
    </div>
  );
}

/** Search the local customer list, or add a new customer inline. */
export function CustomerPicker({
  customers,
  value,
  onChange,
  userId,
}: {
  customers: ViewCustomer[];
  value: ViewCustomer | null;
  onChange: (customer: ViewCustomer | null) => void;
  userId: string;
}) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);

  if (value) {
    return (
      <div className="flex items-center gap-3 rounded-md border-2 border-blue-600 bg-blue-200 px-3 py-3 dark:border-blue-400 dark:bg-blue-900">
        <CircleCheck size={28} className="shrink-0 text-blue-700 dark:text-blue-300" />
        <p className="min-w-0 flex-1 break-words text-lg font-bold leading-tight">
          {value.name} <StateBadge state={value.state} />
        </p>
        <Button
          type="button"
          variant="outline"
          onClick={() => onChange(null)}
          className="shrink-0 border-blue-600/50 bg-transparent font-normal cursor-pointer dark:border-blue-300/50 dark:bg-transparent"
        >
          Change
        </Button>
      </div>
    );
  }

  if (adding) {
    return (
      <AddCustomerForm
        userId={userId}
        initialName={query}
        onAdded={(customer) => {
          setAdding(false);
          setQuery("");
          onChange(customer);
        }}
        onCancel={() => setAdding(false)}
      />
    );
  }

  const results = searchCustomers(customers, query, 8);
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search
          size={18}
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-primary"
        />
        <Input
          placeholder="Search customer by name"
          className="h-14 border-[3px] bg-primary/10 pl-10 font-semibold dark:bg-primary/20"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {query.trim() && (
        <>
          {results.length > 0 && (
            <div className="divide-y-2 divide-foreground/25 overflow-hidden rounded-md border-2 border-foreground/50">
              {results.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => onChange(c)}
                  className="block w-full px-4 py-5 text-left hover:bg-primary/10 active:bg-primary/25 cursor-pointer"
                >
                  <span className="block break-words text-base font-bold">
                    {c.name} <StateBadge state={c.state} />
                  </span>
                  {/* Tells apart customers with the same name. */}
                  {c.phone_number && (
                    <span className="block text-sm text-muted-foreground">{c.phone_number}</span>
                  )}
                </button>
              ))}
            </div>
          )}
          {/* Apart from the list, so it isn't tapped instead of a customer. */}
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="mt-4 flex w-full items-center gap-2 rounded-md border-2 border-dashed border-primary px-4 py-3 text-left text-sm font-semibold hover:bg-primary/10 cursor-pointer"
          >
            <UserPlus size={18} className="shrink-0 text-primary" /> Add &quot;{query.trim()}&quot; as
            a new customer
          </button>
        </>
      )}
    </div>
  );
}
