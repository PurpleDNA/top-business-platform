# 0001 — Offline-first driver app

Date: 2026-10-08 · Status: accepted

## Context

Selling happens on the road with patchy network. The driver must be able to search and add customers, record sales, payments and expenses, and see stock with no connection for hours. Business owners (admins) work online from the existing dashboard.

## Decision

- **New `driver` role.** The driver uses a dedicated route, `/drive`, a single page with tabs switched in the browser. The service worker caches it so it opens with no network. Admins keep the current server-rendered dashboard.
- **Who writes what.** Admins can do everything, including sales, payments and customers. The driver records sales, payments, customers and expenses.
- **Every write goes through the outbox**, online or offline, so every row has an id generated on the device and replays are idempotent. When online, the outbox sends at once.
- **Local copy + outbox.** IndexedDB holds a read-only copy of the server's working set. The phone never merges. Screen = local copy + pending outbox changes. Each sync **pushes** the outbox (oldest first), then **pulls** a fresh copy that **replaces** the local one.
- **Working set** (replaced on every pull, nothing kept beyond it): all customers; open productions plus the most recent closed one; their sales, payments and expenses (plus payments from that period taken while no production was open); bread prices. The server is the archive.
- **The outbox is only cleared by server confirmation.** A confirmed item is marked `sent` and stays on screen until the next pull includes it. Sign-out is blocked while it has items. Once it's empty, sign-out wipes the local copy.
- **v1 offline edits:** queued (unsynced) items can be edited or deleted on the device. Already-synced rows are edited online only.
- **Rejections** (closed production, insufficient stock, missing customer, …) are stored in `outbox_rejections` for admins to review.
- **Closing a production** requires `cash_collected_at` to be set. Admins confirm in a modal ("cash collected? driver synced?") before closing.

## Implementation notes (2026-10-08)

- "Every write" means every **create** of a sale, payment, customer or expense, from both `/drive` and the dashboard forms. Admin edits and deletes, production management and prices are still online server actions.
- Server: `supabase/migrations/20261007_offline_outbox.sql` and `20261008_offline_first_driver.sql`; `app/api/outbox` (push) and `app/api/sync/snapshot` (pull).
- Device: `public/sw.js` does all sending and pulling. `lib/outbox/*` holds the queue, `lib/offline/replica.ts` the local copy, and `lib/offline/view.ts` combines the two into what the screens show.
- RLS: only `driver` / `admin` / `super-admin` can INSERT sales, payments, customers and expenses, so the `user` role becomes read-only. DELETE is admin-only. UPDATE stays open, because the payment RPCs and the `sold_bread` trigger run as the caller.
- Admins see each driver's last sync and pending count (`sync_status`) in the close-production modal.

## Consequences

- Online sales from admins and offline sales from the driver can still conflict over stock or a closed production. The server decides, and rejected items go to the review queue.
- A customer's history on the phone only covers the working set. Older history is online only.
- Next.js App Router pages can't run offline, so all driver functionality lives in the client-rendered `/drive` route.
