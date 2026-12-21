"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { LotLabelSheet, type LotLabelData } from "@/components/lot-label-sheet";

/** /print/lot-labels?receiptId=<id> or ?lotIds=<id>,<id> (optional &size=4x2|3x2|4x6). */
export default function PrintLotLabelsPage() {
  return <Suspense fallback={<div style={{ padding: 40, fontFamily: "system-ui", color: "#6b7280" }}>Loading…</div>}><Labels /></Suspense>;
}

function Labels() {
  const sp = useSearchParams();
  const receiptId = sp.get("receiptId") || "";
  const lotIds = sp.get("lotIds") || "";
  const [data, setData] = useState<LotLabelData | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    const qs = receiptId ? `receiptId=${encodeURIComponent(receiptId)}` : `lotIds=${encodeURIComponent(lotIds)}`;
    fetch(`/api/inventory/lot-labels?${qs}`)
      .then(async r => { const d = await r.json().catch(() => null); if (r.ok && d?.lots) setData(d); else setErr(d?.error || "Could not load these labels"); })
      .catch(() => setErr("Could not load these labels"));
  }, [receiptId, lotIds]);

  if (err) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err}</div>;
  if (!data) return <div style={{ padding: 40, fontFamily: "system-ui", color: "#6b7280" }}>Loading…</div>;
  return <LotLabelSheet data={data} initialSize={sp.get("size") || undefined} />;
}
