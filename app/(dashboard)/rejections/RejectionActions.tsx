"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { discardRejection, resubmitRejection } from "@/app/services/offline_admin";
import { notify, getErrorMessage } from "@/lib/notifications";

export function RejectionActions({ id }: { id: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"resubmit" | "discard" | null>(null);
  const [, startTransition] = useTransition();

  async function run(action: "resubmit" | "discard") {
    if (busy) return;
    if (action === "discard" && !window.confirm("Discard this item? It will never be recorded.")) return;
    setBusy(action);
    try {
      const result = action === "resubmit" ? await resubmitRejection(id) : await discardRejection(id);
      if (result.status === "SUCCESS") {
        notify.success(action === "resubmit" ? "Resubmitted and recorded." : "Discarded.");
        startTransition(() => router.refresh());
      } else {
        notify.error(getErrorMessage(result.error, "Still rejected."));
        startTransition(() => router.refresh());
      }
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex gap-2">
      <Button type="button" onClick={() => run("resubmit")} disabled={busy !== null} className="cursor-pointer">
        {busy === "resubmit" && <Loader2 className="h-4 w-4 animate-spin" />}
        Resubmit
      </Button>
      <Button
        type="button"
        variant="outline"
        onClick={() => run("discard")}
        disabled={busy !== null}
        className="cursor-pointer"
      >
        {busy === "discard" && <Loader2 className="h-4 w-4 animate-spin" />}
        Discard
      </Button>
    </div>
  );
}
