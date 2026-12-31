"use client";

/** How many days are counted after dyeing, where that number comes from, and a way to say it yourself. */

import { useState } from "react";
import { Drawer, DrawerFooter, Field, controlInset, t } from "@/components/form-kit";
import type { Pace } from "@/lib/dyeing/late";

export function DaysAfter({ pace, set, canSet, onSaved }: { pace: Pace; set: number | null; canSet: boolean; onSaved: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const n = pace.dyeToDone + pace.doneToOut;
  async function save() {
    setSaving(true); setErr(null);
    const r = await fetch("/api/production/late", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ daysAfterDyeing: days.trim() }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setSaving(false);
    if (!r?.ok) return setErr(d?.error || "Could not save this.");
    setOpen(false); onSaved(d.daysAfterDyeing == null ? "Measured from your own batches again." : `Counting ${d.daysAfterDyeing} days after dyeing.`);
  }
  return (
    <p className={`mt-1 text-[13px] ${pace.basis === "assumed" ? "text-amber-400" : "text-stone-400"}`}>
      Counts {n} day{n === 1 ? "" : "s"} from dyeing to delivery, {pace.basis === "set" ? "as you set it" : pace.basis === "measured" ? `the usual time of your last ${pace.batches} batches` : "which is only a guess until 5 batches have been dyed and delivered here"}.
      {canSet && <button type="button" className="ml-2 text-sky-400 hover:underline" onClick={() => { setDays(set == null ? "" : String(set)); setErr(null); setOpen(true); }}>Change</button>}
      {open && (
        <Drawer title="Days after dyeing" size="md" onClose={() => setOpen(false)} subtitle="Finishing, checking and delivery together."
          footer={<DrawerFooter saving={saving} onClose={() => setOpen(false)} onSave={save} saveLabel="Save" err={err} />}>
          <Field label="Days from dyeing to delivery" hint="Leave it empty to use the usual time of your own batches"><input inputMode="numeric" className={controlInset} value={days} onChange={e => setDays(e.target.value)} /></Field>
          <p className={`${t.secondary} mt-3`}>Every day counts as a working day, as on the batch schedule.</p>
        </Drawer>
      )}
    </p>
  );
}
