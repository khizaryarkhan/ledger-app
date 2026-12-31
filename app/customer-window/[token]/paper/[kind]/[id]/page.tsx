"use client";

/** One paper of a customer window, printed exactly as the dye house prints it. */

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { CustomerDeliveryNote } from "@/components/customer-delivery-note";
import { DeliveryChallan } from "@/components/dye-lots/challan-sheet";
import { TestingReportSheet } from "@/components/dye-lots/report-sheet";
import type { WindowPaper } from "@/lib/dyeing/customer-window-server";

export default function WindowPaperPage() {
  const { token, kind, id } = useParams<{ token: string; kind: string; id: string }>();
  const [paper, setPaper] = useState<WindowPaper | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    fetch(`/api/customer-window/${token}/paper?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`)
      .then(async r => { const d = await r.json().catch(() => null); if (r.ok && d?.kind) setPaper(d); else setErr(d?.error || "Could not load this paper."); })
      .catch(() => setErr("Could not load this paper. Check your connection."));
  }, [token, kind, id]);
  if (err) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err}</div>;
  if (!paper) return <div style={{ padding: 40, fontFamily: "system-ui", color: "#6b7280" }}>Loading…</div>;
  if (paper.kind === "report") return <TestingReportSheet report={paper} />;
  return paper.lines.every(l => l.challan) && paper.lines.some(l => l.challan?.dyeLotNo) ? <DeliveryChallan data={paper} /> : <CustomerDeliveryNote data={paper} />;
}
