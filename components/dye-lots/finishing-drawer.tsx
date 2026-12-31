"use client";

/** Working a dye lot batch: wet shade, top-ups, draining, then each line's steps to its finished weight. */

import { useEffect, useState } from "react";
import { CheckCircle2, AlertTriangle } from "lucide-react";
import { Drawer, Field, SelectField, controlInset } from "@/components/form-kit";
import { ShadeName } from "@/components/shade-name";
import { useJob } from "@/components/use-job";
import { Button } from "@/components/ui";
import { fmt } from "@/lib/format";
import { askConfirm } from "@/lib/dialogs";
import { weightQuestion } from "@/lib/dyeing/loss";
import type { finishingState } from "@/lib/dyeing/finishing-server";

type State = Awaited<ReturnType<typeof finishingState>> & { items?: { id: string; name: string; baseUom: string | null }[]; chemicals?: { posted: boolean; reason?: string } | null; finished?: boolean };
type StepView = State["lines"][number]["after"][number];

const SETTINGS: Record<string, [string, string][]> = {
  stenter: [["temp", "Temperature °C"], ["speed", "Speed m/min"], ["overfeed", "Overfeed %"], ["width", "Set width"]],
  compact: [["temp", "Temperature °C"], ["speed", "Speed m/min"], ["overfeed", "Overfeed %"], ["compaction", "Compaction %"]],
};
const RESULTS: [string, string][] = [["match", "Match"], ["topup", "Top-up"], ["hold", "Hold"], ["reject", "Reject"]];
/** The same person records step after step on one tablet, so their name is typed once per device. */
const OPERATOR_KEY = "finishing-operator";

