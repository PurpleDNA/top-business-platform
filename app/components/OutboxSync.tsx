"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CloudOff, LoaderCircle } from "lucide-react";
import { useAuth } from "@/app/providers/auth-provider";
import { notify, messages } from "@/lib/notifications";
import {
  listQueued,
  removeQueued,
  requestPersistentStorage,
  requestSync,
  subscribe,
} from "@/lib/outbox/client";
import type { QueuedItem } from "@/lib/outbox/schema";

export const KIND_LABEL: Record<QueuedItem["kind"], string> = {
  sale: "sale",
  payment_for_sale: "payment",
  payment_distribute: "payment",
  customer: "customer",
  expense: "expense",
};

interface Props {
  /** Show the floating "N waiting to sync" button (the dashboard). */
  showBadge?: boolean;
  /** Re-render server components after a sync lands (the dashboard). */
  refreshOnSync?: boolean;
}

/**
 * Drives the offline outbox from the page: asks the service worker to sync on
 * load, when the network returns and when the app comes back to the
 * foreground; tells the user about rejected items; optionally shows a pending
 * count and refreshes server-rendered pages after a sync.
 */
export function OutboxSync({ showBadge = true, refreshOnSync = false }: Props) {
  const { user } = useAuth();
  const router = useRouter();
  const [pending, setPending] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const refresh = useCallback(async () => {
    if (!user) return;
    const items = (await listQueued()).filter((i) => i.user_id === user.id);
    setPending(items.filter((i) => i.status !== "rejected").length);

    // Rejections are already stored server-side for an admin; tell the
    // user once, then drop the local copy.
    for (const item of items.filter((i) => i.status === "rejected")) {
      notify.warning(
        messages.offline.rejected(KIND_LABEL[item.kind], item.message ?? item.reason ?? "unknown reason"),
        { duration: 10000 }
      );
      await removeQueued(item.id).catch(() => {});
    }
  }, [user]);

  const syncNow = useCallback(async () => {
    setSyncing(true);
    try {
      await requestSync();
    } finally {
      // The SW reports progress over the channel; this only debounces the button.
      setTimeout(() => setSyncing(false), 1500);
    }
  }, []);

  useEffect(() => {
    if (!user || !("indexedDB" in window)) return;

    void requestPersistentStorage();
    void refresh();
    void requestSync();

    const unsubscribe = subscribe((message) => {
      if (message.type === "auth-required") notify.warning(messages.offline.authRequired);
      else if (message.type === "forbidden") notify.error(messages.offline.forbidden);
      else if (message.type === "changed") void refresh();
      else if (message.type === "replica-changed" && refreshOnSync) router.refresh();
    });
    const onOnline = () => void requestSync();
    const onVisible = () => {
      if (document.visibilityState === "visible") void requestSync();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      unsubscribe();
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [user, refresh, refreshOnSync, router]);

  if (!showBadge || pending === 0) return null;

  return (
    <button
      type="button"
      onClick={syncNow}
      className="fixed left-4 bottom-20 md:bottom-8 z-[45] flex items-center gap-2 rounded-full border border-amber-400 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 shadow-md dark:bg-amber-950 dark:text-amber-100 cursor-pointer"
      title="Tap to sync now"
    >
      {syncing ? (
        <LoaderCircle size={14} className="animate-spin" />
      ) : (
        <CloudOff size={14} />
      )}
      {pending} waiting to sync
    </button>
  );
}
