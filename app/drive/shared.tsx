"use client";

import { useEffect, useState } from "react";
import { CloudUpload, LoaderCircle } from "lucide-react";
import { formatDateTime } from "@/app/services/utils";
import type { SyncState, ViewProduction } from "@/lib/offline/view";

/** navigator.onLine, kept up to date. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return online;
}

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(ms: number | null): string {
  if (!ms) return "never";
  const minutes = Math.floor((Date.now() - ms) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** Small marker for rows that only exist on this device so far. */
export function StateBadge({ state }: { state: SyncState }) {
  if (state === "synced") return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">
      {state === "sending" ? (
        <LoaderCircle size={10} className="animate-spin" />
      ) : (
        <CloudUpload size={10} />
      )}
      {state === "sending" ? "syncing" : "not synced"}
    </span>
  );
}

export function ProductionPicker({
  productions,
  value,
  onChange,
}: {
  productions: ViewProduction[];
  value: string;
  onChange: (id: string) => void;
}) {
  if (productions.length === 0) {
    return (
      <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
        No open production. An admin needs to open one (and you need to sync once) before you can
        sell or record expenses.
      </p>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {productions.map((p) => (
        <button
          key={p.id}
          type="button"
          onClick={() => onChange(p.id)}
          className={`rounded-md border px-3 py-2 text-xs font-semibold cursor-pointer ${
            p.id === value ? "border-primary bg-primary text-primary-foreground" : "bg-background"
          }`}
        >
          {formatDateTime(p.created_at)}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ children }: { children: React.ReactNode }) {
  return <p className="py-8 text-center text-sm text-muted-foreground">{children}</p>;
}
