// Service worker: makes the app installable and serves the offline pages.
//
// Strategy:
// - Navigations to OFFLINE_PAGES ("/" and the driver app "/drive"):
//   network-first. Every successful online load refreshes the cached copy;
//   when the network fails, the cached copy is served.
// - /_next/static/* (hashed, immutable build assets): cache-first, so the cached
//   home page HTML can still load its JS/CSS and hydrate while offline.
// - Same-origin images/fonts: stale-while-revalidate.
// - Everything else (server actions, API calls, other pages): passed straight
//   through to the network, untouched.
//
// It also runs the offline outbox sync (bottom of this file).
//
// Bump VERSION to drop all old caches on the next activation.
const VERSION = "v2";
const PAGE_CACHE = `pages-${VERSION}`;
const STATIC_CACHE = `static-${VERSION}`;
const OFFLINE_PAGES = ["/", "/drive"];

// Registered as /sw.js?dev=1 under `next dev`: Turbopack rebuilds assets
// constantly, so no caching at all — only the outbox sync runs.
const DEV = new URL(self.location.href).searchParams.has("dev");

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = DEV ? [] : [PAGE_CACHE, STATIC_CACHE];
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((key) => !keep.includes(key)).map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (DEV || request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate" && OFFLINE_PAGES.includes(url.pathname)) {
    event.respondWith(networkFirstPage(event, url.pathname));
    return;
  }

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(cacheFirst(request));
    return;
  }

  if (request.destination === "image" || request.destination === "font") {
    event.respondWith(staleWhileRevalidate(event));
  }
});

async function networkFirstPage(event, path) {
  const cache = await caches.open(PAGE_CACHE);
  try {
    const response = await fetch(event.request);
    // Only cache a real, successful render of the page itself. A redirect means
    // the user isn't logged in (proxy.ts sends them to /login) or is a driver
    // being sent to /drive — never cache that under this path.
    if (response.ok && !response.redirected && response.type === "basic") {
      await cache.put(path, response.clone());
      event.waitUntil(precacheAssetsFromHtml(response.clone()));
    }
    return response;
  } catch {
    // The installed app starts at "/", which a driver never has cached (it
    // redirects them online), so fall back to the driver app.
    const cached = (await cache.match(path)) || (await cache.match("/drive"));
    return cached || offlineResponse();
  }
}

