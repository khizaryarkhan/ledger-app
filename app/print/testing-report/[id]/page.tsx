"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { TestingReportSheet, type ReportSheetData } from "@/components/dye-lots/report-sheet";

export default function PrintTestingReportPage() {
  const id = String(useParams().id || "");
  const [report, setReport] = useState<ReportSheetData | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    fetch(`/api/customer-stock/testing-reports?id=${id}`)
      .then(async r => { const d = await r.json().catch(() => null); if (r.ok && d?.id) setReport(d); else setErr(d?.error || "Could not load this report"); })
      .catch(() => setErr("Could not load this report"));
  }, [id]);
  if (err) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err}</div>;
  if (!report) return <div style={{ padding: 40, fontFamily: "system-ui", color: "#6b7280" }}>Loading…</div>;
  return <TestingReportSheet report={report} />;
}
