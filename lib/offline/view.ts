import type { QueuedItem } from "@/lib/outbox/schema";
import type {
  Replica,
  ReplicaCustomer,
  ReplicaProduction,
} from "./replica";

// What the driver app shows: the server's last snapshot (read-only) with the
// device's queued changes laid on top. Nothing here is written back anywhere;
// after each sync the snapshot is replaced and this is recomputed, so local
// figures can't drift from the server's (docs/adr/0001-offline-first-driver-app.md).

export type SyncState = "synced" | "pending" | "sending";

export type ViewCustomer = ReplicaCustomer & {
  state: SyncState;
  /** Server debt +/- queued sales and payments. */
  debt: number;
};

export type ViewProduction = ReplicaProduction & {
  /** Server remaining_bread minus queued sales. */
  remaining: Record<string, number>;
  /** 1 for the first production of its day, 2 for the second, ... */
  day_number: number;
};

export type ViewSale = {
  id: string;
  customer_id: string;
  production_id: string;
  amount: number;
  amount_paid: number;
  /** Still owed on this sale, after queued payments against it. */
  owed: number;
  quantity: Record<string, number>;
  created_at: string;
  state: SyncState;
};

export type ViewPayment = {
  id: string;
  customer_id: string;
  sale_id: string | null;
  /** Paid at the moment of the sale, so it's already shown on the sale itself. */
  with_sale: boolean;
  amount: number;
  paid_at: string;
  state: SyncState;
};

export type ViewExpense = {
  id: string;
  production_id: string | null;
  expense: string;
  amount: number;
  created_at: string;
  state: SyncState;
};

export type DriveView = {
  customers: ViewCustomer[];
  productions: ViewProduction[];
  openProductions: ViewProduction[];
  sales: ViewSale[];
  payments: ViewPayment[];
  expenses: ViewExpense[];
  prices: Record<string, number>;
  /** This user's unsynced items (rejected ones excluded), oldest first. */
  queue: QueuedItem[];
  lastPulledAt: number | null;
};

const num = (v: unknown) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Not sent yet first, then latest first. */
const byLatest =
  <T extends { state: SyncState }>(when: (row: T) => string) =>
  (a: T, b: T) =>
    Number(a.state === "synced") - Number(b.state === "synced") || when(b).localeCompare(when(a));

const stateOf = (item: QueuedItem): SyncState =>
  item.status === "sent" ? "synced" : item.status === "sending" ? "sending" : "pending";

