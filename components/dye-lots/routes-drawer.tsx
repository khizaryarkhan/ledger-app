"use client";

/** Process routes: the organisation's rules, or the steps of one line of a dye lot. */

import { useEffect, useState } from "react";
import { Plus, Trash2, ArrowUp } from "lucide-react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { FINISHES, PROCESSES } from "@/lib/dyeing/receiving";
import { STEPS, STEP_LABELS, FINISH_STEP, withStep, type RouteRule, type Step } from "@/lib/dyeing/routes";

/** Ticked steps in order, with the rest offered. Order is changed by moving a step up. */
function StepPicker({ steps, onChange }: { steps: Step[]; onChange: (s: Step[]) => void }) {
  return (
    <div>
      <ol className="space-y-1">
        {steps.map((s, i) => (
          <li key={s} className="flex items-center gap-2 text-[13px] text-stone-100">
            <span className="w-5 text-right text-stone-500">{i + 1}</span>
            <span className="flex-1">{STEP_LABELS[s]}</span>
            <button type="button" title="Move up" disabled={i === 0} onClick={() => onChange(steps.map((x, k) => (k === i - 1 ? s : k === i ? steps[i - 1] : x)))}
              className="p-1 rounded text-stone-500 hover:text-stone-100 disabled:opacity-30"><ArrowUp size={13} /></button>
            <button type="button" title="Remove" disabled={s === "dye"} onClick={() => onChange(steps.filter(x => x !== s))}
              className="p-1 rounded text-stone-500 hover:text-rose-400 disabled:opacity-30"><Trash2 size={13} /></button>
          </li>
        ))}
      </ol>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {STEPS.filter(s => !steps.includes(s)).map(s => (
          <button key={s} type="button" onClick={() => onChange([...steps, s])} className="rounded-md px-2 py-1 text-[12px] ring-1 ring-stone-700 text-stone-400 hover:text-stone-100">+ {STEP_LABELS[s]}</button>
        ))}
      </div>
    </div>
  );
}

export function LineRouteDrawer({ dyeLotId, lotId, name, current, finishes, ruleSteps, edited, onClose, onDone }: {
  dyeLotId: string; lotId: string; name: string; current: Step[]; finishes: string[]; ruleSteps: Step[]; edited: boolean; onClose: () => void; onDone: (m: string) => void;
}) {
  const [steps, setSteps] = useState<Step[]>(current);
  const [chosen, setChosen] = useState<string[]>(finishes);
  const toggle = (finish: string, on: boolean) => {
    setChosen(c => (on ? [...c, finish] : c.filter(x => x !== finish)));
    const step = FINISH_STEP[finish];
    // A step the route has anyway (heat-set on Lycra) stays when its treatment is unticked.
    if (step && !ruleSteps.includes(step)) setSteps(s => (on ? withStep(s, step) : s.filter(x => x !== step)));
    else if (step && on) setSteps(s => withStep(s, step));
  };
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function save(value: Step[] | null) {
    setSaving(true); setErr(null);
    const res = await fetch(`/api/customer-stock/dye-lots/${dyeLotId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lineRoute: { lotId, steps: value, finishes: value ? chosen : null } }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(d?.error || "Could not save the route"); setSaving(false); return; }
    onDone(value ? "Route saved" : "Route follows the rules again");
  }
  return (
    <Drawer title={`Route · ${name}`} onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={() => save(steps)} saveLabel="Save route" err={err}
        extra={edited ? <button type="button" onClick={() => save(null)} className="text-[13px] text-stone-400 hover:text-stone-100">Follow the rules again</button> : undefined} />}>
      <p className="text-[12px] text-stone-400 mb-1.5">Treatments for this line</p>
      <div className="flex flex-wrap gap-4 text-[13px] text-stone-300 mb-4">
        {FINISHES.map(x => (
          <label key={x} className="flex items-center gap-1.5"><input type="checkbox" checked={chosen.includes(x)} onChange={e => toggle(x, e.target.checked)} />{x}</label>
        ))}
      </div>
      <p className="text-[12px] text-stone-400 mb-1.5">Steps, in order</p>
      <StepPicker steps={steps} onChange={setSteps} />
    </Drawer>
  );
}

export function RoutesDrawer({ onClose, onDone }: { onClose: () => void; onDone: (m: string) => void }) {
  const [rows, setRows] = useState<RouteRule[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/customer-stock/routes").then(r => r.json()).then(d => setRows(Array.isArray(d) ? d : [])).catch(() => setErr("Could not load the routes."));
  }, []);
  const set = (i: number, p: Partial<RouteRule>) => setRows(rs => rs!.map((r, k) => (k === i ? { ...r, ...p } : r)));
  async function save() {
    setSaving(true); setErr(null);
    const res = await fetch("/api/customer-stock/routes", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ routes: rows }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(d?.error || "Could not save the routes"); setSaving(false); return; }
    onDone("Routes saved");
  }
  const pick = (label: string, value: string, options: [string, string][], change: (v: string) => void) => (
    <Field label={label}>
      <SelectField inset value={value} onChange={e => change(e.target.value)}>
        <option value="">Any</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </SelectField>
    </Field>
  );
  return (
    <Drawer size="2xl" title="Process routes" subtitle="A line takes the route that matches it most closely. Slitting is used only for tube grey wanted open." onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save routes" err={err} />}>
      <div className="space-y-4">
        {(rows ?? []).map((r, i) => (
          <div key={i} className="rounded-lg border border-stone-800 p-3 space-y-3">
            <div className="flex items-end gap-2">
              <Field label="Name" className="flex-1"><input className={controlInset} value={r.name} onChange={e => set(i, { name: e.target.value })} /></Field>
              <button type="button" title="Delete this route" onClick={() => setRows(rs => rs!.filter((_, k) => k !== i))} className="p-2 rounded-md text-stone-500 hover:text-rose-400"><Trash2 size={14} /></button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {pick("Process", r.process ?? "", PROCESSES.map(p => [p, p]), v => set(i, { process: v || null }))}
              {pick("Type", r.fabricType ?? "", [["fabric", "Fabric"], ["trim", "Trim"]], v => set(i, { fabricType: v || null }))}
              {pick("Required form", r.form ?? "", [["tube", "Tube"], ["open", "Open width"]], v => set(i, { form: v || null }))}
              {pick("Lycra", r.lycra === null ? "" : String(r.lycra), [["true", "With Lycra"], ["false", "Without"]], v => set(i, { lycra: v === "" ? null : v === "true" }))}
            </div>
            <StepPicker steps={r.steps} onChange={s => set(i, { steps: s })} />
          </div>
        ))}
        {rows && <button type="button" onClick={() => setRows([...rows, { id: null, name: "", process: null, fabricType: null, form: null, lycra: null, steps: ["dye"] }])}
          className="flex items-center gap-1.5 text-[13px] text-stone-400 hover:text-stone-100"><Plus size={14} /> Add a route</button>}
      </div>
    </Drawer>
  );
}
