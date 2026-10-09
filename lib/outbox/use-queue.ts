"use client";

import { useEffect, useState } from "react";
import { listQueued, subscribe } from "./client";
import type { QueuedItem } from "./schema";

/** Every queued item on this device, oldest first; re-read on every change. */
export function useQueue(): QueuedItem[] {
  const [items, setItems] = useState<QueuedItem[]>([]);

  useEffect(() => {
    if (!("indexedDB" in window)) return;
    let cancelled = false;
    const load = () =>
      listQueued()
        .then((queued) => {
          if (!cancelled) setItems(queued);
        })
        .catch(() => {});

    void load();
    const unsubscribe = subscribe((message) => {
      if (message.type === "changed") void load();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  return items;
}
