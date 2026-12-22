"use client";

/** Set or change the job card of one lot: the shade, the wash and the Expected Completion Date. */

import { useState } from "react";
import { Drawer, DrawerFooter, Field, controlInset } from "@/components/form-kit";
import type { JobCard } from "@/lib/dyeing/job-card";

export type JobCardLot = { id: string; lotNo: string | null; itemName: string; ownerName: string; card: JobCard | null };

export function JobCardDrawer({ lot, onClose, onDone }: { lot: JobCardLot; onClose: () => void; onDone: (message: string) => void }) {
  const [shade, setShade] = useState(lot.card?.shade ?? "");
  const [wash, setWash] = useState(lot.card?.wash ?? "");
  const [promisedDate, setPromised] = useState(lot.card?.promisedDate ?? "");
  const [note, setNote] = useState(lot.card?.note ?? "");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/customer-stock/job-cards/${lot.id}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ shade, wash, promisedDate, note }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not save the job card");
      onDone(`Job card for lot ${lot.lotNo ?? ""} saved.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Drawer title={`Job card · ${lot.lotNo ?? ""}`} subtitle={`${lot.ownerName} · ${lot.itemName}`} onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save job card" err={err} />}>
      <div className="space-y-4">
        <Field label="Shade" hint="As the customer names it, for example Navy 19-4024"><input className={controlInset} value={shade} onChange={e => setShade(e.target.value)} /></Field>
        <Field label="Wash" hint="For example enzyme wash, stone wash, soft finish"><input className={controlInset} value={wash} onChange={e => setWash(e.target.value)} /></Field>
        <Field label="Expected Completion Date" hint="When the customer expects the goods back"><input type="date" className={controlInset} value={promisedDate} onChange={e => setPromised(e.target.value)} /></Field>
        <Field label="Note"><input className={controlInset} value={note} onChange={e => setNote(e.target.value)} /></Field>
        <a href={`/print/job-card/${lot.id}`} target="_blank" rel="noopener noreferrer" className="inline-block text-[13px] text-sky-400 hover:underline">
          Print the saved job card
        </a>
      </div>
    </Drawer>
  );
}
