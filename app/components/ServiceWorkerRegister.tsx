"use client";

import { useEffect } from "react";

export function ServiceWorkerRegister() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;

    // In dev, Turbopack rebuilds /_next/static assets constantly, so the SW runs
    // with caching disabled (?dev=1) — only the offline outbox sync is active.
    const url = process.env.NODE_ENV === "production" ? "/sw.js" : "/sw.js?dev=1";

    navigator.serviceWorker.register(url).catch(() => {
      // Registration failures are non-fatal — the app still works, just not installable.
    });
  }, []);

  return null;
}