// The SW usually installs *after* the first page load, so the JS/CSS that page
// used never passed through the fetch handler. Scan the cached HTML for its
// build assets and cache any that are missing, so the offline copy can hydrate.
async function precacheAssetsFromHtml(response) {
  const html = await response.text();
  const urls = new Set(html.match(/\/_next\/static\/[^"'\s()\\<>]+/g) || []);
  const cache = await caches.open(STATIC_CACHE);
  await Promise.allSettled(
    [...urls].map(async (url) => {
      if (!(await cache.match(url))) await cache.add(url);
    })
  );
}

async function cacheFirst(request) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

async function staleWhileRevalidate(event) {
  const cache = await caches.open(STATIC_CACHE);
  const cached = await cache.match(event.request);
  const network = fetch(event.request)
    .then(async (response) => {
      if (response.ok) await cache.put(event.request, response.clone());
      return response;
    })
    .catch(() => cached);
  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  return network;
}

function offlineResponse() {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title></head>
<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;padding:0 16px;text-align:center">
<div>
<svg viewBox="0 0 120 80" width="128" role="img" aria-label="Loaf of bread">
<path d="M10 52 C10 22 34 10 60 10 C86 10 110 22 110 52 L110 62 C110 68 105 72 99 72 L21 72 C15 72 10 68 10 62 Z" fill="#d9893b"/>
<path d="M18 46 C20 26 38 17 60 17 C82 17 100 26 102 46 C90 40 76 37 60 37 C44 37 30 40 18 46 Z" fill="#eaa75c"/>
<g stroke="#f6d3a0" stroke-width="4" stroke-linecap="round" fill="none"><path d="M36 26 L44 40"/><path d="M56 22 L62 38"/><path d="M76 24 L80 39"/></g>
<path d="M14 64 L106 64 C106 68 103 72 99 72 L21 72 C17 72 14 68 14 64 Z" fill="#b8692a"/>
</svg>
<h1 style="font-size:1.25rem">No internet</h1>
<p>Open the app once while connected to the internet. After that it works without internet.</p>
</div>
</body></html>`,
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

// ---------------------------------------------------------------------------
// Offline outbox sync
//
// The page queues sales/payments in IndexedDB (lib/outbox/client.ts); this
// sends them to /api/outbox, oldest first. It runs from three triggers:
//   - the Background Sync "outbox-sync" event (Chromium; fires once online)
//   - an "outbox-flush" message from the page (online event, app opened,
//     "sync now") — the path every other browser relies on
// Keep OUTBOX_DB / OUTBOX_STORE in sync with lib/outbox/client.ts.
// ---------------------------------------------------------------------------
const OUTBOX_DB = "top-outbox";
const OUTBOX_STORE = "items";
const SYNC_TAG = "outbox-sync";
const BATCH_SIZE = 50;
const outboxChannel = new BroadcastChannel("outbox");

self.addEventListener("sync", (event) => {
  // A rejected promise tells the browser to retry the sync later.
  if (event.tag === SYNC_TAG) event.waitUntil(flushOutbox());
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "outbox-flush") {
    event.waitUntil(flushOutbox().catch(() => {}));
  }
});

// Single-flight: the sync event and page messages can overlap.
let flushing = null;
function flushOutbox() {
  if (!flushing) flushing = doFlush().finally(() => (flushing = null));
  return flushing;
}

// One sync = push the outbox, then pull a fresh working set (if the push got
// through — a failed push means we're offline, so the pull would fail too).
async function doFlush() {
  const push = await pushOutbox();
  if (push.authFailed) return;
  await pullSnapshot(push.changed);
}

async function pushOutbox() {
  let changed = false;
  const db = await openOutbox();
  try {
    // "sending" left over from a SW that was killed mid-request is safe to
    // resend: the server ignores duplicates.
    const queue = (await outboxGetAll(db))
      .filter((item) => item.status === "pending" || item.status === "sending")
      .sort((a, b) => a.queued_at - b.queued_at);

    for (let i = 0; i < queue.length; i += BATCH_SIZE) {
      // Lock the batch so the page can't edit or delete an item while it's in
      // flight. Returns the items as they are NOW (the page may have edited or
      // deleted some since we listed them).
      const batch = await outboxMarkSending(db, queue.slice(i, i + BATCH_SIZE).map((b) => b.id));
      if (batch.length === 0) continue;

      let response;
      try {
        response = await fetch("/api/outbox", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ items: batch.map(toWire) }),
        });
      } catch (error) {
        // Offline: unlock and stop; the queue is otherwise untouched.
        await outboxSetStatus(db, batch, "pending");
        throw error;
      }

      if (response.status === 401 || response.status === 403) {
        // Session expired / role not allowed. Keep everything and tell the page.
        await outboxSetStatus(db, batch, "pending");
        outboxChannel.postMessage({ type: response.status === 401 ? "auth-required" : "forbidden" });
        return { authFailed: true, changed };
      }

      if (response.status === 400) {
        // The server can't read these items (a client bug), so retrying is
        // pointless. Park them as rejected so the user sees them.
        for (const item of batch) {
          await outboxPut(db, {
            ...item,
            status: "rejected",
            reason: "invalid_payload",
            message: "The server could not read this item",
          });
        }
        outboxChannel.postMessage({ type: "changed" });
        continue;
      }

      if (!response.ok) {
        await outboxSetStatus(db, batch, "pending");
        throw new Error(`outbox sync failed: ${response.status}`);
      }

      const { results } = await response.json();
      let mustRetry = false;
      for (const result of results) {
        const item = batch.find((b) => b.id === result.id);
        if (!item) continue;

        if (result.result === "applied" || result.result === "duplicate") {
          changed = true;
          // Kept until a pull brings the server's copy, so it never vanishes
          // from the driver's lists if the network drops in between.
          await outboxPut(db, { ...item, status: "sent" });
        } else if (result.result === "rejected") {
          // Already stored server-side for an admin; kept here only until the
          // page has told the user about it.
          await outboxPut(db, {
            ...item,
            status: "rejected",
            reason: result.reason,
            message: result.message,
          });
        } else {
          if (result.reason !== "wrong_user") mustRetry = true;
          await outboxPut(db, { ...item, status: "pending", attempts: item.attempts + 1 });
        }
      }
      outboxChannel.postMessage({ type: "changed" });

      // Later batches must not overtake an item the server asked to retry.
      if (mustRetry) throw new Error("outbox: server asked to retry");
    }
    return { authFailed: false, changed };
  } finally {
    db.close();
  }
}

// Atomically flip still-queued items to "sending" and return them. One
// readwrite transaction, so it can't interleave with a page edit/delete
// (lib/outbox/client.ts updateQueued/removeQueued only touch "pending" items).
function outboxMarkSending(db, ids) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX_STORE, "readwrite");
    const store = tx.objectStore(OUTBOX_STORE);
    const marked = [];
    for (const id of ids) {
      const request = store.get(id);
      request.onsuccess = () => {
        const item = request.result;
        if (item && (item.status === "pending" || item.status === "sending")) {
          const sending = { ...item, status: "sending" };
          store.put(sending);
          marked.push(sending);
        }
      };
    }
    tx.oncomplete = () => resolve(marked.sort((a, b) => a.queued_at - b.queued_at));
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function outboxSetStatus(db, items, status) {
  for (const item of items) await outboxPut(db, { ...item, status });
  outboxChannel.postMessage({ type: "changed" });
}

async function countQueued() {
  const db = await openOutbox();
  try {
    return (await outboxGetAll(db)).filter(
      (item) => item.status === "pending" || item.status === "sending"
    ).length;
  } finally {
    db.close();
  }
}

// Items the server has confirmed but that no pull has brought back yet.
async function sentIds() {
  const db = await openOutbox();
  try {
    return (await outboxGetAll(db)).filter((item) => item.status === "sent").map((item) => item.id);
  } finally {
    db.close();
  }
}

async function dropSent(ids) {
  if (ids.length === 0) return;
  const db = await openOutbox();
  try {
    for (const id of ids) await outboxDelete(db, id);
    outboxChannel.postMessage({ type: "changed" });
  } finally {
    db.close();
  }
}

function toWire(item) {
  const { id, user_id, kind, recorded_at, depends_on, payload } = item;
  return { id, user_id, kind, recorded_at, depends_on, payload };
}

function openOutbox() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(OUTBOX_DB, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(OUTBOX_STORE)) {
        request.result.createObjectStore(OUTBOX_STORE, { keyPath: "id" });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function outboxTx(db, mode, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX_STORE, mode);
    const request = run(tx.objectStore(OUTBOX_STORE));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

const outboxGetAll = (db) => outboxTx(db, "readonly", (store) => store.getAll());
const outboxPut = (db, item) => outboxTx(db, "readwrite", (store) => store.put(item));
const outboxDelete = (db, id) => outboxTx(db, "readwrite", (store) => store.delete(id));

// ---------------------------------------------------------------------------
// Local copy of the working set (docs/adr/0001-offline-first-driver-app.md)
//
// Every pull REPLACES the copy from /api/sync/snapshot in one IndexedDB
// transaction — no merging — so it can never drift from the server. The page
// reads it via lib/offline/replica.ts. Keep REPLICA_* in sync with that file.
// ---------------------------------------------------------------------------
const REPLICA_DB = "top-replica";
const REPLICA_VERSION = 1;
const REPLICA_TABLES = ["customers", "productions", "sales", "payments", "expenses"];
const PULL_MIN_INTERVAL_MS = 15000;
let lastPullAt = 0;

async function pullSnapshot(force) {
  // Focus/online events fire often; skip a pull that would return the same
  // data, unless this sync just pushed changes or an earlier pull after a push
  // failed.
  // Read before fetching: the snapshot is sure to include these.
  const covered = await sentIds();
  if (!force && covered.length === 0 && Date.now() - lastPullAt < PULL_MIN_INTERVAL_MS) return;

  const response = await fetch("/api/sync/snapshot", {
    credentials: "same-origin",
    // Lets admins see whether the driver still has unsynced items.
    headers: { "x-outbox-pending": String(await countQueued()) },
  });
  if (response.status === 401) {
    outboxChannel.postMessage({ type: "auth-required" });
    return;
  }
  if (!response.ok) throw new Error(`snapshot pull failed: ${response.status}`);
  const snapshot = await response.json();

  const db = await openReplica();
  try {
    await new Promise((resolve, reject) => {
      const stores = [...REPLICA_TABLES, "prices", "meta"];
      const tx = db.transaction(stores, "readwrite");
      for (const table of REPLICA_TABLES) {
        const store = tx.objectStore(table);
        store.clear();
        for (const row of snapshot[table]) store.put(row);
      }
      // null = the server wouldn't give us prices; keep the ones we have.
      if (snapshot.prices) {
        const prices = tx.objectStore("prices");
        prices.clear();
        for (const row of snapshot.prices) prices.put(row);
      }
      tx.objectStore("meta").put({
        key: "snapshot",
        user_id: snapshot.user_id,
        generated_at: snapshot.generated_at,
        pulled_at: Date.now(),
        // The page ignores these outbox items: they're in this copy now.
        covered_ids: covered,
      });
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
  lastPullAt = Date.now();
  outboxChannel.postMessage({ type: "replica-changed" });
  await dropSent(covered);
}

function openReplica() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(REPLICA_DB, REPLICA_VERSION);
    request.onupgradeneeded = () => createReplicaStores(request.result);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function createReplicaStores(db) {
  for (const table of REPLICA_TABLES) {
    if (!db.objectStoreNames.contains(table)) db.createObjectStore(table, { keyPath: "id" });
  }
  if (!db.objectStoreNames.contains("prices")) db.createObjectStore("prices", { keyPath: "color" });
  if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta", { keyPath: "key" });
}
