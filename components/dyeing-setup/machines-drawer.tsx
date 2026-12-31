"use client";

/** Add a whole machine hall at once: tick the types you have, say how many and how big. One question per machine type, not a form per machine. */

import { useState } from "react";
import { Drawer, DrawerFooter, Field, controlInset } from "@/components/form-kit";
import { MACHINE_TYPES, machineNames } from "@/lib/dyeing/setup";

type Row = { on: boolean; count: string; max: string; ratio: string };
const MAX_OF_TYPE = 30;
const isAbove0 = (v: string) => Number.isFinite(Number(v)) && Number(v) > 0;

export function MachinesDrawer({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const [rows, setRows] = useState<Record<string, Row>>(() => Object.fromEntries(MACHINE_TYPES.map(m => [m.type, { on: false, count: "1", max: "", ratio: "" }])));
  const [hours, setHours] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const set = (type: string, p: Partial<Row>) => setRows(r => ({ ...r, [type]: { ...r[type], ...p } }));
  const chosen = MACHINE_TYPES.filter(m => rows[m.type].on);
  const total = chosen.reduce((s, m) => s + (Number(rows[m.type].count) || 0), 0);

  async function save() {
    for (const m of chosen) {
      const r = rows[m.type], n = Number(r.count);
      if (!Number.isInteger(n) || n < 1 || n > MAX_OF_TYPE) return setErr(`${m.type}: how many, from 1 to ${MAX_OF_TYPE}?`);
      if (m.dyes && !isAbove0(r.max)) return setErr(`${m.type}: give the largest batch in kg. Lots are split to fit it.`);
    }
    if (!isAbove0(hours) || Number(hours) > 24) return setErr("Give the hours your machines run in a day, up to 24.");
    setSaving(true); setErr(null);
    const made: string[] = [];
    try {
      const got = await fetch("/api/production/work-centres"), have = await got.json().catch(() => null);
      if (!got.ok || !Array.isArray(have)) throw new Error("Could not read the machines you already have.");
      const taken = have.map((w: { name: string }) => w.name);
      for (const m of chosen) {
        const r = rows[m.type];
        let left = Number(r.count);
        for (const name of machineNames(m.type, left, taken)) {
          const res = await fetch("/api/production/work-centres", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, kind: m.type, steps: m.steps, fabricForm: m.form ?? "", maxLoad: r.max, loadUom: "kg", liquorRatio: r.ratio, hoursPerDay: hours }) });
          const d = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(`${name}: ${d?.error || "could not be saved"}`);
          made.push(name); taken.push(name); left--;
          set(m.type, left ? { count: String(left) } : { on: false });   // so a second try after a problem adds only what is still missing
        }
      }
      onDone(`${made.length} machine${made.length === 1 ? "" : "s"} added.`);
    } catch (e) {
      setAdded(a => [...a, ...made]);
      setErr(e instanceof Error ? e.message : "Could not save.");
    } finally { setSaving(false); }
  }

  return (
    <Drawer title="Add your machines" size="xl" onClose={onClose} subtitle="Tick what you have. Names, costs and details can be changed later under Machines."
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={total ? `Add ${total} machine${total === 1 ? "" : "s"}` : "Add machines"} saveDisabled={!chosen.length} err={err} />}>
      <div className="space-y-4">
        {added.length > 0 && <p className="text-[12px] text-emerald-400">Already added: {added.join(", ")}.</p>}
        <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800">
          {MACHINE_TYPES.map(m => {
            const r = rows[m.type];
            return (
              <li key={m.type} className="px-3 py-2.5">
                <label className="flex cursor-pointer items-center gap-3">
                  <input type="checkbox" checked={r.on} onChange={e => set(m.type, { on: e.target.checked })} />
                  <span className="text-[13px] font-semibold text-stone-100">{m.type}</span>
                  <span className="text-[12px] text-stone-400">{m.what}</span>
                </label>
                {r.on && (
                  <div className="mt-2.5 grid grid-cols-2 sm:grid-cols-3 gap-3 pl-7">
                    <Field label="How many" required><input inputMode="numeric" aria-label={`${m.type}: how many`} className={controlInset} value={r.count} onChange={e => set(m.type, { count: e.target.value })} /></Field>
                    <Field label="Largest batch (kg)" required={m.dyes}><input inputMode="decimal" aria-label={`${m.type}: largest batch in kg`} className={controlInset} value={r.max} onChange={e => set(m.type, { max: e.target.value })} /></Field>
                    {m.dyes && <Field label="Liquor ratio, 1 to" hint="Litres of bath per kg"><input inputMode="decimal" aria-label={`${m.type}: liquor ratio`} className={controlInset} value={r.ratio} onChange={e => set(m.type, { ratio: e.target.value })} /></Field>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <Field label="Hours a day the machines run" required hint="24 if you run day and night. The schedule fills these hours." className="max-w-[16rem]">
          <input inputMode="decimal" className={controlInset} value={hours} onChange={e => setHours(e.target.value)} />
        </Field>
      </div>
    </Drawer>
  );
}
