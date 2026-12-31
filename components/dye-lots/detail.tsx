"use client";

/** One dye lot: the job card, its fabric and its machine batches. */

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Loader2, Printer, Plus, Trash2, Cog } from "lucide-react";
import { Button, Toast } from "@/components/ui";
import { ListPage, ListPageHeader, listTable, listRow, listNumCell } from "@/components/list-view";
import { SelectField, controlCompact } from "@/components/form-kit";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { useDipYes } from "@/components/samples/dip-yes";
import { LAB_DIPS, LAB_DIP_LABELS, type LabDip } from "@/lib/dyeing/dye-lot";
import { reachCheck, type ProcessLimit } from "@/lib/dyeing/reach";
import { BatchDrawer } from "@/components/dye-lots/batch-drawer";
import { LotDrawer } from "@/components/dye-lots/lot-drawer";
import { FinishingDrawer } from "@/components/dye-lots/finishing-drawer";
import { PreflightDrawer } from "@/components/dye-lots/preflight-drawer";
import { TestingSection } from "@/components/dye-lots/testing-section";
import { LineRouteDrawer } from "@/components/dye-lots/routes-drawer";
import { STEP_LABELS } from "@/lib/dyeing/routes";
import { ProcessPicker } from "@/components/dye-lots/process-picker";
import { processName } from "@/components/dye-lots/list";
import { useJob } from "@/components/use-job";
import { useJobActions } from "@/components/jobs/actions";
import { JobProgress } from "@/components/jobs/progress";
import { ChooseFormulaDrawer } from "@/components/loads/formula-drawer";
import type { JobFlow, JobNext } from "@/lib/dyeing/job-flow";
import type { dyeLotDetail, ReceivedLine } from "@/lib/dyeing/dye-lot-server";

export type DyeLotData = Awaited<ReturnType<typeof dyeLotDetail>> & { flow: JobFlow; toInvoice: { id: string; no: string | null }[]; orders: { id: string; no: string; customerRef: string | null }[] };

const th = "px-2 py-2 text-left text-[12px] font-semibold text-stone-300";
const gsmWidth = (gsm: number | null, width: number | null, form: string | null) =>
  [gsm ? `${fmt.qty(gsm)} gsm` : null, width ? `${fmt.qty(width)}" ${form ?? ""}`.trim() : null].filter(Boolean).join(" · ") || "—";

