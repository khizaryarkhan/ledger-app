"use client";

/** Read the customer's swatch before anything is dyed, so the nearest colours already dyed can be found. */

import { useState } from "react";
import { Drawer, DrawerFooter, t } from "@/components/form-kit";
import { ReadingNote } from "@/components/colour-memory/reading-note";
import { suggestFrom } from "@/lib/dyeing/colour-reading";
import { SwatchFile, type SwatchPick } from "@/components/colour-memory/swatch-file";

export function SwatchDrawer({ sample, onClose, onDone }: { sample: { id: string; sampleNo: string; colour: string; colourFamily: string | null }; onClose: () => void; onDone: (message: string) => void }) {
  const [pick, setPick] = useState<SwatchPick | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save() {
    if (!pick) return setErr("Choose the file first.");
    setSaving(true); setErr(null);
    const res = await fetch(`/api/customer-stock/samples/${sample.id}/reading`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: pick.text, reading: pick.at, fileName: pick.fileName }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setSaving(false);
    if (!res?.ok) return setErr(d?.error || "Could not save the reading.");
    onDone(`${sample.sampleNo}: the swatch reading is saved.`);
  }
  return (
    <Drawer title={`Read the swatch, ${sample.sampleNo}`} size="md" onClose={onClose} subtitle="The colour the customer wants, from the spectrophotometer."
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save reading" saveDisabled={!pick} err={err} />}>
      <div className="space-y-4">
        <SwatchFile onPick={setPick} hint="Measure the customer's swatch and export it as QTX." />
        {pick && <ReadingNote text={pick.text} read={{ ...pick.swatch, ...suggestFrom(pick.swatch) }} wanted={{ name: sample.colour, colour: sample.colourFamily }} />}
        <p className={t.secondary}>It is compared with every colour you have dyed. The customer still approves on the swatch.</p>
      </div>
    </Drawer>
  );
}
