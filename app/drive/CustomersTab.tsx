"use client";

import { useState } from "react";
import { ChevronLeft, UserPlus } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { searchCustomers } from "@/lib/offline/replica";
import { formatNaira } from "@/app/services/utils";
import type { DriveView, ViewCustomer } from "@/lib/offline/view";
import { AddCustomerForm } from "./CustomerPicker";
import { BreadChips, deletePending, EmptyState, formatDay, StateBadge } from "./shared";

export function CustomersTab({
  view,
  userId,
  onRecordPayment,
}: {
  view: DriveView;
  userId: string;
  onRecordPayment: (customerId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const selected = view.customers.find((c) => c.id === selectedId) ?? null;
  if (selected) {
    return (
      <CustomerDetail
        customer={selected}
        view={view}
        onBack={() => setSelectedId(null)}
        onRecordPayment={() => onRecordPayment(selected.id)}
      />
    );
  }

  const list = query.trim() ? searchCustomers(view.customers, query, 50) : view.customers;

  return (
    <div className="space-y-3">
      {adding ? (
        <AddCustomerForm
          userId={userId}
          initialName={query}
          onAdded={(c) => {
            setAdding(false);
            setQuery("");
            setSelectedId(c.id);
          }}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <div className="flex gap-2">
          <Input
            placeholder={`Search ${view.customers.length} customers`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <Button
            type="button"
            variant="outline"
            onClick={() => setAdding(true)}
            className="cursor-pointer"
            title="Add customer"
          >
            <UserPlus size={18} />
          </Button>
        </div>
      )}

      {list.length === 0 ? (
        <EmptyState>No customers match &quot;{query}&quot;.</EmptyState>
      ) : (
        <div className="divide-y rounded-md border">
          {list.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setSelectedId(c.id)}
              className="flex w-full items-center justify-between px-3 py-3 text-left hover:bg-muted cursor-pointer"
            >
              <span>
                <span className="font-medium">{c.name}</span> <StateBadge state={c.state} />
                {c.phone_number && (
                  <span className="block text-xs text-muted-foreground">{c.phone_number}</span>
                )}
              </span>
              <span className={`text-sm ${c.debt > 0 ? "text-red-600 font-semibold" : "text-muted-foreground"}`}>
                {formatNaira(c.debt)}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function CustomerDetail({
  customer,
  view,
  onBack,
  onRecordPayment,
}: {
  customer: ViewCustomer;
  view: DriveView;
  onBack: () => void;
  onRecordPayment: () => void;
}) {
  const sales = view.sales.filter((s) => s.customer_id === customer.id);
  const payments = view.payments.filter((p) => p.customer_id === customer.id);

  return (
    <div className="space-y-4">
      <button type="button" onClick={onBack} className="flex items-center gap-1 text-sm cursor-pointer">
        <ChevronLeft size={16} /> Customers
      </button>

      <div className="rounded-md border p-4">
        <p className="text-lg font-semibold">
          {customer.name} <StateBadge state={customer.state} />
        </p>
        {customer.phone_number && <p className="text-sm text-muted-foreground">{customer.phone_number}</p>}
        <p className="mt-3 text-sm text-muted-foreground">Owes</p>
        <p className={`text-2xl font-bold ${customer.debt > 0 ? "text-red-600" : ""}`}>
          {formatNaira(customer.debt)}
        </p>
        {customer.debt > 0 && (
          <Button type="button" onClick={onRecordPayment} className="mt-3 w-full cursor-pointer">
            Record payment
          </Button>
        )}
        {customer.state !== "synced" && (
          <Button
            type="button"
            variant="outline"
            disabled={customer.state === "sending"}
            onClick={() => void deletePending(customer.id)}
            className="mt-3 w-full text-red-600 cursor-pointer"
          >
            Delete customer
          </Button>
        )}
      </div>

      <section>
        <h2 className="mb-2 text-sm font-semibold">Recent sales</h2>
        {sales.length === 0 ? (
          <EmptyState>No sales in the current productions.</EmptyState>
        ) : (
          <div className="divide-y rounded-md border">
            {sales.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="space-y-1">
                  <BreadChips quantity={s.quantity} prices={view.prices} />
                  <span className="block text-xs text-muted-foreground">
                    {formatDay(s.created_at)} <StateBadge state={s.state} />
                  </span>
                </span>
                <span className="text-right">
                  {formatNaira(s.amount)}
                  {s.owed > 0 && <span className="block text-xs text-red-600">owes {formatNaira(s.owed)}</span>}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-2 text-sm font-semibold">Recent payments</h2>
        {payments.length === 0 ? (
          <EmptyState>No payments in the current productions.</EmptyState>
        ) : (
          <div className="divide-y rounded-md border">
            {payments.map((p) => (
              <div key={p.id} className="flex items-center justify-between px-3 py-2 text-sm">
                <span>
                  {formatDay(p.paid_at)} <StateBadge state={p.state} />
                </span>
                <span>{formatNaira(p.amount)}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      <p className="text-center text-xs text-muted-foreground">
        Older history is available online in the dashboard.
      </p>
    </div>
  );
}
