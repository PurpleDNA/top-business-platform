"use client";

import { useMemo, useState } from "react";
import {
  CircleDollarSign,
  History,
  LoaderCircle,
  LogOut,
  Receipt,
  RefreshCw,
  ShoppingBasket,
  Users,
} from "lucide-react";
import { useAuth } from "@/app/providers/auth-provider";
import { DarkModeToggle } from "@/app/components/dashboard/DarkModeToggle";
import { OutboxSync } from "@/app/components/OutboxSync";
import { useReplica } from "@/lib/offline/use-replica";
import { useQueue } from "@/lib/outbox/use-queue";
import { computeView } from "@/lib/offline/view";
import { requestSync } from "@/lib/outbox/client";
import type { QueuedItem } from "@/lib/outbox/schema";
import { BreadLoaf, OnlineDot, timeAgo, useOnline } from "./shared";
import { SellTab } from "./SellTab";
import { CustomersTab } from "./CustomersTab";
import { PayTab } from "./PayTab";
import { ExpensesTab } from "./ExpensesTab";
import { SalesTab } from "./SalesTab";

type Tab = "sell" | "expenses" | "pay" | "customers" | "sales";
export type QueuedSale = Extract<QueuedItem, { kind: "sale" }>;

/** `kinds`: the queued items counted in the tab's pending badge. */
const TABS: { id: Tab; label: string; icon: typeof Users; kinds: QueuedItem["kind"][] }[] = [
  { id: "sell", label: "Sell", icon: ShoppingBasket, kinds: [] },
  { id: "expenses", label: "Expenses", icon: Receipt, kinds: ["expense"] },
  {
    id: "pay",
    label: "Pay",
    icon: CircleDollarSign,
    kinds: ["payment_for_sale", "payment_distribute"],
  },
  { id: "customers", label: "Customers", icon: Users, kinds: ["customer"] },
  { id: "sales", label: "Sales", icon: History, kinds: ["sale"] },
];

/**
 * The offline-first driver app. Reads only from IndexedDB (the working-set copy
 * + the outbox) and writes only to the outbox; the service worker syncs.
 */
export function DriveApp() {
  const { user, loading, signOut } = useAuth();
  const replica = useReplica();
  const queued = useQueue();
  const online = useOnline();
  const [tab, setTab] = useState<Tab>("sell");
  const [editingSale, setEditingSale] = useState<QueuedSale | null>(null);
  const [payCustomerId, setPayCustomerId] = useState<string | null>(null);

  const view = useMemo(
    () => (replica && user ? computeView(replica, queued, user.id) : null),
    [replica, queued, user]
  );

  if (loading || !replica) {
    return (
      <div className="flex h-dvh items-center justify-center">
        <LoaderCircle className="animate-spin" />
      </div>
    );
  }

  if (!user || !view) {
    return (
      <div className="flex h-dvh items-center justify-center p-6 text-center text-sm">
        You&apos;re signed out. Connect to the internet and log in to use the driver app.
      </div>
    );
  }

  const neverSynced = view.lastPulledAt === null;

  return (
    <div className="flex h-dvh flex-col bg-background">
      <OutboxSync showBadge={false} />

      <header className="flex items-center justify-between gap-2 border-b px-4 py-3">
        <div>
          <h1 className="font-bungee text-lg leading-none">Top Driver</h1>
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
            <OnlineDot online={online} />
            {online ? "Online" : "Offline"} · updated {timeAgo(view.lastPulledAt)}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <DarkModeToggle variant="ghost" />
          <button
            type="button"
            onClick={() => void requestSync()}
            className="rounded-md p-2 hover:bg-muted cursor-pointer"
            title="Send and update now"
          >
            <RefreshCw size={18} />
          </button>
          <button
            type="button"
            onClick={() => void signOut()}
            className="rounded-md p-2 hover:bg-muted cursor-pointer"
            title="Sign out"
          >
            <LogOut size={18} />
          </button>
        </div>
      </header>

      {/* Keyed so every tab opens at the top, not where the last one was scrolled to. */}
      <main key={tab} className="flex-1 overflow-y-auto px-4 py-4">
        {/* Phone-width column, centered on bigger screens. */}
        <div className="mx-auto w-full max-w-md">
          {neverSynced ? (
            <div className="flex flex-col items-center gap-4 px-4 py-10 text-center">
              <BreadLoaf className="w-32" />
              <p className="text-base font-semibold">No data on this phone yet</p>
              <p className="text-sm text-muted-foreground">
                Connect to the internet once and tap <RefreshCw size={14} className="inline" />.
                After that the app works without internet.
              </p>
            </div>
          ) : tab === "sell" ? (
            <SellTab
              key={editingSale?.id ?? "new"}
              view={view}
              userId={user.id}
              editing={editingSale}
              onDoneEditing={() => {
                setEditingSale(null);
                setTab("sales");
              }}
            />
          ) : tab === "customers" ? (
            <CustomersTab
              view={view}
              userId={user.id}
              onRecordPayment={(customerId) => {
                setPayCustomerId(customerId);
                setTab("pay");
              }}
            />
          ) : tab === "pay" ? (
            <PayTab
              view={view}
              userId={user.id}
              initialCustomerId={payCustomerId}
              onSaved={() => setPayCustomerId(null)}
            />
          ) : tab === "expenses" ? (
            <ExpensesTab view={view} userId={user.id} />
          ) : (
            <SalesTab
              view={view}
              onEditSale={(item) => {
                setEditingSale(item);
                setTab("sell");
              }}
            />
          )}
        </div>
      </main>

      <nav className="border-t pb-[env(safe-area-inset-bottom)]">
        <div className="mx-auto grid max-w-md grid-cols-5">
          {TABS.map(({ id, label, icon: Icon, kinds }) => {
            const pending = view.queue.filter((i) => kinds.includes(i.kind)).length;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  if (id !== "sell") setEditingSale(null);
                  // "Record payment" picks a customer for the Pay tab once only.
                  setPayCustomerId(null);
                  setTab(id);
                }}
                className={`relative flex flex-col items-center gap-1 py-2 text-[11px] cursor-pointer ${
                  tab === id ? "text-primary font-semibold" : "text-muted-foreground"
                }`}
              >
                <Icon size={20} />
                {label}
                {pending > 0 && (
                  <span className="absolute right-3 top-1 rounded-full bg-amber-500 px-1.5 text-[10px] font-bold text-white">
                    {pending}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
