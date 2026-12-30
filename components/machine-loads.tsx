"use client";

/**
 * Machine loads — what is planned on each machine. A load is a quantity from one or more lots run on one work
 * centre; it moves no stock and posts nothing. Loads are planned from a lot (Customer-owned stock, or Stock
 * Valuation by lot); this screen follows them: Planned -> Running -> Done, or cancelled to free the quantity.
 */

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Play, X, Layers, FlaskConical, ClipboardList, ClipboardCheck, Percent, Zap, Palette } from "lucide-react";
import { useJob } from "@/components/use-job";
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
import { ListSearch } from "@/components/list-chrome";
import { RowMenu, RowOpen, StatusTabs, openRow } from "@/components/row-actions";
import { batchStep, inTab, matches, type BatchStep, type BatchTab } from "@/lib/dyeing/batch-list";
import { askConfirm } from "@/lib/dialogs";
import type { Duty } from "@/lib/dyeing/job-duties";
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
  const { may, mayOpen } = useJob();
  const mine = (r: Load, s: BatchStep) => may(...({ formula: ["plan"], start: ["start"], finish: ["start"], resolve: ["redye"], work: [r.drainedAt ? "finish" : "bath"] } as Record<BatchStep["action"], Duty[]>)[s.action]);
  const [rows, setRows] = useState<Load[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<any>(null);
  const [formulaFor, setFormulaFor] = useState<Load | null>(null);
  const [finishFor, setFinishFor] = useState<Load | null>(null);
  const [startFor, setStartFor] = useState<string | null>(null);
  const [working, setWorking] = useState<string | null>(null);   // a dye lot batch being worked
  const [detailFor, setDetailFor] = useState<string | null>(null);
  const [chosenTab, setTab] = useState<BatchTab | null>(null);
  const [q, setQ] = useState("");
  const router = useRouter();
  const [view, setView] = useState<"loads" | "loss">("loads");
  const [toleranceOpen, setToleranceOpen] = useState(false);
  const [ratesOpen, setRatesOpen] = useState(false);
  const [lossKey, setLossKey] = useState(0);
  const say = (message: string, type = "success") => setToast({ message, type });

  async function load() {
    // Only the first load blanks the page: refreshing after an action keeps the list and where you were in it.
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
    { key: "qty", label: "Weight", align: "right", sort: r => r.plannedQty, descFirst: true, sum: r => r.plannedQty, sumFormat: n => fmt.weight(n) },
    { key: "factor", label: "Full", align: "right", sort: r => r.loadFactor ?? 0 },
    { key: "owner", label: "Customer", sort: r => r.ownerName ?? "", filter: { kind: "multi", value: r => r.ownerName ?? "Our own stock" } },
    { key: "lots", label: "From lots" },
    { key: "formula", label: "Formula", sort: r => r.formula?.code ?? "", filter: { kind: "multi", value: r => r.formula ? `${r.formula.code} v${r.formula.version}` : "None" } },
    { key: "result", label: "Came out", align: "right", sort: r => r.outQty ?? -1 },
    { key: "quality", label: "Quality", sort: r => r.quality ?? "None", filter: { kind: "multi", value: r => (r.quality && r.quality !== "None" ? r.quality : "No checks") } },
    { key: "status", label: "Status", sort: r => r.status, filter: { kind: "multi", value: r => r.status } },
  ], []);
  // Work still to do first; everything when there is none.
  const tab: BatchTab = chosenTab ?? (rows.some(r => inTab(r, "open")) ? "open" : "all");
  const found = useMemo(() => rows.filter(r => matches(q, [r.batchNo, r.machine, r.dyeLotNo, r.ownerName, r.shade, r.formula?.code, r.formula?.name,
    ...r.sources.flatMap(s => [s.lotNo, s.sourceLotNo, s.itemName])])), [rows, q]);
  const shown = useMemo(() => found.filter(r => inTab(r, tab)), [found, tab]);
  const tabs = ([["open", "To do"], ["Planned", "Planned"], ["Running", "Running"], ["Done", "Done"], ["Cancelled", "Cancelled"], ["all", "All"]] as [BatchTab, string][])
    .map(([key, label]): { key: BatchTab; label: string; count: number } => ({ key, label, count: found.filter(r => inTab(r, key)).length }));
  function doStep(r: Load, step: BatchStep) {
    setDetailFor(null);
    if (step.action === "formula") setFormulaFor(r);
    else if (step.action === "start") setStartFor(r.id);
    else if (step.action === "work") setWorking(r.id);
    else if (step.action === "finish") setFinishFor(r);
    else setDetailFor(r.id);
  }
  const rerunNos = useMemo(() => new Set(rows.filter(r => r.rerunOfNo && r.status !== "Cancelled").map(r => r.rerunOfNo!)), [rows]);
  const detailRow = rows.find(r => r.id === detailFor);
  const detailStep = detailRow ? batchStep(detailRow, rerunNos) : null;
  const lv = useListView(shown, COLS, { storageKey: "machine-loads", defaultSort: "day" });

  return (
    <ListPage>
      <ListPageHeader title="Machine batches" subtitle="Every batch on every machine: what is planned, running and done, and what came out.">
        <div className="flex rounded-lg border border-stone-800 overflow-hidden text-[12px]">
          <button onClick={() => setView("loads")} className={`px-3 py-1.5 ${view === "loads" ? "bg-stone-800 text-stone-100" : "text-stone-400 hover:text-stone-200"}`}>Batches</button>
          <button onClick={() => setView("loss")} className={`px-3 py-1.5 ${view === "loss" ? "bg-stone-800 text-stone-100" : "text-stone-400 hover:text-stone-200"}`}>Loss by lot</button>
        </div>
        {may("bill") && <Button variant="ghost" icon={Zap} onClick={() => setRatesOpen(true)}>Utility rates</Button>}
        {may("setup") && <Button variant="ghost" icon={Percent} onClick={() => setToleranceOpen(true)}>Loss tolerance</Button>}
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
          <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-stone-800 bg-stone-950 shrink-0 flex-wrap">
            <StatusTabs label="Batches to show" tabs={tabs} value={tab} onChange={setTab} />
            <ListSearch value={q} onChange={setQ} placeholder="Search batch, lot, customer…" />
          </div>
          <ListToolbar lv={lv} noun="batch" plural="batches" filtered={!!q.trim()} />
          <ListChips lv={lv} />
          <ListScroll lv={lv} empty="No batches here. Try another tab, or clear the search and filters.">
            <table className={listTable}>
              <ListHead lv={lv} trailing={1} />
              <tbody>
                {lv.rows.map(r => {
                  const step = batchStep(r, rerunNos);
                  return (
                  <tr key={r.id} className={`${listRow()} cursor-pointer`} onClick={e => openRow(e, () => setDetailFor(r.id))}>
                    <td className="px-2 py-2 text-[12px]"><RowOpen onOpen={() => setDetailFor(r.id)}>{r.batchNo ?? "Batch"}</RowOpen>{r.rework ? <div className="font-sans text-[11px] text-sky-400">rework of returned goods</div> : null}{r.rerunOfNo ? <div className="font-sans text-[11px] text-amber-400">re-run of {r.rerunOfNo}</div> : null}</td>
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
                        : <span className="text-stone-500">{r.status === "Planned" ? "Not chosen" : "—"}</span>}
                    </td>
                    <td className={`${listNumCell} text-stone-300`}>
                      {r.outQty == null ? <span className="text-stone-600">—</span> : <>{fmt.weight(r.outQty)} {r.loadUom ?? ""}{r.lossPct != null ? <div className="text-[11px] text-stone-500">{r.lossPct < 0 ? `gain ${fmt.weight(-r.lossPct)} %` : `loss ${fmt.weight(r.lossPct)} %`}</div> : null}</>}
                    </td>
                    <td className={`px-2 py-2 text-[12px] ${r.quality === "Failed" ? "text-rose-400" : r.quality === "Hold" ? "text-amber-400" : r.quality === "Passed" ? "text-emerald-400" : "text-stone-600"}`}>
                      {r.quality && r.quality !== "None" ? r.quality : "—"}
                    </td>
                    <td className={`px-2 py-2 ${STATUS_STYLE[r.status] ?? "text-stone-300"}`}>{r.status}{r.downtimeMinutes ? <div className="text-[11px] text-amber-400">stopped {fmt.weight(r.downtimeMinutes)} min</div> : null}</td>
                    <td className="px-2 py-2">
                      <div className="flex justify-end items-center gap-1.5 whitespace-nowrap">
                        {step && mine(r, step) && <Button size="sm" variant="secondary" onClick={() => doStep(r, step)}>{step.label}</Button>}
                        <RowMenu label={r.batchNo ?? "this batch"} items={[
                          { label: "Details, checks and re-run", icon: ClipboardCheck, onClick: () => setDetailFor(r.id) },
                          !!r.dyeLotId && mayOpen("/supply-chain/dye-lots") && { label: `Open dye lot ${r.dyeLotNo ?? ""}`, icon: Palette, onClick: () => router.push(`/supply-chain/dye-lots/${r.dyeLotId}`) },
                          r.status === "Planned" && !r.formula && may("start") && { label: "Start without a formula", icon: Play, onClick: () => setStartFor(r.id) },
                          r.status === "Planned" && !!r.formula && may("plan") && { label: "Change formula", icon: FlaskConical, onClick: () => setFormulaFor(r) },
                          !!r.formula && { label: "Print weigh-out sheet", icon: ClipboardList, href: `/print/weigh-out/${r.id}` },
                          (r.status === "Planned" || (r.status === "Running" && !r.drainedAt)) && may("plan") && { label: "Cancel batch", icon: X, danger: true, onClick: () => move(r, "Cancelled") },
                        ]} />
                      </div>
                    </td>
                  </tr>
                  );
                })}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun="batch" plural="batches" trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}
      {working && <FinishingDrawer batchId={working} onClose={() => { setWorking(null); load(); }} />}
      {startFor && <PreflightDrawer batchId={startFor} onClose={() => setStartFor(null)} onStarted={m => { setStartFor(null); say(m); load(); }} />}
      {finishFor && <FinishLoadDrawer load={finishFor} onClose={() => setFinishFor(null)} onDone={(msg, warn) => { setFinishFor(null); say(msg, warn ? "error" : "success"); setLossKey(k => k + 1); load(); }} />}
      {detailFor && <LoadDetailDrawer id={detailFor}
        actions={detailRow && (
          <>
            {detailRow.dyeLotId && <Link href={`/supply-chain/dye-lots/${detailRow.dyeLotId}`} className="text-[13px] text-sky-400 hover:underline">Open dye lot {detailRow.dyeLotNo}</Link>}
            {detailStep && detailStep.action !== "resolve" && detailRow && mine(detailRow, detailStep) && <Button onClick={() => doStep(detailRow, detailStep)}>{detailStep.label}</Button>}
          </>
        )} onClose={() => { setDetailFor(null); load(); }} onChanged={msg => { setDetailFor(null); say(msg); setLossKey(k => k + 1); load(); }} />}
      {toleranceOpen && <ToleranceDrawer onClose={() => setToleranceOpen(false)} onChanged={() => setLossKey(k => k + 1)} />}
      {ratesOpen && <UtilityRatesDrawer onClose={() => setRatesOpen(false)} onChanged={() => {}} />}
      {formulaFor && <ChooseFormulaDrawer load={formulaFor} onClose={() => setFormulaFor(null)} onDone={msg => { setFormulaFor(null); say(msg); load(); }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
