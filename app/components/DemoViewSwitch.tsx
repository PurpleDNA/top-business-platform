"use client";

import Link from "next/link";
import { LayoutDashboard, Truck } from "lucide-react";

// Portfolio demo only: lets the demo account hop between the admin dashboard
// and the driver app. Renders nothing unless the signed-in email matches
// NEXT_PUBLIC_DEMO_EMAIL, which the real business deployment leaves unset.
const DEMO_EMAIL = process.env.NEXT_PUBLIC_DEMO_EMAIL?.toLowerCase();

export function DemoViewSwitch({
  email,
  to,
}: {
  email: string | null | undefined;
  to: "driver" | "admin";
}) {
  if (!DEMO_EMAIL || email?.toLowerCase() !== DEMO_EMAIL) return null;

  const driver = to === "driver";
  const Icon = driver ? Truck : LayoutDashboard;

  return (
    <Link
      href={driver ? "/drive" : "/"}
      className="flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md bg-primary px-2.5 py-1.5 font-sans text-xs font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 transition"
      title={driver ? "Switch to the driver app" : "Switch to the admin dashboard"}
    >
      <Icon size={14} />
      <span>{driver ? "Driver app" : "Admin"}</span>
    </Link>
  );
}
