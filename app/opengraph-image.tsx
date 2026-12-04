import { ImageResponse } from "next/og";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// The link-preview card shown when the site URL is pasted into Outlook,
// Slack, WhatsApp, LinkedIn, etc.
export const alt = "Top Business: bake it, sell it, track every loaf.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default async function OpengraphImage() {
  const icon = await readFile(join(process.cwd(), "public", "icon.png"));
  const iconSrc = `data:image/png;base64,${icon.toString("base64")}`;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          gap: 56,
          padding: "0 88px",
          background: "linear-gradient(135deg, #1c1917 0%, #0c0a09 100%)",
          color: "#fafaf9",
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={iconSrc} width={300} height={300} alt="" style={{ borderRadius: 48 }} />
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <div style={{ fontSize: 76, fontWeight: 800, letterSpacing: -2 }}>
            Top Business
          </div>
          <div style={{ fontSize: 44, color: "#fb923c", fontWeight: 700 }}>
            Bake it. Sell it. Track every loaf.
          </div>
          <div style={{ fontSize: 28, color: "#a8a29e", maxWidth: 680, lineHeight: 1.35 }}>
            Production, sales, customer debts and an offline driver app for a
            bread business, in one place.
          </div>
        </div>
      </div>
    ),
    size
  );
}