export function DyeLotDetail({ id }: { id: string }) {
  const router = useRouter();
  const [lot, setLot] = useState<DyeLotData | null>(null);
  const [err, setErr] = useState("");
  const [planning, setPlanning] = useState(false);
  const [starting, setStarting] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [routing, setRouting] = useState<string | null>(null);   // the line whose route is being edited
  const [adding, setAdding] = useState<ReceivedLine[] | null>(null);
  const [limits, setLimits] = useState<Record<string, ProcessLimit>>({});
  const [no, setNo] = useState("");
  const [savingProcess, setSavingProcess] = useState(false);
  const [formulaFor, setFormulaFor] = useState<string | null>(null);
  const [reportKey, setReportKey] = useState(0);
  const { ask, dipDrawer } = useDipYes((m, type) => { say(m, type); load(); });
  const labDipRef = useRef<HTMLDivElement>(null);
  const { may, mayOpen } = useJob();
  const plans = may("plan");
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);
  const say = (message: string, type = "success") => setToast({ message, type });

  async function load() {
    const res = await fetch(`/api/customer-stock/dye-lots/${id}`);
    const d = await res.json().catch(() => null);
    if (!res.ok) { setErr(d?.error || "Could not load this dye lot"); return; }
    setLot(d); setNo(d.dyeLotNo);
    return d as DyeLotData;
  }
  /** The steps that are done on this page. */
  function onPage(next: Pick<JobNext, "action" | "batchId">) {
    if (next.action === "plan") setPlanning(true);
    if (next.action === "formula" && next.batchId) setFormulaFor(next.batchId);
    if (next.action === "report") setReportKey(k => k + 1);
    if (next.action === "labdip") { labDipRef.current?.scrollIntoView({ block: "center" }); labDipRef.current?.querySelector("select")?.focus(); }
  }
  const { act, drawer } = useJobActions({ onChanged: m => { if (m) say(m); load(); }, onPage });
  useEffect(() => {
    load().then(d => {
      // Opened from the Job Board on a step: do it, but only while it is still the next one.
      const want = new URLSearchParams(window.location.search).get("do");
      if (!want) return;
      window.history.replaceState(null, "", window.location.pathname);
      if (d?.flow.next?.action === want) setTimeout(() => onPage(d.flow.next!), 0);
      // The lab dip can be settled at any time, not only when it is the next step.
      else if (want === "labdip" && d) setTimeout(() => onPage({ action: "labdip" }), 0);
    });
    fetch("/api/customer-stock/receiving-options").then(r => r.json()).then(d => setLimits(d?.processes ?? {})).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function call(url: string, method: string, body: unknown, done: string) {
    const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { say(d?.error || "That did not work", "error"); await load(); return null; }
    if (done) say(done);
    await load();
    return d;
  }
  const patch = (body: unknown, done: string) => call(`/api/customer-stock/dye-lots/${id}`, "PATCH", body, done);

  const start = (batchId: string) => setStarting(batchId);
  async function cancel(batchId: string, label: string) {
    if (!await askConfirm(`Cancel ${label}? Its quantity goes back to unbatched.`)) return;
    await call(`/api/production/batches/${batchId}`, "PATCH", { status: "Cancelled" }, "Batch cancelled");
  }
  async function removeLine(lotId: string, name: string) {
    if (!await askConfirm(`Take ${name} out of this dye lot? Its planned batches are cancelled.`)) return;
    const res = await fetch(`/api/customer-stock/dye-lots/${id}/lines/${lotId}`, { method: "DELETE" });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { say(d?.error || "Could not remove the line", "error"); return; }
    if (d.deleted) router.push("/supply-chain/dye-lots"); else load();
  }
  async function remove() {
    if (!await askConfirm(`Delete dye lot ${lot?.dyeLotNo}? Its goods go back to Waiting for lot and planned batches are cancelled.`)) return;
    const res = await fetch(`/api/customer-stock/dye-lots/${id}`, { method: "DELETE" });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { say(d?.error || "Could not delete the dye lot", "error"); return; }
    router.push("/supply-chain/dye-lots");
  }
  async function openAdd() {
    const res = await fetch("/api/customer-stock/dye-lots");
    const d = await res.json().catch(() => null);
    if (!res.ok || !lot) { say(d?.error || "Could not load received lines", "error"); return; }
    const fit = (d.waiting as ReceivedLine[]).filter(l => l.partyId === lot.partyId && (!l.shadeId || l.shadeId === lot.shadeId)
      && !lot.lines.some(x => x.lotId === l.lotId));
    if (!fit.length) { say("Nothing else of this customer and colour is waiting for a lot.", "error"); return; }
    setAdding(fit);
  }

  if (err) return <div className="p-6 text-[13px] text-rose-400">{err}</div>;
  if (!lot) return <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>;

  const unbatched = lot.lines.filter(l => l.unbatchedKg > 0.009);
  const nameOf = new Map(lot.lines.map(l => [l.lotId, l.label]));

  return (
    <ListPage>
      <ListPageHeader title={`Dye lot ${lot.dyeLotNo}`} subtitle={`${lot.partyName} · ${lot.shade}${lot.colourRef ? ` (${lot.colourRef})` : ""} · ${processName(lot.processes)}`}>
        {mayOpen("/supply-chain/jobs") ? <Link href="/supply-chain/jobs" className="inline-flex items-center gap-1.5 px-2 text-[13px] text-stone-400 hover:text-stone-100"><ArrowLeft size={14} /> Job board</Link>
          : <Link href="/supply-chain/dye-lots" className="inline-flex items-center gap-1.5 px-2 text-[13px] text-stone-400 hover:text-stone-100"><ArrowLeft size={14} /> Dye lots</Link>}
        <Button variant="secondary" icon={Printer} onClick={() => window.open(`/print/dye-lot/${id}`, "_blank", "noopener")}>Print job card</Button>
        {plans && !lot.started && <button type="button" onClick={remove} title="Delete this dye lot" className="p-2 rounded-md text-stone-500 hover:text-rose-400 hover:bg-stone-800"><Trash2 size={15} /></button>}
      </ListPageHeader>
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-6">
        <JobProgress flow={lot.flow} onAct={next => act({ id, dyeLotNo: lot.dyeLotNo, partyId: lot.partyId, toInvoice: lot.toInvoice }, next)} />
        {lot.orders.length > 0 && <p className="text-[13px] text-stone-400">Customer order: {lot.orders.map((o, i) => <span key={o.id}>{i ? ", " : ""}<Link href={`/supply-chain/customer-orders/${o.id}`} className="text-sky-400 hover:underline">{o.customerRef ?? o.no}</Link></span>)}</p>}
        <div className="flex flex-wrap items-end gap-4 text-[13px]">
          <label className="text-stone-400">Lot number
            <input className={`${controlCompact} block mt-1 w-36`} value={no} disabled={lot.started || !plans}
              onChange={e => setNo(e.target.value)} onBlur={() => { if (no.trim() && no.trim() !== lot.dyeLotNo) patch({ dyeLotNo: no }, "Number changed"); }} />
          </label>
          <label className="text-stone-400">Expected Completion Date
            <input type="date" className={`${controlCompact} block mt-1`} value={lot.expectedDate ?? ""} disabled={!plans} onChange={e => patch({ expectedDate: e.target.value || null }, "Date saved")} />
          </label>
          <label className="text-stone-400">Lab dip
            <div className="mt-1 w-40" ref={labDipRef}>
              <SelectField inset disabled={!may("lab")} value={lot.labDip ?? ""} onChange={e => { const v = e.target.value || null, state = () => { patch({ labDip: v, today: localToday() }, "Lab dip saved"); }; if (v === "approved") ask({ partyId: lot.partyId, shadeId: lot.shadeId, shade: lot.shade }, state); else state(); }}>
                <option value="">Not stated</option>
                {LAB_DIPS.map(d => <option key={d} value={d}>{LAB_DIP_LABELS[d as LabDip]}</option>)}
              </SelectField>
            </div>
          </label>
          <label className="flex items-center gap-2 pb-2 text-stone-300"><input type="checkbox" checked={lot.isSample} disabled={!plans} onChange={e => patch({ isSample: e.target.checked }, "Saved")} /> Sample run</label>
          <div className="text-stone-400">Process{lot.dyed ? " (dyed, fixed)" : ""}
            <div className="mt-1 pb-2"><ProcessPicker value={lot.processes ?? []} disabled={lot.dyed || savingProcess || !plans}
              onChange={async v => { setSavingProcess(true); await patch({ processes: v }, "Process saved"); setSavingProcess(false); }} /></div>
          </div>
        </div>

        <section>
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-[15px] font-semibold text-stone-100">Fabric <span className="text-[13px] font-normal text-stone-500">· {lot.rolls ? `${lot.rolls} rolls, ` : ""}{fmt.qty(lot.kg)} kg</span></h2>
            {plans && !lot.started && <button type="button" onClick={openAdd} className="flex items-center gap-1.5 text-[13px] text-stone-400 hover:text-stone-100"><Plus size={14} /> Add line</button>}
          </div>
          <table className={listTable}>
            <thead><tr>
              <th className={th}>Material</th><th className={th}>Gate pass</th><th className={`${th} text-right`}>Rolls</th><th className={`${th} text-right`}>Kg</th>
              <th className={`${th} text-right`}>Gate pass kg</th><th className={th}>Grey</th><th className={th}>Required</th><th className={th} />
            </tr></thead>
            <tbody>
              {lot.lines.map(l => {
                const reach = reachCheck({
                  greyGsm: l.greyGsm, greyWidth: l.greyWidth, greyForm: l.greyWidthForm as any, requiredGsm: l.reqGsm, requiredWidth: l.reqWidth, requiredForm: l.reqWidthForm as any,
                }, limits[lot.processes?.find(p => limits[p]) ?? ""] ?? null);
                return (
                  <tr key={l.lotId} className={listRow(false)}>
                    <td className="px-2 py-2 text-stone-200">{l.itemName}<div className="text-[11px] font-mono text-stone-500">{l.lotNo}{l.styleNo ? ` · style ${l.styleNo}` : ""}{l.pdoNo ? ` · ${l.pdoNo}` : ""}</div></td>
                    <td className="px-2 py-2 text-stone-300">{l.gatePassNo ?? "—"}</td>
                    <td className={`${listNumCell} text-stone-300`}>{l.takenRolls ?? "—"}</td>
                    <td className={`${listNumCell} text-stone-200`}>{fmt.qty(l.takenKg)}</td>
                    <td className={`${listNumCell} text-stone-500`}>{l.gateShareKg == null ? "—" : fmt.qty(l.gateShareKg)}</td>
                    <td className="px-2 py-2 text-stone-400">{gsmWidth(l.greyGsm, l.greyWidth, l.greyWidthForm)}</td>
                    <td className="px-2 py-2 text-stone-300">
                      {gsmWidth(l.reqGsm, l.reqWidth, l.reqWidthForm)}
                      {reach?.verdict && reach.verdict !== "Reachable" && <div className={`text-[11px] ${reach.verdict === "Unlikely" ? "text-rose-400" : "text-amber-400"}`}>Required GSM {reach.verdict.toLowerCase()}</div>}
                    </td>
                    <td className="px-2 py-2 text-right">{plans && !lot.started && <button type="button" title="Take out of this lot" onClick={() => removeLine(l.lotId, l.itemName)} className="p-1 rounded text-stone-500 hover:text-rose-400"><Trash2 size={13} /></button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>

        <section>
          <h2 className="text-[15px] font-semibold text-stone-100 mb-2">Route</h2>
          <ul className="space-y-1.5">
            {lot.lines.map(l => (
              <li key={l.lotId} className="flex flex-wrap items-baseline gap-x-3 text-[13px]">
                <span className="text-stone-200">{l.label}</span>
                <span className="text-stone-300">{l.route.map(s => STEP_LABELS[s]).join(" → ")}</span>
                {plans && <button type="button" onClick={() => setRouting(l.lotId)} className="text-[12px] text-sky-400 hover:underline">Change</button>}
                <span className="text-[11px] text-stone-500">{l.routeName}</span>
                {l.processes && (
                  <span className={`text-[12px] ${l.processes.every(p => lot.processes?.includes(p)) ? "text-stone-500" : "text-amber-400"}`}>
                    Customer asked: {l.processes.join(" + ")}{l.processes.every(p => lot.processes?.includes(p)) ? "" : " (not all on this lot)"}
                  </span>
                )}
                {l.finishes.length > 0 && <span className="text-[12px] text-stone-400">Treatments: {l.finishes.join(", ")}</span>}
                {l.routeWarnings.map(w => <span key={w} className="text-[12px] text-amber-400">{w}</span>)}
              </li>
            ))}
          </ul>
        </section>

        <section>
          <div className="flex items-center justify-between mb-2 gap-3">
            <h2 className="text-[15px] font-semibold text-stone-100">Batches</h2>
            <div className="flex items-center gap-3">
              {unbatched.length > 0 && <span className="text-[12px] text-amber-400">Unbatched: {unbatched.map(l => `${l.label} ${l.unbatchedRolls != null ? `${l.unbatchedRolls} rolls / ` : ""}${fmt.qty(l.unbatchedKg)} kg`).join("; ")}</span>}
              {plans && <Button variant="secondary" icon={Cog} disabled={!unbatched.length} onClick={() => setPlanning(true)}>Plan batches</Button>}
            </div>
          </div>
          {lot.batches.length === 0 ? <p className="text-[13px] text-stone-500">No batches yet.</p> : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {lot.batches.map(b => (
                <div key={b.id} className={`rounded-lg border border-stone-800 p-3 text-[13px] ${b.status === "Cancelled" ? "opacity-50" : ""}`}>
                  <div className="flex items-start justify-between gap-2">
                    <p className="font-medium text-stone-100">{b.label} <span className="font-mono text-[11px] text-stone-500">{b.batchNo}</span></p>
                    <span className={b.quality === "Hold" || b.quality === "Failed" ? "text-rose-400" : "text-stone-400"}>{b.quality === "Hold" || b.quality === "Failed" ? b.quality : b.status}</span>
                  </div>
                  <p className="text-stone-400">{b.machine}{b.maxLoad ? ` · ${Math.round((b.qty / b.maxLoad) * 100)}% full` : ""}{b.plannedStart ? ` · ${formatDateShort(b.plannedStart)}` : ""}</p>
                  <ul className="my-2 text-stone-300">
                    {b.shares.map(s => <li key={s.lotId} className="flex justify-between gap-2"><span>{nameOf.get(s.lotId) ?? "Line"}</span><span className="tabular-nums">{s.rolls != null ? `${s.rolls} rolls · ` : ""}{fmt.qty(s.kg)} kg</span></li>)}
                  </ul>
                  <p className="text-stone-400">
                    {fmt.qty(b.qty)} kg{b.outKg != null ? <> in, <span className={b.outKg > b.qty + 0.01 ? "text-amber-400 font-semibold" : "text-stone-200"}>{fmt.weight(b.outKg)} kg finished</span></> : ""}
                    {b.liquorRatio ? ` · 1:${fmt.qty(b.liquorRatio)} · ${fmt.qty(Math.round(b.qty * b.liquorRatio))} L` : ""}
                    {b.formula ? ` · ${b.formula.code} v${b.formula.version}` : " · no formula"}
                  </p>
                  {b.status !== "Cancelled" && (
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-[12px]">
                      {b.status === "Planned" && <>
                        {may("start") && <button type="button" onClick={() => start(b.id)} className="text-emerald-400 hover:underline">Start</button>}
                        {plans && <>
                        <button type="button" onClick={() => setFormulaFor(b.id)} className="text-sky-400 hover:underline">{b.formula ? "Change formula" : "Choose formula"}</button>
                        <button type="button" onClick={() => cancel(b.id, b.label)} className="text-stone-500 hover:text-rose-400">Cancel</button>
                        <label className="text-stone-500">Ratio 1:
                          <input key={b.liquorRatio ?? "none"} inputMode="decimal" className="ml-1 w-14 rounded bg-stone-950 border border-stone-700/70 px-1.5 text-stone-100" defaultValue={b.liquorRatio ?? ""}
                            onBlur={e => { if (e.target.value !== String(b.liquorRatio ?? "")) call(`/api/customer-stock/dye-lots/${id}/batches`, "PATCH", { batchId: b.id, liquorRatio: e.target.value }, "Ratio saved"); }} />
                        </label>
                        </>}
                      </>}
                      {b.formula && <a href={`/print/weigh-out/${b.id}`} target="_blank" rel="noopener noreferrer" className="text-sky-400 hover:underline">Weigh-out sheet</a>}
                      {b.status !== "Planned" && <button type="button" onClick={() => setWorking(b.id)} className="text-sky-400 hover:underline">{b.status === "Done" ? "Steps" : b.drainedAt ? "Finishing" : "Colour and steps"}</button>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
        <TestingSection dyeLotId={id} stamp={lot.batches.map(b => b.status).join()} openKey={reportKey} onSaved={m => { say(m); load(); }} />
      </div>
      {routing && (() => {
        const l = lot.lines.find(x => x.lotId === routing)!;
        return <LineRouteDrawer dyeLotId={id} lotId={l.lotId} name={l.label} current={l.route} finishes={l.finishes} ruleSteps={l.ruleSteps} edited={l.routeEdited} onClose={() => setRouting(null)} onDone={m => { setRouting(null); say(m); load(); }} />;
      })()}
      {drawer}
      {dipDrawer}
      {formulaFor && (() => {
        const b = lot.batches.find(x => x.id === formulaFor);
        return b ? <ChooseFormulaDrawer load={{ id: b.id, batchNo: b.batchNo, plannedQty: b.qty, loadUom: "kg", machine: b.machine, ownerPartyId: lot.partyId, ownerName: lot.partyName, formula: b.formula }}
          onClose={() => setFormulaFor(null)} onDone={m => { setFormulaFor(null); say(m); load(); }} /> : null;
      })()}
      {working && <FinishingDrawer batchId={working} onClose={() => { setWorking(null); load(); }} />}
      {starting && <PreflightDrawer batchId={starting} onClose={() => setStarting(null)} onStarted={m => { setStarting(null); say(m); load(); }} />}
      {planning && (
        <BatchDrawer lotId={id} lotNo={lot.dyeLotNo} partyId={lot.partyId}
          lines={lot.lines.map(l => ({ key: l.lotId, label: l.label, kg: l.unbatchedKg, rolls: l.unbatchedRolls, weights: l.unbatchedWeights }))}
          onClose={() => setPlanning(false)} onDone={m => { setPlanning(false); say(m); load(); }} />
      )}
      {adding && (
        <LotDrawer lines={adding.slice(0, 1)} free={adding} shades={[]} lot={{ id, dyeLotNo: lot.dyeLotNo, partyId: lot.partyId, shadeId: lot.shadeId }}
          onClose={() => setAdding(null)} onDone={() => { setAdding(null); say("Lines added"); load(); }} />
      )}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
