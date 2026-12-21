"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { WeighOutSheet, type WeighOutData } from "@/components/weigh-out-sheet";

export default function PrintWeighOutPage() {
  const id = String(useParams().id || "");
  const [data, setData] = useState<WeighOutData | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    fetch(`/api/production/batches/${id}/weigh-out`)
      .then(async r => { const d = await r.json().catch(() => null); if (r.ok && d?.lines) setData(d); else setErr(d?.error || "Could not load this sheet"); })
      .catch(() => setErr("Could not load this sheet"));
  }, [id]);

  if (err) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err}</div>;
  if (!data) return <div style={{ padding: 40, fontFamily: "system-ui", color: "#6b7280" }}>Loading…</div>;
  return <WeighOutSheet data={data} />;
}
