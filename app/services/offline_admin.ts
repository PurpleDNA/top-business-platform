"use server";

import { revalidateTag } from "next/cache";
import { createClient } from "@/supabase/server";
import { revalidateAllPaths } from "./revalidate";
import { isAdmin } from "./roles";

// Admin side of the offline-first driver app (docs/adr/0001-offline-first-driver-app.md):
// driver sync status, cash collection before closing a production, and the
// review queue for outbox items the server rejected.

export interface DriverSyncStatus {
  user_id: string;
  display_name: string | null;
  last_push_at: string | null;
  last_pull_at: string | null;
  pending_count: number;
}

export interface OutboxRejection {
  id: string;
  kind: "sale" | "payment_for_sale" | "payment_distribute" | "customer" | "expense";
  payload: Record<string, unknown>;
  reason: string;
  message: string | null;
  depends_on: string | null;
  recorded_at: string;
  submitted_by: string;
  submitted_at: string;
}

const errorMessage = (error: unknown) => {
  const parts = String(error instanceof Error ? error.message : error).split(":");
  return parts[parts.length - 1].trim();
};

export async function getDriverSyncStatus(): Promise<DriverSyncStatus[]> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("driver_sync_status");
    if (error) return [];
    return (data as DriverSyncStatus[]) ?? [];
  } catch {
    return [];
  }
}

export async function setCashCollected(productionId: string, collected: boolean) {
  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("set_cash_collected", {
      p_production_id: productionId,
      p_collected: collected,
    });
    if (error) throw new Error(error.message);
    revalidateTag("productions", {});
    return { status: "SUCCESS", error: "" };
  } catch (error) {
    return { status: "ERROR", error: errorMessage(error) };
  }
}

export async function listOpenRejections(): Promise<OutboxRejection[]> {
  try {
    if (!(await isAdmin())) return [];
    const supabase = await createClient();
    const { data, error } = await supabase
      .from("outbox_rejections")
      .select("*")
      .is("resolved_at", null)
      .order("submitted_at", { ascending: true });
    if (error) return [];
    return (data as OutboxRejection[]) ?? [];
  } catch {
    return [];
  }
}

export async function resubmitRejection(id: string) {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("resubmit_outbox_rejection", { p_id: id });
    if (error) throw new Error(error.message);
    const result = (data as { result: string; message?: string }) ?? { result: "unknown" };
    if (result.result === "applied" || result.result === "duplicate") {
      revalidateTag("sales", {});
      revalidateTag("payments", {});
      revalidateTag("customers", {});
      revalidateTag("productions", {});
      revalidateTag("expenses", {});
      await revalidateAllPaths();
      return { status: "SUCCESS", error: "" };
    }
    if (result.result === "already_resolved") return { status: "SUCCESS", error: "" };
    return { status: "ERROR", error: result.message ?? "Still rejected" };
  } catch (error) {
    return { status: "ERROR", error: errorMessage(error) };
  }
}

export async function discardRejection(id: string) {
  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("discard_outbox_rejection", { p_id: id });
    if (error) throw new Error(error.message);
    await revalidateAllPaths();
    return { status: "SUCCESS", error: "" };
  } catch (error) {
    return { status: "ERROR", error: errorMessage(error) };
  }
}