export function FinishingDrawer({ batchId, onClose }: { batchId: string; onClose: () => void }) {
  const { may } = useJob();
  const [state, setState] = useState<State | null>(null);
  const [items, setItems] = useState<NonNullable<State["items"]>>([]);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; good: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);   // what is being saved, in words
  const [add, setAdd] = useState({ itemId: "", qty: "" });
  const [reason, setReason] = useState("");
  const [operator, setOperator] = useState("");
  useEffect(() => { setOperator(localStorage.getItem(OPERATOR_KEY) ?? ""); }, []);
  const nameOperator = (v: string) => { setOperator(v); localStorage.setItem(OPERATOR_KEY, v); };
  const [open, setOpen] = useState<string | null>(null);   // "lotId:step" being recorded
  const [vals, setVals] = useState<Record<string, string>>({});
  const url = `/api/production/batches/${batchId}/finishing`;

  useEffect(() => {
    fetch(url).then(async r => { const d = await r.json().catch(() => null); if (r.ok) { setState(d); setItems(d.items ?? []); } else setErr(d?.error || "Could not load the batch"); });
  }, [url]);

  async function act(body: Record<string, unknown>, doing = "Saving…") {
    setBusy(doing); setErr(null); setNote(null);
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
    if (!res) { setBusy(null); setErr("The internet dropped. Close this and open it again to see whether it was recorded."); return false; }
    const d = await res.json().catch(() => ({}));
    setBusy(null);
    if (!res.ok) { setErr(d?.error || "That did not work"); return false; }
    setState(d);
    if (d.chemicals && !d.chemicals.posted) setNote({ text: `Drained. Chemicals not used up: ${d.chemicals.reason}`, good: false });
    else if (body.action === "drain") setNote({ text: "Drained. The machine is free, and the dyes and chemicals are used up from stock.", good: true });
    if (d.finished) setNote({ text: "Every line is weighed: the batch is finished.", good: true });
    if (body.action === "correct") setNote({ text: "Weight corrected.", good: true });
    return true;
  }

  /** A weight that looks wrong is asked about before it is kept. */
  async function sure(inKg: number) {
    const odd = weightQuestion(inKg, Number(vals.outKg), state?.lossTolerancePct ?? null);
    return !odd || await askConfirm(`${odd} Keep ${vals.outKg} kg?`);
  }
  async function correct(line: State["lines"][number]) {
    if (!(await sure(line.inKg))) return;
    if (await act({ action: "correct", lotId: line.lotId, outKg: vals.outKg, outRolls: vals.outRolls, reason: vals.reason, confirmed: true })) { setOpen(null); setVals({}); }
  }

  async function saveStep(line: State["lines"][number], s: StepView, isLast: boolean) {
    const lotId = line.lotId;
    if (isLast && !(await sure(line.inKg))) return;
    const pick = (keys: string[]) => Object.fromEntries(keys.map(k => [k, vals[k] ?? ""]));
    const ok = await act({ action: "step", lotId, step: s.step, operator, settings: pick((SETTINGS[s.step] ?? []).map(x => x[0])), measures: pick(["gsm", "width"]), ...(isLast ? { outKg: vals.outKg, outRolls: vals.outRolls, confirmed: true } : {}) });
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
          {note && <p role="status" className={`flex items-start gap-2 text-[13px] ${note.good ? "text-emerald-400" : "text-amber-400"}`}>{note.good && <CheckCircle2 size={15} className="mt-0.5" />}{note.text}</p>}
          {busy && <p role="status" className="text-[13px] text-stone-300">{busy}</p>}
          {state.status !== "Done" && <Field label="Operator" hint="Kept on this device"><input className={controlInset} value={operator} onChange={e => nameOperator(e.target.value)} /></Field>}

          {state.status === "Running" && !state.drainedAt && !may("bath") && <p className="text-[13px] text-stone-400">In the bath: the dye master checks the colour and drains it.</p>}
          {state.status === "Running" && !state.drainedAt && may("bath") && (
            <section className="rounded-lg border border-stone-800 p-3 space-y-3">
              <p className="text-[13px] text-stone-300"><ShadeName name={state.shadeWanted.name} colour={state.shadeWanted.colour} depth={state.shadeWanted.depth} size={16} />{state.shadeWanted.ref && ` · ${state.shadeWanted.ref}`}{state.shadeWanted.light && ` · judge under ${state.shadeWanted.light}`}</p>
              <h3 className="text-[13px] font-semibold text-stone-100">In the bath {state.needsShade ? "· the colour must match before draining" : ""}</h3>
              <div className="flex flex-wrap gap-2">
                {RESULTS.map(([k, label]) => <button key={k} type="button" disabled={!!busy} onClick={() => act({ action: "shade", result: k })}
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
                <Button variant="secondary" disabled={!!busy || !add.itemId || !add.qty} onClick={async () => { if (await act({ action: "topup", ...add })) setAdd({ itemId: "", qty: "" }); }}>Add</Button>
              </div>
              {state.additions.map((a, i) => <p key={i} className="text-[12px] text-stone-300">Added {fmt.qty(a.qty)} {a.baseUom} {a.itemName}</p>)}
              {state.needsShade && !state.matched && <Field label="Drain without a match (supervisor's reason)"><input className={controlInset} value={reason} onChange={e => setReason(e.target.value)} /></Field>}
              <Button disabled={!!busy || (state.needsShade && !state.matched && !reason.trim())} onClick={() => act({ action: "drain", overrideReason: reason || undefined }, "Draining, and taking the dyes and chemicals out of stock…")}>Drain the bath</Button>
            </section>
          )}

          {state.drainedAt && (state.shade.length > 0 || state.additions.length > 0 || state.overrideReason) && (
            <section className="rounded-lg border border-stone-800 p-3 space-y-1">
              <h3 className="text-[13px] font-semibold text-stone-100">Dye bath record <span className="font-normal text-stone-500">· internal, not on the customer's report</span></h3>
              {state.shade.length > 0 && <p className="text-[12px] text-stone-400">Colour checks: {state.shade.map(c => c.note || c.result).join(", ")}</p>}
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
                  const can = may("finish") && (early || state.status === "Running" && (next.some(x => x.step === s.step)
                    || (isLast && s.done)));   // the last one again puts a wrong weight right
                  const gsm = s.measures?.gsm;
                  const offBy = gsm != null && line.reqGsm ? Math.round((gsm - line.reqGsm) / line.reqGsm * 1000) / 10 : null;
                  const off = offBy != null && state.gsmTolerancePct != null && Math.abs(offBy) > state.gsmTolerancePct;
                  const canCorrect = may("finish") && isLast && state.status === "Done" && !state.fixedBy && line.outKg != null;
                  const lost = isLast && Number(vals.outKg) > 0 ? line.inKg - Number(vals.outKg) : null;
                  return (
                    <div key={s.step} className="text-[13px]">
                      <div className="flex items-center gap-2">
                        {s.done ? <CheckCircle2 size={14} className="text-emerald-400" /> : <span className="w-3.5 h-3.5 rounded-full ring-1 ring-stone-600" />}
                        <span className={s.done ? "text-stone-300" : "text-stone-100"}>{s.label}</span>
                        {s.done && <span className="text-[12px] text-stone-500">{[s.operator, ...Object.entries({ ...s.settings, ...s.measures }).map(([k, v]) => `${k} ${v}`)].filter(Boolean).join(" · ")}</span>}
                        {offBy != null && offBy !== 0 && <span className={`text-[12px] ${off ? "text-amber-400" : "text-stone-400"}`}>{offBy > 0 ? "+" : ""}{offBy}% from the required GSM{off ? ": outside tolerance, consider Hold" : ""}</span>}
                        {can && open !== id && <button type="button" onClick={() => { setOpen(id); setVals(Object.fromEntries(Object.entries({ ...s.previous, ...(s.done && line.outKg != null ? { outKg: line.outKg, ...(line.outRolls == null ? {} : { outRolls: line.outRolls }) } : {}) }).map(([k, v]) => [k, String(v)]))); }}
                          className={`ml-auto h-9 px-4 rounded-md text-[13px] font-medium ${s.done ? "text-sky-400 hover:underline" : "bg-emerald-600 text-white hover:bg-emerald-500"}`}>{s.done ? "Correct" : "Record"}</button>}
                        {canCorrect && open !== id && <button type="button" onClick={() => { setOpen(id); setVals({ outKg: String(line.outKg), outRolls: line.outRolls == null ? "" : String(line.outRolls) }); }}
                          className="ml-auto text-[12px] text-sky-400 hover:underline">Correct the weight</button>}
                      </div>
                      {isLast && state.status === "Done" && state.fixedBy && <p className="ml-5 text-[12px] text-stone-500">{state.fixedBy}</p>}
                      {open === id && canCorrect && (
                        <div className="mt-2 ml-5 space-y-2">
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{input("outRolls", "Finished rolls")}{input("outKg", "Finished kg")}
                            <Field label="Why" required className="col-span-2"><input className={controlInset} value={vals.reason ?? ""} onChange={e => setVals(v => ({ ...v, reason: e.target.value }))} /></Field>
                          </div>
                          {lost != null && <Lost inKg={line.inKg} lost={lost} tolerance={state.lossTolerancePct} />}
                          <div className="flex gap-2"><Button disabled={!!busy || !vals.outKg || !vals.reason?.trim()} onClick={() => correct(line)}>Save the weight</Button><Button variant="ghost" onClick={() => setOpen(null)}>Cancel</Button></div>
                        </div>
                      )}
                      {open === id && !canCorrect && (
                        <div className="mt-2 ml-5 space-y-2">
                          {s.previous && <p className="text-[12px] text-stone-500">Settings filled from the last run that passed for this fabric and GSM.</p>}
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                            {(SETTINGS[s.step] ?? []).map(([k, label]) => input(k, label))}
                            {(s.step === "stenter" || s.step === "compact") && <>{input("gsm", "Measured GSM")}{input("width", "Measured width")}</>}
                            {isLast && <>{input("outRolls", "Finished rolls")}{input("outKg", "Finished kg")}</>}
                          </div>
                          {lost != null && <Lost inKg={line.inKg} lost={lost} tolerance={state.lossTolerancePct} />}
                          <div className="flex gap-2"><Button disabled={!!busy || (isLast && !vals.outKg)} onClick={() => saveStep(line, s, isLast)}>Done</Button><Button variant="ghost" onClick={() => setOpen(null)}>Cancel</Button></div>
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

/** The loss as the weight is typed, so a slip is seen before it is saved. */
function Lost({ inKg, lost, tolerance }: { inKg: number; lost: number; tolerance: number | null }) {
  const odd = weightQuestion(inKg, inKg - lost, tolerance);
  return (
    <p className={`text-[13px] tabular-nums ${odd ? "text-amber-400" : "text-stone-300"}`}>
      {fmt.weight(inKg)} kg in, {fmt.weight(inKg - lost)} kg out: {odd ?? `${fmt.weight(lost)} kg lost (${Math.round(lost / inKg * 1000) / 10}%).`}
    </p>
  );
}
