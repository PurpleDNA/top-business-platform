"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toggleProdStatus } from "@/app/services/productions";
import {
  getDriverSyncStatus,
  setCashCollected,
  type DriverSyncStatus,
} from "@/app/services/offline_admin";
import { formatDateTime } from "@/app/services/utils";
import { timeAgo } from "@/app/drive/shared";
import { useRouter } from "next/navigation";
import { notify, messages, getErrorMessage } from "@/lib/notifications";
import { Lock, LockOpen, Loader2 } from "lucide-react";

interface ProductionToggleProps {
  productionId: string;
  initialOpenStatus: boolean;
  /** When an admin confirmed collecting the cash; required before closing. */
  cashCollectedAt?: string | null;
}

export const ProductionToggle = ({
  productionId,
  initialOpenStatus,
  cashCollectedAt = null,
}: ProductionToggleProps) => {
  const [isOpen, setIsOpen] = useState(initialOpenStatus);
  const [isPending, startTransition] = useTransition();
  const [isLoading, setIsLoading] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [cashConfirmed, setCashConfirmed] = useState(Boolean(cashCollectedAt));
  const [drivers, setDrivers] = useState<DriverSyncStatus[] | null>(null);
  const router = useRouter();

  const toggle = async () => {
    setIsLoading(true);
    try {
      const result = await toggleProdStatus(productionId);

      if (result.status === "SUCCESS") {
        // Optimistically update the UI (only if newStatus is defined)
        if (typeof result.newStatus === "boolean") {
          setIsOpen(result.newStatus);
          notify.success(messages.production.statusToggled(result.newStatus));
        } else {
          notify.success(messages.production.statusToggled(!isOpen));
        }

        // Refresh the page data
        startTransition(() => {
          router.refresh();
        });
      } else {
        notify.error(getErrorMessage(result.error, messages.production.statusFailed));
      }
    } catch (error) {
      notify.fromError(error, messages.production.statusFailed);
    } finally {
      setIsLoading(false);
    }
  };

  const handleClick = () => {
    // Prevent duplicate requests
    if (isLoading || isPending) return;
    if (!isOpen) {
      void toggle(); // reopening needs no checks
      return;
    }
    // Closing: confirm cash collection and driver sync first.
    setDrivers(null);
    setConfirmOpen(true);
    void getDriverSyncStatus().then(setDrivers);
  };

  const confirmClose = async () => {
    if (!cashCollectedAt) {
      const result = await setCashCollected(productionId, true);
      if (result.status !== "SUCCESS") {
        notify.error(getErrorMessage(result.error, messages.production.statusFailed));
        return;
      }
    }
    setConfirmOpen(false);
    await toggle();
  };

  const isDisabled = isLoading || isPending;

  return (
    <>
      <Button
        onClick={handleClick}
        disabled={isDisabled}
        variant={isOpen ? "default" : "outline"}
        className={`inline-flex items-center gap-2 text-sm px-3 py-2 rounded-md transition ${
          isOpen
            ? "bg-green-500 hover:bg-green-400 text-white cursor-pointer"
            : "bg-neutral-900/70 border border-white/10 hover:bg-neutral-900 hover:border-white/20 cursor-pointer"
        }`}
      >
        {isDisabled ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : isOpen ? (
          <LockOpen className="h-4 w-4" />
        ) : (
          <Lock className="h-4 w-4" />
        )}
        {isOpen ? "Open" : "Closed"}
      </Button>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close this production?</AlertDialogTitle>
            <AlertDialogDescription>
              Once it&apos;s closed, any sale or expense the driver syncs for it later is rejected
              and lands in the review queue.
            </AlertDialogDescription>
          </AlertDialogHeader>

          <div className="space-y-4 text-sm">
            <label className="flex items-start gap-3 rounded-md border p-3 cursor-pointer">
              <input
                type="checkbox"
                className="mt-1"
                checked={cashConfirmed}
                disabled={Boolean(cashCollectedAt)}
                onChange={(e) => setCashConfirmed(e.target.checked)}
              />
              <span>
                <span className="font-semibold">Have you collected cash for this production?</span>
                {cashCollectedAt && (
                  <span className="block text-xs text-muted-foreground">
                    Confirmed {formatDateTime(cashCollectedAt)}
                  </span>
                )}
              </span>
            </label>

            <div className="rounded-md border p-3">
              <p className="font-semibold">Make sure the driver has synced their changes</p>
              {drivers === null ? (
                <p className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                  <Loader2 className="h-3 w-3 animate-spin" /> Checking…
                </p>
              ) : drivers.length === 0 ? (
                <p className="mt-1 text-xs text-muted-foreground">No driver accounts found.</p>
              ) : (
                <ul className="mt-1 space-y-1 text-xs">
                  {drivers.map((d) => {
                    const lastSync = d.last_pull_at ? new Date(d.last_pull_at).getTime() : null;
                    const clean = d.pending_count === 0 && lastSync !== null;
                    return (
                      <li key={d.user_id} className={clean ? "text-green-700 dark:text-green-400" : "text-red-600"}>
                        {d.display_name ?? "Driver"}: synced {timeAgo(lastSync)}
                        {d.pending_count > 0
                          ? ` · ${d.pending_count} item(s) not synced yet`
                          : lastSync !== null
                            ? " · nothing waiting"
                            : ""}
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="mt-2 text-xs text-muted-foreground">
                This is as of the driver&apos;s last sync. Ask them to open the app online first.
              </p>
            </div>
          </div>

          <AlertDialogFooter>
            <AlertDialogCancel className="cursor-pointer">Cancel</AlertDialogCancel>
            <Button
              onClick={confirmClose}
              disabled={!cashConfirmed || isDisabled}
              className="cursor-pointer"
            >
              Close production
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};
