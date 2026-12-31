"use client";

/**
 * One load in full: what went in and came out, who ran it, how its loss splits over its source lots against the tolerance,
 * the checks recorded (quality is DERIVED from them: the latest result per check name), and a re-run linked to it.
 */

import { useEffect, useState } from "react";
import { Trash2 } from "lucide-react";
import { useJob } from "@/components/use-job";
import { Button } from "@/components/ui";
import { CellSelect, Drawer, Field, Section, SelectField, controlInset, th, t } from "@/components/form-kit";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDate } from "@/lib/format";
import { CHECK_RESULTS, RERUN_REASONS, SUGGESTED_CHECKS, type QualityStatus } from "@/lib/dyeing/loss";
import { WeighIngredients, type IngredientLine } from "@/components/loads/weigh-ingredients";
import { ServiceCostSection } from "@/components/loads/service-cost-section";

type Detail = {
  id: string; batchNo: string | null; status: string; machine: string; loadUom: string | null; ownerName: string | null; plannedQty: number;
  inQty: number | null; outQty: number | null; startedAt: string | null; endedAt: string | null; operator: string | null; completionNote: string | null;
  rerunOfNo: string | null; rerunReason: string | null; quality: QualityStatus; deliverable: boolean;
  sources: { lotId: string; lotNo: string | null; sourceLotNo: string | null; itemName: string; qty: number; thisIn: number | null; thisOut: number | null }[];
  checks: { id: string; name: string; result: string; value: string | null; note: string | null; checkedAt: string }[];
  lots: { lotId: string; loadedQty: number; lossQty: number; lossPct: number | null; tolerancePct: number | null; verdict: string; abnormalQty: number }[];
  reruns: { id: string; batchNo: string | null; status: string; qty: number; reason: string | null }[];
  canRerun: boolean; rerunLeft: number;
};

type Ingredients = {
  hasFormula: boolean; formula: { code: string; version: number; name: string } | null;
  lines: IngredientLine[];
  consumed: boolean; cost: number | null; docNumber: string | null; canConsume: boolean; blocker: string | null;
};

const QUALITY_TONE: Record<string, string> = { None: "text-stone-500", Passed: "text-emerald-400", Hold: "text-amber-400", Failed: "text-rose-400" };
const RESULT_TONE: Record<string, string> = { Pass: "text-emerald-400", Fail: "text-rose-400", Hold: "text-amber-400" };
const VERDICT: Record<string, { label: string; tone: string }> = {
  abnormal: { label: "Above tolerance", tone: "text-amber-400" }, within: { label: "Within tolerance", tone: "text-emerald-400" },
  gain: { label: "Gain", tone: "text-sky-400" }, report: { label: "Reported only", tone: "text-stone-400" }, none: { label: "", tone: "" },
};
const at = (iso: string | null) => (iso ? `${formatDate(iso.slice(0, 10))} ${iso.slice(11, 16)} UTC` : "—");

