"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { JobCardSheet, type JobCardData } from "@/components/job-card-sheet";

export default function PrintJobCardPage() {
  const lotId = String(useParams().lotId || "");
  const [data, setData] = useState<JobCardData | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    fetch(`/api/customer-stock/job-cards/${lotId}`)
      .then(async r => { const d = await r.json().catch(() => null); if (r.ok && d?.card) setData(d); else setErr(d?.error || "Could not load this job card"); })
      .catch(() => setErr("Could not load this job card"));
  }, [lotId]);

  if (err) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err}</div>;
  if (!data) return <div style={{ padding: 40, fontFamily: "system-ui", color: "#6b7280" }}>Loading…</div>;
  return <JobCardSheet data={data} />;
}
