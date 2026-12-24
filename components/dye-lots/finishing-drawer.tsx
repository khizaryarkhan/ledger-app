"use client";

/** Working a dye lot batch: wet shade, top-ups, draining, then each line's steps to its finished weight. */

import { useEffect, useState } from "react";
import { CheckCircle2, AlertTriangle } from "lucide-react";
import { Drawer, Field, SelectField, controlInset } from "@/components/form-kit";
import { Button } from "@/components/ui";
import { fmt } from "@/lib/format";
import type { finishingState } from "@/lib/dyeing/finishing-server";

type State = Awaited<ReturnType<typeof finishingState>> & { items?: { id: string; name: string; baseUom: string | null }[]; chemicals?: { posted: boolean; reason?: string } | null; finished?: boolean };
type StepView = State["lines"][number]["after"][number];

const SETTINGS: Record<string, [string, string][]> = {
  stenter: [["temp", "Temperature °C"], ["speed", "Speed m/min"], ["overfeed", "Overfeed %"], ["width", "Set width"]],
  compact: [["temp", "Temperature °C"], ["speed", "Speed m/min"], ["overfeed", "Overfeed %"], ["compaction", "Compaction %"]],
};
const RESULTS: [string, string][] = [["match", "Match"], ["topup", "Top-up"], ["hold", "Hold"], ["reject", "Reject"]];

