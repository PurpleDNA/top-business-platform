import type { Production } from "@/app/services/productions";

// Read side of the local working-set copy (docs/adr/0001-offline-first-driver-app.md).
// The service worker writes it (pullSnapshot in public/sw.js), replacing it
// wholesale on every pull; the page only ever reads it. Keep DB_NAME /
// VERSION / store names in sync with REPLICA_* in public/sw.js.

const DB_NAME = "top-replica";
const VERSION = 1;
const TABLES = ["customers", "productions", "sales", "payments", "expenses"] as const;

// Mirrors the customers table (the app's Customer interface doesn't).
export type ReplicaCustomer = {
  id: string;
  name: string;
  phone_number: string | null;
  initial_debt: number;
  sales_debt: number;
  total_debt: number;
  has_debt: boolean;
  created_at: string;
  updated_at: string;
};

export type ReplicaProduction = Production & {
  cash_collected_at: string | null;
};

export type ReplicaSale = {
  id: string;
  customer_id: string;
  production_id: string;
  amount: number;
  amount_paid: number;
  outstanding: number | null;
  remaining: number;
  paid: boolean;
  quantity_bought: Record<string, number> | null;
  created_at: string;
  synced_at: string | null;
};

export type ReplicaPayment = {
  id: number;
  customer_id: string;
  production_id: string | null;
  sale_id: string | null;
  amount_paid: number;
  type: "on_demand" | "after";
  paid_at: string;
  client_id: string | null;
};

export type ReplicaExpense = {
  id: number;
  production_id: string | null;
  expense: string | null;
  amount: number | null;
  created_at: string;
};

export type ReplicaPrice = { color: string; price: number };

export type ReplicaMeta = {
  key: "snapshot";
  user_id: string;
  generated_at: string;
  pulled_at: number;
  /** Sent outbox items this copy already includes. Missing on older copies. */
  covered_ids?: string[];
};

export type Replica = {
  customers: ReplicaCustomer[];
  productions: ReplicaProduction[];
  sales: ReplicaSale[];
  payments: ReplicaPayment[];
  expenses: ReplicaExpense[];
  prices: ReplicaPrice[];
  meta: ReplicaMeta | null;
};

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, VERSION);
    // Same stores as createReplicaStores() in the SW, in case the page opens
    // the DB before the first pull ever ran.
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const table of TABLES) {
        if (!db.objectStoreNames.contains(table)) db.createObjectStore(table, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains("prices")) db.createObjectStore("prices", { keyPath: "color" });
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** The whole local copy, read in one transaction so it's internally consistent. */
export async function readReplica(): Promise<Replica> {
  const db = await openDb();
  try {
    return await new Promise<Replica>((resolve, reject) => {
      const stores = [...TABLES, "prices", "meta"];
      const tx = db.transaction(stores, "readonly");
      const requests = Object.fromEntries(
        stores.map((name) => [name, tx.objectStore(name).getAll()])
      ) as Record<string, IDBRequest<unknown[]>>;
      tx.oncomplete = () => {
        const meta = (requests.meta.result as ReplicaMeta[]).find((m) => m.key === "snapshot");
        resolve({
          customers: requests.customers.result as ReplicaCustomer[],
          productions: requests.productions.result as ReplicaProduction[],
          sales: requests.sales.result as ReplicaSale[],
          payments: requests.payments.result as ReplicaPayment[],
          expenses: requests.expenses.result as ReplicaExpense[],
          prices: requests.prices.result as ReplicaPrice[],
          meta: meta ?? null,
        });
      };
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/** Local customer search: by name only, prefix matches first. */
export function searchCustomers<T extends ReplicaCustomer>(
  customers: T[],
  query: string,
  limit = 20
): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const score = (c: T) => {
    const name = c.name.toLowerCase();
    if (name.startsWith(q)) return 0;
    if (name.includes(q)) return 1;
    return -1;
  };
  return customers
    .map((c) => ({ c, s: score(c) }))
    .filter(({ s }) => s >= 0)
    .sort((a, b) => a.s - b.s || a.c.name.localeCompare(b.c.name))
    .slice(0, limit)
    .map(({ c }) => c);
}

/** Wipe the local copy (on sign-out, once the outbox is empty). */
export function clearReplica(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    // Another tab still has it open; it's deleted once that tab closes it.
    request.onblocked = () => resolve();
  });
}
