"use client";

/**
 * Machine loads — what is planned on each machine. A load is a quantity from one or more lots run on one work
 * centre; it moves no stock and posts nothing. Loads are planned from a lot (Customer-owned stock, or Stock
 * Valuation by lot); this screen follows them: Planned -> Running -> Done, or cancelled to free the quantity.
 */

import { useEffect, useMemo, useState } from "react";
import { Loader2, Play, Check, X, Layers, FlaskConical, ClipboardList, ClipboardCheck, Percent, Zap } from "lucide-react";
import { Button, EmptyState, Toast } from "@/components/ui";
import { Drawer, DrawerFooter, Field, SelectField } from "@/components/form-kit";
import { FinishLoadDrawer } from "@/components/loads/finish-drawer";
import { FinishingDrawer } from "@/components/dye-lots/finishing-drawer";
import { PreflightDrawer } from "@/components/dye-lots/preflight-drawer";
import { LoadDetailDrawer } from "@/components/loads/load-detail-drawer";
import { LossView, ToleranceDrawer } from "@/components/loads/loss-view";
import { UtilityRatesDrawer } from "@/components/loads/utility-rates-drawer";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, listNumCell, type ListColumn,
} from "@/components/list-view";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDateShort } from "@/lib/format";

type Load = {
  id: string; batchNo: string | null; status: string; plannedQty: number; plannedStart: string | null; workCentreId: string; machine: string;
  maxLoad: number | null; loadUom: string | null; loadFactor: number | null; ownerName: string | null; ownerPartyId: string | null;
  formula: { code: string; version: number; name: string } | null;
  // Process tracking (0162)
  quality?: "None" | "Hold" | "Failed" | "Passed"; checkCount?: number; inQty?: number | null; outQty?: number | null; lossPct?: number | null;
  downtimeMinutes?: number; rerunOfNo?: string | null; operator?: string | null; rework?: boolean;
  shade?: string | null; promisedDate?: string | null;   // from the job cards of its lots
  rollCount?: number;
  sources: { lotId: string; lotNo: string | null; sourceLotNo: string | null; itemName: string; qty: number }[];
};

const STATUS_STYLE: Record<string, string> = {
  Planned: "text-stone-300", Running: "text-sky-400", Done: "text-stone-500", Cancelled: "text-stone-600 line-through",
};