export function FinishingDrawer({ batchId, onClose }: { batchId: string; onClose: () => void }) {
  const [state, setState] = useState<State | null>(null);
  const [items, setItems] = useState<NonNullable<State["items"]>>([]);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [add, setAdd] = useState({ itemId: "", qty: "" });
  const [reason, setReason] = useState("");
  const [operator, setOperator] = useState("");
  const [open, setOpen] = useState<string | null>(null);   // "lotId:step" being recorded
  const [vals, setVals] = useState<Record<string, string>>({});
  const url = `/api/production/batches/${batchId}/finishing`;

  useEffect(() => {
    fetch(url).then(async r => { const d = await r.json().catch(() => null); if (r.ok) { setState(d); setItems(d.items ?? []); } else setErr(d?.error || "Could not load the batch"); });
  }, [url]);

  async function act(body: Record<string, unknown>) {
    setBusy(true); setErr(null); setNote(null);
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) { setErr(d?.error || "That did not work"); return false; }
    setState(d);
    if (d.chemicals && !d.chemicals.posted) setNote(`Drained. Chemicals not used up: ${d.chemicals.reason}`);
    if (d.finished) setNote("Every line is weighed: the batch is finished.");
    return true;
  }

  async function saveStep(lotId: string, s: StepView, isLast: boolean) {
    const pick = (keys: string[]) => Object.fromEntries(keys.map(k => [k, vals[k] ?? ""]));
    const ok = await act({ action: "step", lotId, step: s.step, operator, settings: pick((SETTINGS[s.step] ?? []).map(x => x[0])), measures: pick(["gsm", "width"]), ...(isLast ? { outKg: vals.outKg, outRolls: vals.outRolls } : {}) });
    if (ok) { setOpen(null); setVals({}); }
  }

  const input = (key: string, label: string) => (
    <Field key={key} label={label}><input inputMode="decimal" className={controlInset} value={vals[key] ?? ""} onChange={e => setVals(v => ({ ...v, [key]: e.target.value }))} /></Field>
  );

  return (
    <Drawer size="2xl" title={state ? `${state.batchNo} · dye lot ${state.dyeLotNo}` : "Batch"} onClose={onClose}>
      {!state ? <p className="text-[13px] text-stone-500">{err ?? "Loading…"}</p> : (
        <div className="space-y-5">
          {err && <p className="flex items-start gap-2 text-[13px] text-rose-400"><AlertTriangle size={15} className="mt-0.5" /> {err}</p>}
          {note && <p className="text-[13px] text-amber-400">{note}</p>}
          <Field label="Operator"><input className={controlInset} value={operator} onChange={e => setOperator(e.target.value)} /></Field>

          {state.status === "Running" && !state.drainedAt && (
            <section className="rounded-lg border border-stone-800 p-3 space-y-3">
              <h3 className="text-[13px] font-semibold text-stone-100">In the bath {state.needsShade ? "· the shade must match before draining" : ""}</h3>
              <div className="flex flex-wrap gap-2">
                {RESULTS.map(([k, label]) => <button key={k} type="button" disabled={busy} onClick={() => act({ action: "shade", result: k })}
                  className="h-9 px-4 rounded-md text-[13px] ring-1 ring-stone-700 bg-stone-800 text-stone-200 hover:ring-stone-500">{label}</button>)}
              </div>
              {state.shade.length > 0 && <p className="text-[12px] text-stone-400">Checks: {state.shade.map(c => c.note || c.result).join(", ")}</p>}
              <div className="flex items-end gap-2">
                <Field label="Added to the bath" className="flex-1">
                  <SelectField inset value={add.itemId} onChange={e => setAdd(a => ({ ...a, itemId: e.target.value }))}>
                    <option value="">Choose…</option>{items.map(i => <option key={i.id} value={i.id}>{i.name} ({i.baseUom})</option>)}
                  </SelectField>
                </Field>
                <Field label="Quantity"><input inputMode="decimal" className={controlInset} value={add.qty} onChange={e => setAdd(a => ({ ...a, qty: e.target.value }))} /></Field>
                <Button variant="secondary" disabled={busy || !add.itemId || !add.qty} onClick={async () => { if (await act({ action: "topup", ...add })) setAdd({ itemId: "", qty: "" }); }}>Add</Button>
              </div>
              {state.additions.map((a, i) => <p key={i} className="text-[12px] text-stone-300">Added {fmt.qty(a.qty)} {a.baseUom} {a.itemName}</p>)}
              {state.needsShade && !state.matched && <Field label="Drain without a match (supervisor's reason)"><input className={controlInset} value={reason} onChange={e => setReason(e.target.value)} /></Field>}
              <Button disabled={busy || (state.needsShade && !state.matched && !reason.trim())} onClick={() => act({ action: "drain", overrideReason: reason || undefined })}>Drain the bath</Button>
            </section>
          )}

          {state.drainedAt && (state.shade.length > 0 || state.additions.length > 0 || state.overrideReason) && (
            <section className="rounded-lg border border-stone-800 p-3 space-y-1">
              <h3 className="text-[13px] font-semibold text-stone-100">Dye bath record <span className="font-normal text-stone-500">· internal, not on the customer's report</span></h3>
              {state.shade.length > 0 && <p className="text-[12px] text-stone-400">Shade checks: {state.shade.map(c => c.note || c.result).join(", ")}</p>}
              {state.additions.map((a, i) => <p key={i} className="text-[12px] text-stone-300">Added {fmt.qty(a.qty)} {a.baseUom} {a.itemName}</p>)}
              {state.overrideReason && <p className="text-[12px] text-amber-400">Drained without a match: {state.overrideReason}</p>}
            </section>
          )}

          {state.lines.map(line => {
            const steps = [...line.before, ...line.after];
            const next = [...line.before.filter(s => !s.done), ...(state.drainedAt ? [line.after.find(s => !s.done)].filter(Boolean) as StepView[] : [])];
            return (
              <section key={line.lotId} className="rounded-lg border border-stone-800 p-3 space-y-2">
                <h3 className="text-[13px] font-semibold text-stone-100">{line.label} <span className="font-normal text-stone-400">· {line.rolls != null ? `${line.rolls} rolls, ` : ""}{fmt.qty(line.inKg)} kg in{line.outKg != null ? ` · ${line.outRolls ?? "—"} rolls, ${fmt.qty(line.outKg)} kg finished` : ""}</span></h3>
                {line.reqGsm != null && <p className="text-[12px] text-stone-500">Required {fmt.qty(line.reqGsm)} gsm{line.reqWidth ? `, ${fmt.qty(line.reqWidth)}"` : ""}</p>}
                {steps.map(s => {
                  const id = `${line.lotId}:${s.step}`, isLast = line.after[line.after.length - 1].step === s.step;
                  // The last step can be sent again if the batch did not finish the first time.
                  // A step before the bath may be done while the batch is still only planned.
                  const early = state.status === "Planned" && !s.done && line.before.some(x => x.step === s.step);
                  const can = early || state.status === "Running" && (next.some(x => x.step === s.step)
                    || (isLast && s.done && (line.outKg == null || state.lines.every(l => l.outKg != null))));
                  const gsm = s.measures?.gsm;
                  const off = gsm != null && line.reqGsm && state.gsmTolerancePct != null && Math.abs(gsm - line.reqGsm) / line.reqGsm * 100 > state.gsmTolerancePct;
                  return (
                    <div key={s.step} className="text-[13px]">
                      <div className="flex items-center gap-2">
                        {s.done ? <CheckCircle2 size={14} className="text-emerald-400" /> : <span className="w-3.5 h-3.5 rounded-full ring-1 ring-stone-600" />}
                        <span className={s.done ? "text-stone-300" : "text-stone-100"}>{s.label}</span>
                        {s.done && <span className="text-[12px] text-stone-500">{[s.operator, ...Object.entries({ ...s.settings, ...s.measures }).map(([k, v]) => `${k} ${v}`)].filter(Boolean).join(" · ")}</span>}
                        {off && <span className="text-[12px] text-amber-400">GSM outside tolerance: consider Hold</span>}
                        {can && open !== id && <button type="button" onClick={() => { setOpen(id); setVals(Object.fromEntries(Object.entries(s.previous ?? {}).map(([k, v]) => [k, String(v)]))); }} className="text-[12px] text-sky-400 hover:underline">Record</button>}
                      </div>
                      {open === id && (
                        <div className="mt-2 ml-5 space-y-2">
                          {s.previous && <p className="text-[12px] text-stone-500">Settings filled from the last run that passed for this fabric and GSM.</p>}
                          <div className="grid grid-cols-4 gap-2">
                            {(SETTINGS[s.step] ?? []).map(([k, label]) => input(k, label))}
                            {(s.step === "stenter" || s.step === "compact") && <>{input("gsm", "Measured GSM")}{input("width", "Measured width")}</>}
                            {isLast && <>{input("outRolls", "Finished rolls")}{input("outKg", "Finished kg")}</>}
                          </div>
                          <div className="flex gap-2"><Button disabled={busy} onClick={() => saveStep(line.lotId, s, isLast)}>Done</Button><Button variant="ghost" onClick={() => setOpen(null)}>Cancel</Button></div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            );
          })}
        </div>
      )}
    </Drawer>
  );
}
