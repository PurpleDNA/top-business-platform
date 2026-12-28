import { z } from "zod";

// Wire format for sales/payments recorded offline and replayed through
// POST /api/outbox. Shared by the route (validation) and the client (queueing).

const quantity = z.record(z.string(), z.number().int().nonnegative());

const base = {
  // Device-generated. For a sale it becomes sales.id; for a payment, payments.client_id.
  id: z.uuid(),
  // The user who recorded it. The server only applies items belonging to the
  // logged-in user, so a shared phone never syncs someone else's queue.
  user_id: z.uuid(),
  // When it actually happened (device clock; the server clamps it).
  recorded_at: z.iso.datetime({ offset: true }),
  // Another queued item this one needs first: a sale for a queued customer,
  // a payment for a queued sale.
  depends_on: z.uuid().optional(),
};

export const OutboxItemSchema = z.discriminatedUnion("kind", [
  z.object({
    ...base,
    kind: z.literal("sale"),
    payload: z.object({
      customer_id: z.uuid(),
      production_id: z.uuid(),
      amount: z.number().nonnegative(),
      amount_paid: z.number().nonnegative(),
      quantity,
    }),
  }),
  z.object({
    ...base,
    kind: z.literal("payment_for_sale"),
    payload: z.object({
      customer_id: z.uuid(),
      sale_id: z.uuid(),
      amount_paid: z.number().positive(),
      production_id: z.uuid().nullable(),
    }),
  }),
  z.object({
    ...base,
    kind: z.literal("payment_distribute"),
    payload: z.object({
      customer_id: z.uuid(),
      amount_paid: z.number().positive(),
      production_id: z.uuid().nullable(),
    }),
  }),
  z.object({
    ...base,
    // id becomes customers.id, so queued sales/payments can reference it.
    kind: z.literal("customer"),
    payload: z.object({
      name: z.string().trim().min(1),
      phone_number: z.string().trim().nullable(),
      initial_debt: z.number().nonnegative(),
    }),
  }),
  z.object({
    ...base,
    kind: z.literal("expense"),
    payload: z.object({
      production_id: z.uuid(),
      expense: z.string().trim().min(1),
      amount: z.number().positive(),
    }),
  }),
]);

export const OutboxBatchSchema = z.object({
  items: z.array(OutboxItemSchema).min(1).max(50),
});

export type OutboxItem = z.infer<typeof OutboxItemSchema>;

export type OutboxResult = {
  id: string;
  result: "applied" | "duplicate" | "rejected" | "retry";
  reason?: string;
  message?: string;
};

// What the device stores in IndexedDB: the wire item plus local bookkeeping.
//   pending  - waiting to be sent; can be edited or deleted on the device
//   sending  - in a request right now; locked until the server answers
//   sent     - confirmed by the server; kept (read-only) until the next pull
//              brings the server's copy, so it doesn't vanish from the lists
//   rejected - refused by the server (already stored for admins); shown once
export type QueuedItem = OutboxItem & {
  queued_at: number;
  attempts: number;
  status: "pending" | "sending" | "sent" | "rejected";
  reason?: string;
  message?: string;
};
