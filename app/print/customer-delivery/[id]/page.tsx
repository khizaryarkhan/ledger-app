"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { CustomerDeliveryNote, type DeliveryNoteData } from "@/components/customer-delivery-note";
import { DeliveryChallan, type ChallanData } from "@/components/dye-lots/challan-sheet";

export default function PrintCustomerDeliveryPage() {
  const id = String(useParams().id || "");
  const [data, setData] = useState<DeliveryNoteData | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    fetch(`/api/customer-stock/deliveries/${id}`)
      .then(async r => { const d = await r.json().catch(() => null); if (r.ok && d?.lines) setData(d); else setErr(d?.error || "Could not load this delivery note"); })
      .catch(() => setErr("Could not load this delivery note"));
  }, [id]);

  if (err) return <div style={{ padding: 40, fontFamily: "system-ui" }}>{err}</div>;
  if (!data) return <div style={{ padding: 40, fontFamily: "system-ui", color: "#6b7280" }}>Loading…</div>;
  // Goods that went through a dye lot print as a delivery challan; everything else keeps the plain delivery note.
  const challan = data as unknown as ChallanData;
  return challan.lines.every(l => l.challan) && challan.lines.some(l => l.challan?.dyeLotNo) ? <DeliveryChallan data={challan} /> : <CustomerDeliveryNote data={data} />;
}
