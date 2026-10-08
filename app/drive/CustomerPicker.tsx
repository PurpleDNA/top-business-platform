"use client";

import { useState } from "react";
import { UserPlus, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { notify, messages } from "@/lib/notifications";
import { enqueue, itemBase } from "@/lib/outbox/client";
import { searchCustomers } from "@/lib/offline/replica";
import { formatNaira } from "@/app/services/utils";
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
    <div className="space-y-2 rounded-md border p-3">
      <p className="text-sm font-semibold">New customer</p>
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
      <div className="flex items-center justify-between rounded-md border px-3 py-2">
        <div>
          <p className="font-semibold">
            {value.name} <StateBadge state={value.state} />
          </p>
          <p className="text-xs text-muted-foreground">Owes {formatNaira(value.debt)}</p>
        </div>
        <button
          type="button"
          onClick={() => onChange(null)}
          className="rounded-md p-1 hover:bg-muted cursor-pointer"
          title="Change customer"
        >
          <X size={16} />
        </button>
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
      <Input
        placeholder="Search customer by name or phone"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {query.trim() && (
        <div className="divide-y rounded-md border">
          {results.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => onChange(c)}
              className="flex w-full items-center justify-between px-3 py-2 text-left hover:bg-muted cursor-pointer"
            >
              <span>
                {c.name} <StateBadge state={c.state} />
              </span>
              <span className="text-xs text-muted-foreground">{formatNaira(c.debt)}</span>
            </button>
          ))}
          <button
            type="button"
            onClick={() => setAdding(true)}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-primary hover:bg-muted cursor-pointer"
          >
            <UserPlus size={16} /> Add &quot;{query.trim()}&quot; as a new customer
          </button>
        </div>
      )}
    </div>
  );
}
