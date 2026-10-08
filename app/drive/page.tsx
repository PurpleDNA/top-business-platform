import type { Metadata } from "next";
import { DriveApp } from "./DriveApp";

export const metadata: Metadata = {
  title: "Top Business · Driver",
};

// The offline-first driver app (docs/adr/0001-offline-first-driver-app.md).
// Deliberately fetches nothing on the server: everything it shows comes from
// IndexedDB, so the service worker can serve this page's HTML offline.
export default function DrivePage() {
  return <DriveApp />;
}
