"use client";

/**
 * Machine loads — what is planned on each machine. A load is a quantity from one or more lots run on one work
 * centre; it moves no stock and posts nothing. Loads are planned from a lot (Customer-owned stock, or Stock
 * Valuation by lot); this screen follows them: Planned -> Running -> Done, or cancelled to free the quantity.
 */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Loader2, Play, Check, X, Layers, FlaskConical, ClipboardList, ClipboardCheck, Percent, Zap } from "lucide-react";
import { Button, EmptyState, Toast } from "@/components/ui";
import { ChooseFormulaDrawer } from "@/components/loads/formula-drawer";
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
  rollCount?: number; dyeLotId?: string | null; dyeLotNo?: string | null; drainedAt?: string | null;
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
    { key: "no", label: "Batch no.", sort: r => r.batchNo, filter: { kind: "text", value: r => r.batchNo ?? "" } },
    { key: "machine", label: "Machine", sort: r => r.machine, filter: { kind: "multi", value: r => r.machine } },
    { key: "day", label: "Planned day", sort: r => r.plannedStart ?? "9999" },
    { key: "lot", label: "Dye lot", sort: r => r.dyeLotNo ?? "", filter: { kind: "text", value: r => r.dyeLotNo ?? "" } },
    { key: "qty", label: "Weight", align: "right", sort: r => r.plannedQty, descFirst: true, sum: r => r.plannedQty },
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
      <ListPageHeader title="Machine batches" subtitle="Every batch on every machine: what is planned, running and done, and what came out.">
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
            description="Set a machine's largest and smallest batch on Machines, then plan batches from a lot: tick lots on Receive Goods and choose Plan machine batches." />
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
                    <td className="px-2 py-2 text-stone-400 whitespace-nowrap">{r.plannedStart ? formatDateShort(r.plannedStart) : "—"}</td>
                    <td className="px-2 py-2 font-mono text-[12px]">{r.dyeLotId ? <Link href={`/supply-chain/dye-lots/${r.dyeLotId}`} className="text-sky-400 hover:underline">{r.dyeLotNo}</Link> : <span className="text-stone-600">—</span>}</td>
                    <td className={`${listNumCell} text-stone-200`}>{fmt.weight(r.plannedQty)} {r.loadUom ?? ""}</td>
                    <td className={`${listNumCell} ${r.loadFactor != null && r.loadFactor < 0.5 ? "text-amber-400" : "text-stone-400"}`}>
                      {r.loadFactor == null ? "—" : `${Math.round(r.loadFactor * 100)}%`}
                    </td>
                    <td className="px-2 py-2 text-stone-400">
                      {r.ownerName ?? "Our own stock"}
                      {(r.shade || r.promisedDate) && <div className="text-[11px] text-stone-300">{[r.shade, r.promisedDate ? `due ${formatDateShort(r.promisedDate)}` : null].filter(Boolean).join(" · ")}</div>}
                    </td>
                    <td className="px-2 py-2 text-[12px] text-stone-400">
                      {r.sources.map(s => `${s.lotNo ?? ""}${s.sourceLotNo ? ` (${s.sourceLotNo})` : ""} ${fmt.weight(s.qty)}`).join(" · ")}
                      {r.rollCount ? <div className="text-[11px] text-stone-500">{r.rollCount} roll{r.rollCount === 1 ? "" : "s"}</div> : null}
                    </td>
                    <td className="px-2 py-2 text-[12px]">
                      {r.formula
                        ? <span className="text-stone-200"><span className="font-mono">{r.formula.code}</span> v{r.formula.version}</span>
                        : r.status === "Planned" ? <button onClick={() => setFormulaFor(r)} className="text-sky-400 hover:underline">Choose formula</button> : <span className="text-stone-600">—</span>}
                    </td>
                    <td className={`${listNumCell} text-stone-300`}>
                      {r.outQty == null ? <span className="text-stone-600">—</span> : <>{fmt.weight(r.outQty)} {r.loadUom ?? ""}{r.lossPct != null ? <div className="text-[11px] text-stone-500">{r.lossPct < 0 ? `gain ${fmt.weight(-r.lossPct)} %` : `loss ${fmt.weight(r.lossPct)} %`}</div> : null}</>}
                    </td>
                    <td className={`px-2 py-2 text-[12px] ${r.quality === "Failed" ? "text-rose-400" : r.quality === "Hold" ? "text-amber-400" : r.quality === "Passed" ? "text-emerald-400" : "text-stone-600"}`}>
                      {r.quality && r.quality !== "None" ? r.quality : "—"}
                    </td>
                    <td className={`px-2 py-2 ${STATUS_STYLE[r.status] ?? "text-stone-300"}`}>{r.status}{r.downtimeMinutes ? <div className="text-[11px] text-amber-400">stopped {fmt.weight(r.downtimeMinutes)} min</div> : null}</td>
                    <td className="px-2 py-2">
                      <div className="flex justify-end gap-1">
                        <button title="Details, checks and re-run" aria-label="Batch details" onClick={() => setDetailFor(r.id)} className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><ClipboardCheck size={14} /></button>
                        {r.formula && <a href={`/print/weigh-out/${r.id}`} target="_blank" rel="noopener noreferrer" title="Weigh-out sheet" aria-label="Weigh-out sheet" className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><ClipboardList size={14} /></a>}
                        {r.formula && r.status === "Planned" && <button title="Change formula" onClick={() => setFormulaFor(r)} className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><FlaskConical size={14} /></button>}
                        {r.status === "Planned" && <button title="Start" onClick={() => setStartFor(r.id)} className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><Play size={14} /></button>}
                        {r.status === "Running" && <button title="Finish" onClick={() => (r.dyeLotId ? setWorking(r.id) : setFinishFor(r))} className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><Check size={14} /></button>}
                        {(r.status === "Planned" || (r.status === "Running" && !r.drainedAt)) && <button title="Cancel" onClick={() => move(r, "Cancelled")} className="p-1.5 rounded-lg text-stone-500 hover:text-rose-400 hover:bg-stone-800"><X size={14} /></button>}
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
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
