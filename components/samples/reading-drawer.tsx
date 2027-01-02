"use client";

/** Colour reading of a lab dip: choose the file the spectrophotometer software exported, and see how far the dip is from the standard. */

import { useMemo, useState } from "react";
import { Drawer, DrawerFooter, Field, SelectField, t } from "@/components/form-kit";
import { QTX_MAX, compare, diffWords, likelyPair, readQtx, type Reading } from "@/lib/dyeing/colour-reading";
import { LightCheck, type Judged } from "@/components/samples/light-check";
import { FileDetails } from "@/components/colour-memory/file-details";
import { machineText, otherMachine, textOf } from "@/lib/dyeing/qtx-file";
import { underLights } from "@/lib/dyeing/lights";
import { dipName } from "@/lib/dyeing/lab-dips";
import type { DipRow } from "@/lib/dyeing/lab-dips-server";

const n = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(2)}`;

export function ReadingDrawer({ dip, judged, onClose, onDone }: { dip: DipRow; judged: Judged; onClose: () => void; onDone: (message: string) => void }) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState("");
  const [pair, setPair] = useState({ standard: -1, sample: -1 });
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const { readings, skipped } = useMemo(() => readQtx(text), [text]);
  const result = useMemo(() => compare(readings, pair.standard, pair.sample), [readings, pair]);

  async function open(files: FileList | null) {
    setErr(null); setText("");
    if (!files?.length) return;
    if ([...files].reduce((s, f) => s + f.size, 0) > QTX_MAX) return setErr("These files are too big. Export only the readings you need.");
    const all = (await Promise.all([...files].map(async f => textOf(await f.arrayBuffer())))).join("\n");
    const got = readQtx(all).readings;
    if (!got.length) return setErr("There is no colour reading in this file. Export it as QTX from the instrument's software.");
    setText(all); setFileName([...files].map(f => f.name).join(" and ")); setPair(likelyPair(got));
  }
  async function save() {
    if (!result) return setErr("Choose the standard and the lab dip's reading.");
    setSaving(true); setErr(null);
    const res = await fetch(`/api/customer-stock/lab-dips/${dip.id}/reading`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, fileName, ...pair }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setSaving(false);
    if (!res?.ok) return setErr(d?.error || "Could not save the reading.");
    onDone(`Colour reading saved with ${dipName(dip)}.`);
  }
  const label = (r: Reading) => `${r.name}${r.kind === "standard" ? " (standard)" : ""}`;
  const choose = (key: "standard" | "sample", title: string) => (
    <Field label={title} required>
      <SelectField inset value={String(pair[key])} onChange={e => setPair(p => ({ ...p, [key]: Number(e.target.value) }))}>
        <option value="-1">Choose…</option>{readings.map((r, i) => <option key={i} value={i}>{label(r)}</option>)}
      </SelectField>
    </Field>
  );
  return (
    <Drawer title={`Colour reading, ${dipName(dip)}`} size="lg" onClose={onClose} subtitle="From the spectrophotometer. The customer still approves on the swatch."
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save reading" saveDisabled={!result} err={err} />}>
      <div className="space-y-5">
        <Field label="QTX file" hint="Export the standard and the lab dip as QTX. When they are in two files, choose both together.">
          <input type="file" multiple accept=".qtx,.txt,text/plain" className="text-[12px] text-stone-400" onChange={e => void open(e.target.files)} />
        </Field>
        {readings.length > 0 && <div className="grid grid-cols-2 gap-3">{choose("standard", "Standard")}{choose("sample", "This lab dip")}</div>}
        {readings.length === 1 && <p className="text-[12px] text-amber-400">This file holds one reading. Choose the file with the standard and the one with the lab dip together.</p>}
        {result && (
          <div className="rounded-lg border border-stone-800 p-4">
            <p className="text-[12px] text-stone-400">Colour difference in daylight</p>
            <p className="text-[20px] font-semibold tabular-nums text-stone-100">{result.diff.de.toFixed(2)}</p>
            <p className="text-[13px] text-stone-200">{diffWords(result.diff).startsWith("no") ? "The difference is too small to see." : `The lab dip is ${diffWords(result.diff)} than the standard.`}</p>
            <p className="mt-2 text-[12px] text-stone-400 tabular-nums">Light to dark {n(result.diff.dL)} · red to green {n(result.diff.da)} · yellow to blue {n(result.diff.db)}</p>
            <div className="mt-3 border-t border-stone-800 pt-2"><LightCheck lights={underLights(result.standardR, result.sampleR)} judged={judged} /></div>
            {otherMachine(result.standardInfo, result.sampleInfo) && <p className="mt-2 text-[12px] text-stone-300">Measured on two machines: the standard on {machineText(result.standardInfo)}, the lab dip on {machineText(result.sampleInfo)}. Two machines can differ a little. Measuring the customer's swatch on yours is safer.</p>}
            {!result.sameSetup && <p className="mt-2 text-[12px] text-amber-400">The two were measured with different instrument settings, so the difference may not be real.</p>}
          </div>
        )}
        {text && <FileDetails key={fileName} text={text} />}
        {skipped.length > 0 && <p className={t.secondary}>Not used: {skipped.slice(0, 5).join("; ")}{skipped.length > 5 ? ` and ${skipped.length - 5} more` : ""}.</p>}
        <p className={t.secondary}>Worked out as CMC 2:1 for the 10 degree observer. Zero is the same colour. Real lamps differ a little, so the swatch under the lamp decides.</p>
      </div>
    </Drawer>
  );
}
