import type { OutboxItem, QueuedItem } from "./schema";

// Page side of the offline outbox: queue items in IndexedDB and ask the service
// worker to send them. The sending itself lives in public/sw.js (doFlush), so
// there is one sync implementation for every trigger.
//
// Keep DB_NAME / STORE in sync with OUTBOX_DB / OUTBOX_STORE in public/sw.js.

const DB_NAME = "top-outbox";
const STORE = "items";
const SYNC_TAG = "outbox-sync";
const CHANNEL = "outbox";

type OutboxMessage =
  | { type: "changed" } // the queue changed
  | { type: "replica-changed" } // a pull replaced the local copy
  | { type: "auth-required" } // session expired; the queue is kept
  | { type: "forbidden" }; // this user's role can't record operations

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) {
        request.result.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = run(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

function broadcast(message: OutboxMessage) {
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage(message);
  channel.close();
}

/** Queue an item and try to send it straight away. */
export async function enqueue(item: OutboxItem): Promise<void> {
  const queued: QueuedItem = {
    ...item,
    queued_at: Date.now(),
    attempts: 0,
    status: "pending",
  };
  await withStore("readwrite", (store) => store.put(queued));
  broadcast({ type: "changed" });
  void requestSync();
}

/** Every queued item, oldest first. */
export async function listQueued(): Promise<QueuedItem[]> {
  const items = await withStore<QueuedItem[]>("readonly", (store) => store.getAll());
  return items.sort((a, b) => a.queued_at - b.queued_at);
}

/** Fields every new item needs; spread into enqueue({ ...itemBase(uid), kind, payload }). */
export function itemBase(userId: string) {
  return {
    id: crypto.randomUUID(),
    user_id: userId,
    recorded_at: new Date().toISOString(),
  };
}

/** Still has to reach the server. */
export const isUnsent = (item: QueuedItem) => item.status === "pending" || item.status === "sending";

/** Unsynced items recorded by this user (used to block sign-out). */
export async function countPending(userId: string): Promise<number> {
  const items = await listQueued();
  return items.filter((i) => isUnsent(i) && i.user_id === userId).length;
}

/** Why a queued item couldn't be changed on the device. */
export class QueueEditError extends Error {
  constructor(
    public code: "sending" | "has_dependents" | "not_found",
    message: string
  ) {
    super(message);
  }
}

/**
 * Run `change` against one item inside a single readwrite transaction, so it
 * can't interleave with the SW locking a batch for sending (outboxMarkSending
 * in public/sw.js). Items in flight are refused.
 */
async function changeQueued(
  id: string,
  change: (item: QueuedItem, all: QueuedItem[], store: IDBObjectStore) => void
): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      let failure: QueueEditError | null = null;
      const request = store.getAll();
      request.onsuccess = () => {
        const all = request.result as QueuedItem[];
        const item = all.find((i) => i.id === id);
        try {
          if (!item || item.status === "sent") throw new QueueEditError("not_found", "This item has already synced.");
          if (item.status === "sending") {
            throw new QueueEditError("sending", "This item is syncing right now. Try again in a moment.");
          }
          change(item, all, store);
        } catch (error) {
          failure = error as QueueEditError;
          tx.abort();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(failure ?? tx.error);
      tx.onabort = () => reject(failure ?? tx.error);
    });
  } finally {
    db.close();
  }
  broadcast({ type: "changed" });
}

/** Replace a queued item's payload and dependency (editing an unsynced sale). */
export function updateQueued<T extends QueuedItem>(
  id: string,
  changes: { payload: T["payload"]; depends_on?: string }
): Promise<void> {
  return changeQueued(id, (item, _all, store) => {
    store.put({ ...item, payload: changes.payload, depends_on: changes.depends_on });
  });
}

/**
 * Drop an item locally: an unsynced item the user deletes, or a rejected one
 * they've been told about. Refused while other queued items depend on it.
 */
export function removeQueued(id: string): Promise<void> {
  return changeQueued(id, (item, all, store) => {
    const dependents = all.filter((i) => i.depends_on === id && isUnsent(i));
    if (dependents.length > 0) {
      throw new QueueEditError(
        "has_dependents",
        `Delete the ${dependents.length} queued item(s) that use this one first.`
      );
    }
    store.delete(item.id);
  });
}

/**
 * Ask the service worker to send the queue. Registers Background Sync where
 * supported (so it also happens if the app is closed before the network comes
 * back) and posts a direct flush for every other browser.
 */
export async function requestSync(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.ready;
  const sync = (registration as ServiceWorkerRegistration & {
    sync?: { register(tag: string): Promise<void> };
  }).sync;
  await sync?.register(SYNC_TAG).catch(() => {});
  registration.active?.postMessage({ type: "outbox-flush" });
}

/** Listen for queue changes and auth problems from the SW or other tabs. */
export function subscribe(listener: (message: OutboxMessage) => void): () => void {
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<OutboxMessage>) => listener(event.data);
  return () => channel.close();
}

/** Ask the browser not to evict the queue under storage pressure. */
export async function requestPersistentStorage(): Promise<void> {
  await navigator.storage?.persist?.().catch(() => false);
}

/** True when a request would clearly fail, so the caller should queue instead. */
export function isOffline(): boolean {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}
