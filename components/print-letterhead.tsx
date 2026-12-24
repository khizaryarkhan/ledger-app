"use client";

/** The sender's name, address and logo at the top of a printed paper. */

import type { Letterhead } from "@/lib/dyeing/letterhead";

export function PrintLetterhead({ from }: { from?: Letterhead | null }) {
  if (!from?.name) return null;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8mm", borderBottom: "1.5px solid #000", paddingBottom: "3mm", marginBottom: "5mm" }}>
      <div>
        <div style={{ fontSize: "14pt", fontWeight: 700 }}>{from.name}</div>
        {from.address && <div style={{ fontSize: "8.5pt", color: "#333" }}>{from.address}</div>}
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {from.logoUrl && <img src={from.logoUrl} alt="" style={{ maxHeight: "16mm", maxWidth: "50mm", objectFit: "contain" }} />}
    </div>
  );
}
