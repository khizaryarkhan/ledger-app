"use client";

/**
 * Machine loads — what is planned on each machine. A load is a quantity from one or more lots run on one work
 * centre; it moves no stock and posts nothing. Loads are planned from a lot (Customer-owned stock, or Stock
 * Valuation by lot); this screen follows them: Planned -> Running -> Done, or cancelled to free the quantity.
 */

import { useEffect, useMemo, useState } from "react";
import { Loader2, Play, Check, X, Layers } from "lucide-react";
import { EmptyState, Toast } from "@/components/ui";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, listNumCell, type ListColumn,
} from "@/components/list-view";
import { askConfirm } from "@/lib/dialogs";
import { fmt } from "@/lib/format";

type Load = {
  id: string; batchNo: string | null; status: string; plannedQty: number; plannedStart: string | null; workCentreId: string; machine: string;
  maxLoad: number | null; loadUom: string | null; loadFactor: number | null; ownerName: string | null;
  sources: { lotId: string; lotNo: string | null; sourceLotNo: string | null; itemName: string; qty: number }[];
};

const STATUS_STYLE: Record<string, string> = {
  Planned: "text-stone-300", Running: "text-sky-400", Done: "text-stone-500", Cancelled: "text-stone-600 line-through",
};

export function MachineLoads() {
  const [rows, setRows] = useState<Load[]>([]);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<any>(null);
  const say = (message: string, type = "success") => setToast({ message, type });

  async function load() {
    setLoading(true);
    try {
      const res = await fetch("/api/production/batches");
      const d = await res.json();
      if (!res.ok) throw new Error(d?.error || "Could not load the loads");
      setRows(Array.isArray(d) ? d : []);
    } catch (e: any) { say(e.message, "error"); } finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  async function move(l: Load, status: "Running" | "Done" | "Cancelled") {
    if (status === "Cancelled" && !await askConfirm(`Cancel ${l.batchNo ?? "this load"}? Its quantity becomes free to plan again.`)) return;
    const res = await fetch(`/api/production/batches/${l.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status }) });
    const d = await res.json();
    if (!res.ok) { say(d?.error || "Could not update the load", "error"); return; }
    load();
  }

  const COLS = useMemo<ListColumn<Load>[]>(() => [
    { key: "no", label: "Run lot", sort: r => r.batchNo, filter: { kind: "text", value: r => r.batchNo ?? "" } },
    { key: "machine", label: "Machine", sort: r => r.machine, filter: { kind: "multi", value: r => r.machine } },
    { key: "day", label: "Planned day", sort: r => r.plannedStart ?? "9999" },
    { key: "qty", label: "Load", align: "right", sort: r => r.plannedQty, descFirst: true, sum: r => r.plannedQty },
    { key: "factor", label: "Full", align: "right", sort: r => r.loadFactor ?? 0 },
    { key: "owner", label: "Customer", sort: r => r.ownerName ?? "", filter: { kind: "multi", value: r => r.ownerName ?? "Our own stock" } },
    { key: "lots", label: "From lots" },
    { key: "status", label: "Status", sort: r => r.status, filter: { kind: "multi", value: r => r.status } },
  ], []);
  const lv = useListView(rows, COLS, { storageKey: "machine-loads", defaultSort: "day" });

  return (
    <ListPage>
      <ListPageHeader title="Machine loads" subtitle="What is planned on each machine. Plan loads from a lot; a lot bigger than a machine's largest load is split, and several lots can share a load. Nothing here moves stock or posts to the books." />
      {loading ? (
        <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>
      ) : rows.length === 0 ? (
        <div className="p-6">
          <EmptyState icon={Layers} title="No loads planned yet"
            description="Set a machine's largest and smallest load on Work Centres, then plan loads from a lot: tick lots on Customer-owned stock and choose Plan machine loads." />
        </div>
      ) : (
        <>
          <ListToolbar lv={lv} noun="load" />
          <ListChips lv={lv} />
          <ListScroll lv={lv} empty="No loads match the current filters.">
            <table className={listTable}>
              <ListHead lv={lv} trailing={1} />
              <tbody>
                {lv.rows.map(r => (
                  <tr key={r.id} className={listRow()}>
                    <td className="px-2 py-2 font-mono text-[12px] text-stone-200">{r.batchNo}</td>
                    <td className="px-2 py-2 text-stone-300">{r.machine}</td>
                    <td className="px-2 py-2 text-stone-400">{r.plannedStart ?? "—"}</td>
                    <td className={`${listNumCell} text-stone-200`}>{fmt.qty(r.plannedQty)} {r.loadUom ?? ""}</td>
                    <td className={`${listNumCell} ${r.loadFactor != null && r.loadFactor < 0.5 ? "text-amber-400" : "text-stone-400"}`}>
                      {r.loadFactor == null ? "—" : `${Math.round(r.loadFactor * 100)}%`}
                    </td>
                    <td className="px-2 py-2 text-stone-400">{r.ownerName ?? "Our own stock"}</td>
                    <td className="px-2 py-2 text-[12px] text-stone-400">
                      {r.sources.map(s => `${s.lotNo ?? ""}${s.sourceLotNo ? ` (${s.sourceLotNo})` : ""} ${fmt.qty(s.qty)}`).join(" · ")}
                    </td>
                    <td className={`px-2 py-2 ${STATUS_STYLE[r.status] ?? "text-stone-300"}`}>{r.status}</td>
                    <td className="px-2 py-2">
                      <div className="flex justify-end gap-1">
                        {r.status === "Planned" && <button title="Start" onClick={() => move(r, "Running")} className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><Play size={14} /></button>}
                        {r.status === "Running" && <button title="Finish" onClick={() => move(r, "Done")} className="p-1.5 rounded-lg text-stone-500 hover:text-stone-200 hover:bg-stone-800"><Check size={14} /></button>}
                        {(r.status === "Planned" || r.status === "Running") && <button title="Cancel" onClick={() => move(r, "Cancelled")} className="p-1.5 rounded-lg text-stone-500 hover:text-rose-400 hover:bg-stone-800"><X size={14} /></button>}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun="load" trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}
      {toast && <Toast message={toast.message} type={toast.type} onClose={() => setToast(null)} />}
    </ListPage>
  );
}
