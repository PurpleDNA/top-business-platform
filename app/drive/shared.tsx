"use client";

import { useEffect, useRef, useState } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { notify, messages } from "@/lib/notifications";
import { QueueEditError, removeQueued } from "@/lib/outbox/client";
import { getColorClasses, getSortedBreadItems } from "@/lib/utils";
import type { SyncState, ViewProduction } from "@/lib/offline/view";

// Shared pieces of the driver app. Kept deliberately plain: the driver uses a
// phone, so fewer words, no times of day, colours instead of colour names.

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

/** Date only, no time of day: "Thu 9 Oct". */
export function formatDay(timestamp: string | number | null | undefined): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  if (isNaN(date.getTime())) return "";
  return date.toLocaleDateString("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "Africa/Lagos",
  });
}

/** Green dot when online, red when offline. */
export function OnlineDot({ online }: { online: boolean }) {
  return (
    <span
      className={`inline-block h-2.5 w-2.5 rounded-full ${online ? "bg-green-500" : "bg-red-500"}`}
      aria-label={online ? "Online" : "Offline"}
    />
  );
}

/** Marks rows that are only on this phone so far. */
export function StateBadge({ state }: { state: SyncState }) {
  if (state === "synced") return null;
  return (
    <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">
      {state === "sending" ? "sending" : "pending"}
    </span>
  );
}

/** For activity lists: a green dot once sent, the pending tag until then. */
export function SentMark({ state }: { state: SyncState }) {
  if (state !== "synced") return <StateBadge state={state} />;
  return (
    <span
      className="inline-block h-2 w-2 rounded-full bg-green-500"
      role="img"
      aria-label="Sent"
      title="Sent"
    />
  );
}

/** Delete something that hasn't been sent yet, after asking. */
export async function deletePending(id: string): Promise<void> {
  if (!window.confirm("Delete this? It will not be sent.")) return;
  try {
    await removeQueued(id);
    notify.success(messages.offline.itemDeleted);
  } catch (error) {
    notify.error(error instanceof QueueEditError ? error.message : messages.offline.queueFailed);
  }
}

/** Puts a short form in the middle of the screen, with its list peeking below. */
export function CenteredForm({ children }: { children: React.ReactNode }) {
  return <div className="flex min-h-[60dvh] flex-col justify-center space-y-5">{children}</div>;
}

const LIST_PAGE = 20;

/**
 * Pending and sent activity in one list (computeView already sorts it). Shows
 * more rows as the driver scrolls. Rows not sent yet can be deleted, and
 * edited when `onEdit` is given.
 */
export function ActivityList<T extends { id: string; state: SyncState }>({
  items,
  empty,
  onEdit,
  children,
}: {
  items: T[];
  empty: string;
  onEdit?: (item: T) => void;
  children: (item: T) => React.ReactNode;
}) {
  const [limit, setLimit] = useState(LIST_PAGE);
  const endRef = useRef<HTMLDivElement>(null);
  const hasMore = items.length > limit;

  useEffect(() => {
    const end = endRef.current;
    if (!hasMore || !end) return;
    // Re-created after each page, so it fires again if the end is still visible.
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setLimit((n) => n + LIST_PAGE);
    });
    observer.observe(end);
    return () => observer.disconnect();
  }, [hasMore, limit]);

  if (items.length === 0) return <EmptyState>{empty}</EmptyState>;

  return (
    <>
      <div className="divide-y rounded-md border">
        {items.slice(0, limit).map((item) => (
          <div key={item.id} className="flex items-center gap-1 px-3 py-3 text-sm">
            <div className="min-w-0 flex-1">{children(item)}</div>
            {item.state !== "synced" && onEdit && (
              <button
                type="button"
                disabled={item.state === "sending"}
                onClick={() => onEdit(item)}
                className="rounded-md p-2 hover:bg-muted disabled:opacity-40 cursor-pointer"
                title="Edit"
              >
                <Pencil size={16} />
              </button>
            )}
            {item.state !== "synced" && (
              <button
                type="button"
                disabled={item.state === "sending"}
                onClick={() => void deletePending(item.id)}
                className="rounded-md p-2 text-red-600 hover:bg-muted disabled:opacity-40 cursor-pointer"
                title="Delete"
              >
                <Trash2 size={16} />
              </button>
            )}
          </div>
        ))}
      </div>
      {hasMore && <div ref={endRef} className="h-10" />}
    </>
  );
}

/** Bread quantities as coloured boxes with the number inside. */
export function BreadChips({
  quantity,
  prices,
}: {
  quantity: Record<string, number>;
  prices?: Record<string, number>;
}) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      {getSortedBreadItems(quantity, prices).map(({ color, quantity: q }) => {
        const classes = getColorClasses(color);
        return (
          <span
            key={color}
            className={`min-w-8 rounded-md px-2 py-0.5 text-center text-sm font-bold ${classes.bg} ${classes.darkBg} ${classes.text}`}
          >
            {q}
          </span>
        );
      })}
    </span>
  );
}

/** Pick an open production: a dropdown, or just the date when there's only one. */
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
        No open production. Ask the office to open one, then connect to the internet.
      </p>
    );
  }

  // Same-day productions get a number so they can be told apart.
  const seen = new Map<string, number>();
  const options = [...productions].reverse().map((p) => {
    const day = formatDay(p.created_at);
    const n = (seen.get(day) ?? 0) + 1;
    seen.set(day, n);
    return { id: p.id, label: n > 1 ? `${day} (${n})` : day };
  });
  options.reverse();

  if (options.length === 1) {
    return <p className="rounded-md border px-3 py-2 font-semibold">{options[0].label}</p>;
  }

  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-md border bg-background px-3 py-2 font-semibold"
    >
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/**
 * A loaf of bread, drawn inline so it shows even on a phone that has never
 * been online long enough to cache images.
 */
export function BreadLoaf({ className = "" }: { className?: string }) {
  return (
    <svg viewBox="0 0 120 80" className={className} role="img" aria-label="Loaf of bread">
      {/* crust */}
      <path
        d="M10 52 C10 22 34 10 60 10 C86 10 110 22 110 52 L110 62 C110 68 105 72 99 72 L21 72 C15 72 10 68 10 62 Z"
        fill="#d9893b"
      />
      {/* top highlight */}
      <path
        d="M18 46 C20 26 38 17 60 17 C82 17 100 26 102 46 C90 40 76 37 60 37 C44 37 30 40 18 46 Z"
        fill="#eaa75c"
      />
      {/* baker's scores */}
      <g stroke="#f6d3a0" strokeWidth="4" strokeLinecap="round" fill="none">
        <path d="M36 26 L44 40" />
        <path d="M56 22 L62 38" />
        <path d="M76 24 L80 39" />
      </g>
      {/* base shadow */}
      <path d="M14 64 L106 64 C106 68 103 72 99 72 L21 72 C17 72 14 68 14 64 Z" fill="#b8692a" />
    </svg>
  );
}

export function EmptyState({ children }: { children: React.ReactNode }) {
  return <p className="py-8 text-center text-sm text-muted-foreground">{children}</p>;
}