export function MachineLoads() {
  const [rows, setRows] = useState<Load[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<any>(null);
  const [formulaFor, setFormulaFor] = useState<Load | null>(null);
  const [finishFor, setFinishFor] = useState<Load | null>(null);
  const [startFor, setStartFor] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);   // a dye lot batch being worked
  const [detailFor, setDetailFor] = useState<string | null>(null);
  const [view, setView] = useState<"loads" | "loss">("loads");
  const [toleranceOpen, setToleranceOpen] = useState(false);
  const [ratesOpen, setRatesOpen] = useState(false);
  const [lossKey, setLossKey] = useState(0);
  const say = (message: string, type = "success") => setToast({ message, type });

  async function load() {
    setLoading(true);
    try {
      const res = await fetch("/api/production/batches");
      const d = await res.json();
      if (!res.ok) throw new Error(d?.error || "Could not load the batches");
      setRows(Array.isArray(d) ? d : []);
    } catch (e: any) { say(e.message, "error"); } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  async function move(l: Load, status: "Running" | "Cancelled") {
    if (status === "Cancelled" && !await askConfirm(`Cancel ${l.batchNo ?? "this batch"}? Its quantity becomes free to plan again.`)) return;
    const res = await fetch(`/api/production/batches/${l.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
    const d = await res.json();
    if (!res.ok) { say(d?.error || "Could not update the batch", "error"); return; }
    load();
  }

  const COLS = useMemo<ListColumn<Load>[]>(() => [
    { key: "no", label: "Run lot", sort: r => r.batchNo, filter: { kind: "text", value: r => r.batchNo ?? "" } },
    { key: "machine", label: "Machine", sort: r => r.machine, filter: { kind: "multi", value: r => r.machine } },
    { key: "day", label: "Planned day", sort: r => r.plannedStart ?? "9999" },
    { key: "qty", label: "Batch", align: "right", sort: r => r.plannedQty, descFirst: true, sum: r => r.plannedQty },
    { key: "factor", label: "Full", align: "right", sort: r => r.loadFactor ?? 0 },
    { key: "owner", label: "Customer", sort: r => r.ownerName ?? "", filter: { kind: "multi", value: r => r.ownerName ?? "Our own stock" } },
    { key: "lots", label: "From lots" },
    { key: "formula", label: "Formula", sort: r => r.formula?.code ?? "", filter: { kind: "multi", value: r => r.formula ? `${r.formula.code} v${r.formula.version}` : "None" } },
    { key: "result", label: "Came out", align: "right", sort: r => r.outQty ?? -1 },
    { key: "quality", label: "Quality", sort: r => r.quality ?? "None", filter: { kind: "multi", value: r => (r.quality && r.quality !== "None" ? r.quality : "No checks") } },
    { key: "status", label: "Status", sort: r => r.status, filter: { kind: "multi", value: r => r.status } },
  ], []);
  const lv = useListView(rows, COLS, { storageKey: "machine-loads", defaultSort: "day" });

  return (
    <ListPage>
      <ListPageHeader title="Machine batches" subtitle="What is planned on each machine. Plan batches from a lot; a lot bigger than a machine's largest batch is split, and several lots can share a batch. Finish a batch with what actually went in and came out to track process loss. Planning moves nothing. Finishing a batch uses up and costs your own dyes and chemicals from its formula; customer goods never post to your books.">
        <div className="flex rounded-lg border border-stone-800 overflow-hidden text-[12px]">
          <button onClick={() => setView("loads")} className={`px-3 py-1.5 ${view === "loads" ? "bg-stone-800 text-stone-100" : "text-stone-400 hover:text-stone-200"}`}>Batches</button>
          <button onClick={() => setView("loss")} className={`px-3 py-1.5 ${view === "loss" ? "bg-stone-800 text-stone-100" : "text-stone-400 hover:text-stone-200"}`}>Loss by lot</button>
        </div>
        <Button variant="ghost" icon={Zap} onClick={() => setRatesOpen(true)}>Utility rates</Button>
        <Button variant="ghost" icon={Percent} onClick={() => setToleranceOpen(true)}>Loss tolerance</Button>
      </ListPageHeader>
      {view === "loss" ? <LossView refreshKey={lossKey} /> : loading ? (
        <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>
      ) : rows.length === 0 ? (
        <div className="p-6">
          <EmptyState icon={Layers} title="No batches planned yet"
            description="Set a machine's largest and smallest batch on Work Centres, then plan batches from a lot: tick lots on Customer-owned stock and choose Plan machine batches." />
        </div>
      ) : (
        <>
          <ListToolbar lv={lv} noun="batch" plural="batches" />
          <ListChips lv={lv} />
          <ListScroll lv={lv} empty="No batches match the current filters.">
            <table className={listTable}>
              <ListHead lv={lv} trailing={1} />
              <tbody>
                {lv.rows.map(r => (
                  <tr key={r.id} className={listRow()}>
                    <td className="px-2 py-2 font-mono text-[12px] text-stone-200">{r.batchNo}{r.rework ? <div className="font-sans text-[11px] text-sky-400">rework of returned goods</div> : null}{r.rerunOfNo ? <div className="font-sans text-[11px] text-amber-400">re-run of {r.rerunOfNo}</div> : null}</td>
                    <td className="px-2 py-2 text-stone-300">{r.machine}</td>
                    <td className="px-2 py-2 text-stone-400">{r.plannedStart ?? "—"}</td>
                    <td className={`${listNumCell} text-stone-200`}>{fmt.qty(r.plannedQty)} {r.loadUom ?? ""}</td>
                    <td className={`${listNumCell} ${r.loadFactor != null && r.loadFactor < 0.5 ? "text-amber-400" : "text-stone-400"}`}>
                      {r.loadFactor == null ? "—" : `${Math.round(r.loadFactor * 100)}%`}
                    </td>
                    <td className="px-2 py-2 text-stone-400">
                      {r.ownerName ?? "Our own stock"}
                      {(r.shade || r.promisedDate) && <div className="text-[11px] text-stone-300">{[r.shade, r.promisedDate ? `due ${formatDateShort(r.promisedDate)}` : null].filter(Boolean).join(" · ")}</div>}
                    </td>
                    <td className="px-2 py-2 text-[12px] text-stone-400">
                      {r.sources.map(s => `${s.lotNo ?? ""}${s.sourceLotNo ? ` (${s.sourceLotNo})` : ""} ${fmt.qty(s.qty)}`).join(" · ")}
                      {r.rollCount ? <div className="text-[11px] text-stone-500">{r.rollCount} roll{r.rollCount === 1 ? "" : "s"}</div> : null}
                    </td>
                    <td className="px-2 py-2 text-[12px]">
                      {r.formula
                        ? <span className="text-stone-200"><span className="font-mono">{r.formula.code}</span> v{r.formula.version}</span>
                        : r.status === "Planned" ? <button onClick={() => setFormulaFor(r)} className="text-sky-400 hover:underline">Choose formula</button> : <span className="text-stone-600">—</span>}
                    </td>
                    <td className={`${listNumCell} text-stone-300`}>
                      {r.outQty == null ? <span className="text-stone-600">—</span> : <>{fmt.qty(r.outQty)} {r.loadUom ?? ""}{r.lossPct != null ? <div className="text-[11px] text-stone-500">{r.lossPct < 0 ? `gain ${fmt.qty(-r.lossPct)} %` : `loss ${fmt.qty(r.lossPct)} %`}</div> : null}</>}
                    </td>
                    <td className={`px-2 py-2 text-[12px] ${r.quality === "Failed" ? "text-rose-400" : r.quality === "Hold" ? "text-amber-400" : r.quality === "Passed" ? "text-emerald-400" : "text-stone-600"}`}>
                      {r.quality && r.quality !== "None" ? r.quality : "—"}
                    </td>
                    <td className={`px-2 py-2 ${STATUS_STYLE[r.status] ?? "text-stone-300"}`}>{r.status}{r.downtimeMinutes ? <div className="text-[11px] text-amber-400">stopped {fmt.qty(r.downtimeMinutes)} min</div> : null}</td>
                    <td className="px-2 py-2">
                      <div className="flex justify-end gap-1">
                        <button title="Details, checks and re-run" aria-label="Batch details" onClick={() => setDetailFor(r.id)} className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><ClipboardCheck size={14} /></button>
                        {r.formula && <a href={`/print/weigh-out/${r.id}`} target="_blank" rel="noopener noreferrer" title="Weigh-out sheet" aria-label="Weigh-out sheet" className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><ClipboardList size={14} /></a>}
                        {r.formula && r.status === "Planned" && <button title="Change formula" onClick={() => setFormulaFor(r)} className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><FlaskConical size={14} /></button>}
                        {r.status === "Planned" && <button title="Start" onClick={() => setStartFor(r.id)} className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><Play size={14} /></button>}
                        {r.status === "Running" && <button title="Finish" onClick={() => ((r as { dyeLotId?: string | null }).dyeLotId ? setWorking(r.id) : setFinishFor(r))} className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><Check size={14} /></button>}
                        {(r.status === "Planned" || (r.status === "Running" && !(r as { drainedAt?: string | null }).drainedAt)) && <button title="Cancel" onClick={() => move(r, "Cancelled")} className="p-1.5 rounded-lg text-stone-500 hover:text-rose-400 hover:bg-stone-800"><X size={14} /></button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun="batch" plural="batches" trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}
      {working && <FinishingDrawer batchId={working} onClose={() => { setWorking(null); load(); }} />}
      {startFor && <PreflightDrawer batchId={startFor} onClose={() => setStartFor(null)} onStarted={m => { setStartFor(null); say(m); load(); }} />}
      {finishFor && <FinishLoadDrawer load={finishFor} onClose={() => setFinishFor(null)} onDone={(msg, warn) => { setFinishFor(null); say(msg, warn ? "error" : "success"); setLossKey(k => k + 1); load(); }} />}
      {detailFor && <LoadDetailDrawer id={detailFor} onClose={() => { setDetailFor(null); load(); }} onChanged={msg => { setDetailFor(null); say(msg); setLossKey(k => k + 1); load(); }} />}
      {toleranceOpen && <ToleranceDrawer onClose={() => setToleranceOpen(false)} onChanged={() => setLossKey(k => k + 1)} />}
      {ratesOpen && <UtilityRatesDrawer onClose={() => setRatesOpen(false)} onChanged={() => {}} />}
      {formulaFor && <ChooseFormulaDrawer load={formulaFor} onClose={() => setFormulaFor(null)} onDone={msg => { setFormulaFor(null); say(msg); load(); }} />}
      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
    </ListPage>
  );
}

type ApprovedFormula = { id: string; code: string; version: number; name: string; partyId: string | null; partyName: string | null; reference: string | null };

/** Pick an approved formula for a planned load. Its quantities are scaled to the load and frozen at that moment. */
function ChooseFormulaDrawer({ load, onClose, onDone }: { load: Load; onClose: () => void; onDone: (msg: string) => void }) {
  const [list, setList] = useState<ApprovedFormula[] | null>(null);
  const [pick, setPick] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/production/formulas?status=Approved").then(r => r.json()).then(d => {
      // A formula for one customer is offered only on that customer's loads; one for "any customer" on every load.
      const all: ApprovedFormula[] = Array.isArray(d) ? d : [];
      setList(all.filter(f => !f.partyId || f.partyId === load.ownerPartyId));
    }).catch(() => setList([]));
  }, [load.ownerPartyId]);

  async function save() {
    setSaving(true); setErr(null);
    const r = await fetch(`/api/production/batches/${load.id}/formula`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ formulaId: pick }) });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) { setErr(d?.error || "Could not set the formula."); return; }
    onDone(`Formula set on ${load.batchNo ?? "the batch"}; quantities worked out for ${fmt.qty(load.plannedQty)} ${load.loadUom ?? ""}`.trim());
  }
  async function clear() {
    const r = await fetch(`/api/production/batches/${load.id}/formula`, { method: "DELETE" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(d?.error || "Could not remove the formula."); return; }
    onDone("Formula removed");
  }
  return (
    <Drawer title={`Formula for ${load.batchNo ?? "this batch"}`} subtitle={`${fmt.qty(load.plannedQty)} ${load.loadUom ?? ""} on ${load.machine}${load.ownerName ? ` · ${load.ownerName}` : ""}`} onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Use this formula" err={err} saveDisabled={!pick}
        extra={load.formula ? <button onClick={clear} className="text-[12px] text-stone-500 hover:text-rose-400">Remove formula</button> : undefined} />}>
      <div className="space-y-4">
        <Field label="Approved formula" hint="Only approved formulas are offered. The ingredient quantities are worked out for this batch now and kept: a later change to the formula never alters them.">
          <SelectField inset value={pick} onChange={e => setPick(e.target.value)}>
            <option value="">{list === null ? "Loading…" : list.length ? "Choose a formula…" : "No approved formula for this batch"}</option>
            {(list ?? []).map(f => <option key={f.id} value={f.id}>{f.code} v{f.version} · {f.name}{f.reference ? ` · ${f.reference}` : ""}</option>)}
          </SelectField>
        </Field>
        {load.formula && <p className="text-[12px] text-stone-400">Now: {load.formula.code} v{load.formula.version} · {load.formula.name}. Choosing another replaces it.</p>}
      </div>
    </Drawer>
  );
}