/** `actions` are the caller's own next steps, shown beside Close. */
export function LoadDetailDrawer({ id, onClose, onChanged, actions }: { id: string; onClose: () => void; onChanged: (message: string) => void; actions?: React.ReactNode }) {
  const { may } = useJob();
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [chk, setChk] = useState({ name: "", result: "Pass", value: "", note: "" });
  const [re, setRe] = useState({ reason: "off_target", qty: "", plannedStart: "", note: "" });
  const [unsaved, setUnsaved] = useState(false);   // weights typed but not saved
  const [ing, setIng] = useState<Ingredients | null>(null);

  async function load() {
    const r = await fetch(`/api/production/batches/${id}`);
    const j = await r.json().catch(() => null);
    if (!r.ok || !j) { setErr(j?.error || "Could not open that batch."); return; }
    setD(j);
    fetch(`/api/production/batches/${id}/ingredients`).then(x => (x.ok ? x.json() : null)).then(setIng).catch(() => {});
  }
  async function useUp() {
    const j = await call(`/api/production/batches/${id}/ingredients`, "POST");
    if (j) { onChanged(`${d?.batchNo ?? "Batch"} ingredients used up, cost ${fmt.num2(j.cost)}`); load(); }
  }
  useEffect(() => { load(); }, [id]);

  async function call(url: string, method: string, body?: unknown) {
    setErr(null);
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(j?.error || "That did not work."); return null; }
    return j;
  }
  async function addCheck() {
    if (await call(`/api/production/batches/${id}/checks`, "POST", chk)) { setChk(c => ({ ...c, name: "", value: "", note: "" })); load(); }
  }
  async function dropCheck(checkId: string) {
    if (!await askConfirm("Remove this check? To correct a result, record a new one for the same check instead.")) return;
    if (await call(`/api/production/load-checks/${checkId}`, "DELETE")) load();
  }
  async function rerun() {
    const j = await call(`/api/production/batches/${id}/rerun`, "POST", { reason: re.reason, qty: re.qty === "" ? undefined : Number(re.qty), plannedStart: re.plannedStart || undefined, note: re.note || undefined });
    if (j) onChanged(`Re-run ${j.batchNo} planned for ${fmt.qty(j.qty)} (${j.reason.toLowerCase()})`);
  }

  const unit = d?.loadUom ?? "";
  return (
    <Drawer title={d ? `${d.batchNo ?? "Batch"} · ${d.machine}` : "Batch"} size="2xl" onClose={onClose}
      subtitle={d ? `${d.status}${d.ownerName ? ` · ${d.ownerName}` : ""}${d.rerunOfNo ? ` · re-run of ${d.rerunOfNo}${d.rerunReason ? ` (${d.rerunReason.toLowerCase()})` : ""}` : ""}` : undefined}
      footer={<div className="flex items-center justify-between gap-3 px-5 py-3"><span className="text-[12px] text-rose-400">{err}</span><span className="flex items-center gap-3 shrink-0"><Button variant="ghost" onClick={onClose}>Close</Button>{unsaved ? <span className="text-[12px] text-amber-400">Save the weights first</span> : actions}</span></div>}>
      {!d ? <p className="text-[13px] text-stone-500">{err ?? "Loading…"}</p> : (
        <div className="space-y-6">
          <Section title="Result">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[13px]">
              <Fact label="Planned" value={`${fmt.qty(d.plannedQty)} ${unit}`} />
              <Fact label="Went in" value={d.inQty == null ? "—" : `${fmt.qty(d.inQty)} ${unit}`} />
              <Fact label="Came out" value={d.outQty == null ? "—" : `${fmt.qty(d.outQty)} ${unit}`} />
              <Fact label="Loss" value={d.inQty == null || d.outQty == null ? "—" : `${fmt.qty(d.inQty - d.outQty)} ${unit} · ${fmt.qty(((d.inQty - d.outQty) / d.inQty) * 100)} %`} />
              <Fact label="Operator" value={d.operator ?? "—"} />
              <Fact label="Started" value={at(d.startedAt)} />
              <Fact label="Finished" value={at(d.endedAt)} />
              <Fact label="Quality" value={<span className={`font-semibold ${QUALITY_TONE[d.quality]}`}>{d.quality === "None" ? "No checks" : d.quality}</span>} />
            </div>
            {d.completionNote && <p className={t.secondary}>Note: {d.completionNote}</p>}
            {d.status === "Done" && <p className={`text-[12px] ${d.deliverable ? "text-stone-400" : "text-amber-400"}`}>{d.deliverable ? "These goods may be delivered." : `These goods are ${d.quality === "Hold" ? "on hold" : "failed"} and are left out of delivery until a check is passed.`}</p>}
          </Section>

          {(ing?.hasFormula || !!ing?.lines.length) && ing && (
            <Section title="Dyes and chemicals" desc={`${ing.formula ? `${ing.formula.code} v${ing.formula.version} · ` : ""}Record what was actually weighed and from which lots; it is used up from your own stock at lot cost when the batch is finished, and anything left blank is used at the plan. The cost is booked against each item's cost account.`}>
              {ing.consumed ? (
                <div className="rounded-lg border border-stone-800 overflow-hidden">
                  <table className="w-full text-[12px]">
                    <thead><tr className="border-b border-stone-800"><th className={th}>Ingredient</th><th className={`${th} text-right`}>Planned</th><th className={`${th} text-right`}>Used</th><th className={`${th} text-right`}>On hand now</th></tr></thead>
                    <tbody>
                      {ing.lines.map(l => (
                        <tr key={l.itemId} className="border-b border-stone-800/60 last:border-0">
                          <td className="px-2.5 py-1.5 text-stone-200">{l.itemName}</td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-400">{fmt.qty(l.qty)} {l.baseUom ?? ""}</td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{fmt.qty(l.weighed?.qty ?? l.qty)} {l.baseUom ?? ""}{l.variance && l.variance.delta !== 0 ? <span className={l.variance.warn ? "text-amber-400" : "text-stone-500"}> ({l.variance.delta > 0 ? "+" : ""}{fmt.qty(l.variance.delta)})</span> : null}</td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{fmt.qty(l.onHand)} {l.baseUom ?? ""}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                ing.hasFormula && may("weigh") ? <div onInput={() => setUnsaved(true)}><WeighIngredients id={id} lines={ing.lines} call={call} onSaved={() => { setUnsaved(false); load(); }} /></div>
                  : <p className="text-[12px] text-stone-300">{ing.lines.map(l => `${fmt.qty(l.qty)} ${l.baseUom ?? ""} ${l.itemName}`).join(", ")}{ing.hasFormula ? " planned." : " added at the bath."}</p>
              )}
              {ing.consumed
                ? <p className="text-[12px] text-emerald-400">Used up{ing.cost != null ? ` · cost ${fmt.num2(ing.cost)}` : ""}{ing.docNumber ? ` · entry ${ing.docNumber}` : ""}</p>
                : (
                  <div className="flex items-center gap-3">
                    {may("weigh") && <Button onClick={useUp} disabled={!ing.canConsume}>Use up ingredients now</Button>}
                    <span className={`text-[12px] ${ing.lines.some(l => l.short > 0) ? "text-amber-400" : "text-stone-400"}`}>{ing.blocker ?? (ing.lines.some(l => l.short > 0) ? "Some stock is short: receive it first." : "Not used up yet.")}</span>
                  </div>
                )}
            </Section>
          )}

          {d.status !== "Cancelled" && may("bill") && <ServiceCostSection id={id} call={call} onChanged={load} />}

          <Section title="Source lots and loss" desc="Loss is shared back to each lot by how much of it the batch took, and judged over every finished batch the lot went through.">
            <div className="rounded-lg border border-stone-800 overflow-hidden">
              <table className="w-full text-[12px]">
                <thead><tr className="border-b border-stone-800"><th className={th}>Lot</th><th className={`${th} text-right`}>Took</th><th className={`${th} text-right`}>In</th><th className={`${th} text-right`}>Out</th><th className={`${th} text-right`}>Lot loss</th><th className={th}>Against tolerance</th></tr></thead>
                <tbody>
                  {d.sources.map(s => {
                    const l = d.lots.find(x => x.lotId === s.lotId); const v = l ? VERDICT[l.verdict] : null;
                    return (
                      <tr key={s.lotId} className="border-b border-stone-800/60 last:border-0">
                        <td className="px-2.5 py-1.5"><span className="font-mono text-stone-200">{s.lotNo}</span>{s.sourceLotNo ? <span className="text-stone-500"> ({s.sourceLotNo})</span> : null}<div className="text-stone-500">{s.itemName}</div></td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{fmt.qty(s.qty)}</td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{s.thisIn == null ? "—" : fmt.qty(s.thisIn)}</td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{s.thisOut == null ? "—" : fmt.qty(s.thisOut)}</td>
                        <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{l?.lossPct == null ? "—" : `${fmt.qty(l.lossPct)} %`}</td>
                        <td className={`px-2.5 py-1.5 ${v?.tone ?? ""}`}>{v?.label}{l?.verdict === "abnormal" ? ` · ${fmt.qty(l.abnormalQty)} over` : ""}{l?.tolerancePct != null ? <span className="text-stone-500"> (limit {fmt.qty(l.tolerancePct)} %)</span> : null}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Section>

          <Section title="Checks" desc="Record each check as Pass, Fail or Hold. The batch's quality is the latest result of every check: any Hold holds it, any Fail fails it. A failed check is cleared by recording a new Pass for it.">
            <div className="space-y-2">
              {d.checks.length === 0 && <p className={t.secondary}>No check recorded.</p>}
              {d.checks.map(c => (
                <div key={c.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-stone-800 px-3 py-1.5 text-[12px]">
                  <span className="text-[13px] text-stone-200 font-medium">{c.name}</span>
                  <span className={`font-semibold ${RESULT_TONE[c.result] ?? ""}`}>{c.result}</span>
                  {c.value && <span className="text-stone-400">{c.value}</span>}
                  <span className="text-stone-500">{at(c.checkedAt)}</span>
                  {c.note && <span className="text-stone-400 basis-full">{c.note}</span>}
                  {may("check") && <button onClick={() => dropCheck(c.id)} className="ml-auto p-1 text-stone-600 hover:text-rose-400" aria-label="Remove check"><Trash2 size={12} /></button>}
                </div>
              ))}
              {d.status !== "Cancelled" && may("check") && (
                <div className="grid grid-cols-[1.4fr_7rem_1fr_1.6fr_auto] gap-2 items-end">
                  <Field label="Check"><input list="check-names" className={controlInset} value={chk.name} onChange={e => setChk(c => ({ ...c, name: e.target.value }))} placeholder="e.g. Appearance" /></Field>
                  <Field label="Result"><CellSelect value={chk.result} onChange={e => setChk(c => ({ ...c, result: e.target.value }))}>{CHECK_RESULTS.map(r => <option key={r}>{r}</option>)}</CellSelect></Field>
                  <Field label="Measured"><input className={controlInset} value={chk.value} onChange={e => setChk(c => ({ ...c, value: e.target.value }))} /></Field>
                  <Field label="Note"><input className={controlInset} value={chk.note} maxLength={255} onChange={e => setChk(c => ({ ...c, note: e.target.value }))} /></Field>
                  <Button onClick={addCheck} disabled={!chk.name.trim()}>Record</Button>
                  <datalist id="check-names">{SUGGESTED_CHECKS.map(n => <option key={n} value={n} />)}</datalist>
                </div>
              )}
            </div>
          </Section>

          {((d.canRerun && may("redye")) || d.reruns.length > 0) && (
            <Section title="Run again" desc="A re-run is a new batch linked to this one, drawing from the same lots in the same proportions. Its own loss adds to each lot's loss; the quantity is not counted as new material.">
              {d.reruns.length > 0 && <p className={t.secondary}>Re-runs: {d.reruns.map((r, i) => <span key={r.id}>{i ? " · " : ""}{r.batchNo} ({fmt.qty(r.qty)}, {r.status.toLowerCase()}{r.reason ? `, ${(RERUN_REASONS as Record<string, string>)[r.reason]?.toLowerCase() ?? r.reason}` : ""})</span>)}</p>}
              {d.canRerun && may("redye") && (
                <div className="grid grid-cols-[1.4fr_1fr_1fr_auto] gap-2 items-end">
                  <Field label="Why"><SelectField inset value={re.reason} onChange={e => setRe(r => ({ ...r, reason: e.target.value }))}>{Object.entries(RERUN_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</SelectField></Field>
                  <Field label={`Quantity (up to ${fmt.qty(d.rerunLeft)})`}><input inputMode="decimal" className={controlInset} value={re.qty} placeholder={String(d.rerunLeft)} onChange={e => setRe(r => ({ ...r, qty: e.target.value }))} /></Field>
                  <Field label="Planned day"><input type="date" className={controlInset} value={re.plannedStart} onChange={e => setRe(r => ({ ...r, plannedStart: e.target.value }))} /></Field>
                  <Button onClick={rerun}>Plan re-run</Button>
                </div>
              )}
            </Section>
          )}
        </div>
      )}
    </Drawer>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return <div><div className="text-[11px] uppercase tracking-wide text-stone-500">{label}</div><div className="text-stone-200 tabular-nums">{value}</div></div>;
}
