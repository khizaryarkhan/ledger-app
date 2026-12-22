"use client";

/**
 * Finish a running load: what actually went in and came out, who ran it. The loss is shown as it is typed against the customer's
 * tolerance (or the organisation default). Above the tolerance is a warning, never a block: the goods already went through.
 */

import { useEffect, useState } from "react";
import { Drawer, DrawerFooter, Field, controlInset, t } from "@/components/form-kit";
import { fmt } from "@/lib/format";
import { completionError, lossVerdict, toleranceFor } from "@/lib/dyeing/loss";

export type FinishLoad = { id: string; batchNo: string | null; plannedQty: number; loadUom: string | null; machine: string; ownerName: string | null; ownerPartyId: string | null };

export function FinishLoadDrawer({ load, onClose, onDone }: { load: FinishLoad; onClose: () => void; onDone: (message: string, warn: boolean) => void }) {
  const [f, setF] = useState({ inQty: String(load.plannedQty), outQty: "", operator: "", note: "" });
  const [rules, setRules] = useState<{ partyId: string | null; pct: number }[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/production/loss-tolerances").then(r => r.json()).then(d => setRules(Array.isArray(d) ? d.map((x: any) => ({ partyId: x.partyId ?? null, pct: Number(x.pct) })) : [])).catch(() => {});
  }, []);
  const set = (k: keyof typeof f, v: string) => setF(p => ({ ...p, [k]: v }));

  const inQty = Number(f.inQty), outQty = Number(f.outQty);
  const problem = f.outQty === "" ? "Enter the quantity that came out." : completionError({ inQty, outQty });
  const lossQty = problem ? null : inQty - outQty;
  const lossPct = lossQty == null ? null : (lossQty / inQty) * 100;
  const tol = toleranceFor(load.ownerPartyId, rules);
  const verdict = lossPct == null ? null : lossVerdict(lossPct, tol, inQty);
  const unit = load.loadUom ?? "";

  async function save() {
    setSaving(true); setErr(null);
    const r = await fetch(`/api/production/batches/${load.id}/complete`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ inQty, outQty, operator: f.operator, note: f.note }) });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) { setErr(d?.error || "Could not finish the batch."); return; }
    const bad = (d.abnormal ?? []).length;
    const ing = d.ingredients as { posted: boolean; cost?: number; reason?: string } | null | undefined;
    const sc = d.serviceCost as { costed: boolean; total?: number } | null | undefined;
    const scText = sc?.costed ? ` · cost to run ${fmt.num2(sc.total ?? 0)}` : "";
    const ingText = !ing ? "" : ing.posted ? ` · ingredients used up${ing.cost == null ? "" : `, cost ${fmt.num2(ing.cost)}`}`: ` · ingredients NOT used up: ${ing.reason ?? "see the batch"}`;
    onDone(`${load.batchNo ?? "Batch"} finished · ${d.lossPct == null ? "" : `loss ${fmt.qty(d.lossPct)}%`}${bad ? ` · above tolerance on ${bad} lot${bad === 1 ? "" : "s"}` : ""}${ingText}${scText}`, bad > 0 || (!!ing && !ing.posted));
  }

  return (
    <Drawer title={`Finish ${load.batchNo ?? "batch"}`} subtitle={`${load.machine}${load.ownerName ? ` · ${load.ownerName}` : ""} · planned ${fmt.qty(load.plannedQty)} ${unit}`.trim()} onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Finish batch" err={err} saveDisabled={!!problem} />}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Field label={`Went in${unit ? ` (${unit})` : ""}`} required hint="What was actually loaded."><input inputMode="decimal" className={controlInset} value={f.inQty} onChange={e => set("inQty", e.target.value)} /></Field>
          <Field label={`Came out${unit ? ` (${unit})` : ""}`} required hint="Measured after the process."><input inputMode="decimal" className={controlInset} value={f.outQty} onChange={e => set("outQty", e.target.value)} autoFocus /></Field>
        </div>
        {verdict && lossQty != null && lossPct != null && (
          <div className={`rounded-lg border px-3 py-2 text-[13px] ${verdict.kind === "abnormal" ? "border-amber-700/60 text-amber-300" : verdict.kind === "gain" ? "border-sky-800/60 text-sky-300" : "border-stone-800 text-stone-300"}`}>
            {verdict.kind === "gain"
              ? <>Gain of <b>{fmt.qty(-lossQty)} {unit}</b> ({fmt.qty(-lossPct)} %).</>
              : <>Loss of <b>{fmt.qty(lossQty)} {unit}</b> ({fmt.qty(lossPct)} %){tol == null ? ". No tolerance is set, so it is only reported." : verdict.kind === "abnormal" ? `: above the ${fmt.qty(tol)} % tolerance by ${fmt.qty(verdict.abnormalQty)} ${unit}. You can still finish; it will be flagged.` : `, within the ${fmt.qty(tol)} % tolerance.`}</>}
          </div>
        )}
        <Field label="Operator" hint="Who ran it."><input className={controlInset} value={f.operator} onChange={e => set("operator", e.target.value)} /></Field>
        <Field label="Note"><input className={controlInset} value={f.note} maxLength={255} onChange={e => set("note", e.target.value)} /></Field>
        <p className={t.hint}>Start and finish times are taken from when the batch was started and finished here.</p>
      </div>
    </Drawer>
  );
}
