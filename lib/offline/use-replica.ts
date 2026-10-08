"use client";

import { useEffect, useState } from "react";
import { subscribe } from "@/lib/outbox/client";
import { readReplica, type Replica } from "./replica";

/**
 * The local working-set copy, re-read whenever the service worker finishes a
 * pull. `replica` is null until the first read completes; an empty copy (no
 * pull has succeeded yet on this device) has `meta === null`.
 */
export function useReplica(): Replica | null {
  const [replica, setReplica] = useState<Replica | null>(null);

  useEffect(() => {
    if (!("indexedDB" in window)) return;
    let cancelled = false;
    const load = () =>
      readReplica()
        .then((data) => {
          if (!cancelled) setReplica(data);
        })
        .catch(() => {});

    void load();
    const unsubscribe = subscribe((message) => {
      if (message.type === "replica-changed") void load();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  return replica;
}