export function computeView(replica: Replica, queued: QueuedItem[], userId: string): DriveView {
  // Sent items stay on top of the copy until a pull includes them.
  const covered = new Set(replica.meta?.covered_ids);
  const queue = queued.filter(
    (i) => i.user_id === userId && i.status !== "rejected" && !covered.has(i.id)
  );

  // --- sales -----------------------------------------------------------
  const queuedSales = queue.filter((i) => i.kind === "sale");
  const queuedPaymentsForSale = queue.filter((i) => i.kind === "payment_for_sale");
  const paidAgainst = (saleId: string) =>
    queuedPaymentsForSale
      .filter((p) => p.payload.sale_id === saleId)
      .reduce((sum, p) => sum + p.payload.amount_paid, 0);

  const sales: ViewSale[] = [
    ...replica.sales.map((s) => ({
      id: s.id,
      customer_id: s.customer_id,
      production_id: s.production_id,
      amount: num(s.amount),
      amount_paid: num(s.amount_paid),
      owed: Math.max(0, num(s.remaining) - paidAgainst(s.id)),
      quantity: s.quantity_bought ?? {},
      created_at: s.created_at,
      state: "synced" as const,
    })),
    ...queuedSales.map((i) => ({
      id: i.id,
      customer_id: i.payload.customer_id,
      production_id: i.payload.production_id,
      amount: i.payload.amount,
      amount_paid: i.payload.amount_paid,
      owed: Math.max(0, i.payload.amount - i.payload.amount_paid - paidAgainst(i.id)),
      quantity: i.payload.quantity,
      created_at: i.recorded_at,
      state: stateOf(i),
    })),
  ].sort(byLatest((s) => s.created_at));

  // --- productions: server remaining minus queued sales ----------------
  const day = (p: ReplicaProduction) =>
    new Date(p.created_at).toLocaleDateString("en-GB", { timeZone: "Africa/Lagos" });
  const productions: ViewProduction[] = replica.productions
    .map((p) => {
      const remaining: Record<string, number> = {};
      for (const [color, qty] of Object.entries(p.remaining_bread ?? {})) remaining[color] = num(qty);
      for (const sale of queuedSales) {
        if (sale.payload.production_id !== p.id) continue;
        for (const [color, qty] of Object.entries(sale.payload.quantity)) {
          remaining[color] = (remaining[color] ?? 0) - qty;
        }
      }
      const day_number = replica.productions.filter(
        (other) => day(other) === day(p) && other.created_at <= p.created_at
      ).length;
      return { ...p, remaining, day_number };
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  // --- payments --------------------------------------------------------
  const queuedPayments = queue.filter(
    (i) => i.kind === "payment_for_sale" || i.kind === "payment_distribute"
  );
  const payments: ViewPayment[] = [
    ...replica.payments.map((p) => ({
      id: String(p.client_id ?? p.id),
      customer_id: p.customer_id,
      sale_id: p.sale_id,
      with_sale: p.type === "on_demand",
      amount: num(p.amount_paid),
      paid_at: p.paid_at,
      state: "synced" as const,
    })),
    ...queuedPayments.map((i) => ({
      id: i.id,
      customer_id: i.payload.customer_id,
      sale_id: i.kind === "payment_for_sale" ? i.payload.sale_id : null,
      with_sale: false,
      amount: i.payload.amount_paid,
      paid_at: i.recorded_at,
      state: stateOf(i),
    })),
  ].sort(byLatest((p) => p.paid_at));

  // --- customers: server debt +/- queued sales and payments ------------
  const debtDelta = new Map<string, number>();
  const bump = (customerId: string, delta: number) =>
    debtDelta.set(customerId, (debtDelta.get(customerId) ?? 0) + delta);
  for (const s of queuedSales) bump(s.payload.customer_id, s.payload.amount - s.payload.amount_paid);
  for (const p of queuedPayments) bump(p.payload.customer_id, -p.payload.amount_paid);

  const queuedCustomers = queue.filter((i) => i.kind === "customer");
  const customers: ViewCustomer[] = [
    ...replica.customers.map((c) => ({
      ...c,
      state: "synced" as const,
      debt: Math.max(0, num(c.total_debt) + (debtDelta.get(c.id) ?? 0)),
    })),
    ...queuedCustomers.map((i) => ({
      id: i.id,
      name: i.payload.name,
      phone_number: i.payload.phone_number,
      initial_debt: i.payload.initial_debt,
      sales_debt: 0,
      total_debt: i.payload.initial_debt,
      has_debt: i.payload.initial_debt > 0,
      created_at: i.recorded_at,
      updated_at: i.recorded_at,
      state: stateOf(i),
      debt: Math.max(0, i.payload.initial_debt + (debtDelta.get(i.id) ?? 0)),
    })),
  ].sort((a, b) => a.name.localeCompare(b.name));

  // --- expenses --------------------------------------------------------
  const expenses: ViewExpense[] = [
    ...replica.expenses.map((e) => ({
      id: String(e.id),
      production_id: e.production_id,
      expense: e.expense ?? "",
      amount: num(e.amount),
      created_at: e.created_at,
      state: "synced" as const,
    })),
    ...queue
      .filter((i) => i.kind === "expense")
      .map((i) => ({
        id: i.id,
        production_id: i.payload.production_id,
        expense: i.payload.expense,
        amount: i.payload.amount,
        created_at: i.recorded_at,
        state: stateOf(i),
      })),
  ].sort(byLatest((e) => e.created_at));

  return {
    customers,
    productions,
    openProductions: productions.filter((p) => p.open),
    sales,
    payments,
    expenses,
    prices: Object.fromEntries(replica.prices.map((p) => [p.color, num(p.price)])),
    queue: queue.filter((i) => i.status !== "sent"),
    lastPulledAt: replica.meta?.pulled_at ?? null,
  };
}
