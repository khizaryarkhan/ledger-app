"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CustomerStatementSheet, type StatementSheetData } from "@/components/customer-statement-sheet";

function Inner() {
  const q = useSearchParams();
  const partyId = q.get("partyId") || "", from = q.get("from") || "", to = q.get("to") || "";
  const [data, setData] = useState<StatementSheetData | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    fetch(`/api/customer-stock/statement?partyId=${encodeURIComponent(partyId)}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`)
      .then(async r => { const d = await r.json().catch(() => null); if (r.ok && d?.rows) setData(d); else setErr(d?.error || "Could not load this statement"); })
      .catch(() => setErr("Could not load this statement"));
  }, [partyId, from, to]);

  if (err) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err}</div>;
  if (!data) return <div style={{ padding: 40, fontFamily: "system-ui", color: "#6b7280" }}>Loading…</div>;
  return <CustomerStatementSheet data={data} />;
}

export default function PrintCustomerStockStatementPage() {
  return <Suspense fallback={<div style={{ padding: 40, fontFamily: "system-ui", color: "#6b7280" }}>Loading…</div>}><Inner /></Suspense>;
}
