"use client";

/** Dye lots: received goods still waiting for a lot, and the lots themselves. */

import { useEffect, useState } from "react";
import { processLabel } from "@/lib/dyeing/receiving";
import { LimitsDrawer } from "@/components/dye-lots/limits-drawer";
import { useRouter } from "next/navigation";
import { Loader2, Layers } from "lucide-react";
import { Button, EmptyState, Toast } from "@/components/ui";
import { ListPage, ListPageHeader, listTable, listRow, listNumCell, listCheckCell, listCheckbox } from "@/components/list-view";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { dueState } from "@/lib/dyeing/job-card";
import { LotDrawer, type ShadeOption } from "@/components/dye-lots/lot-drawer";
import { RoutesDrawer } from "@/components/dye-lots/routes-drawer";
import type { ReceivedLine } from "@/lib/dyeing/dye-lot-server";
import type { LotState } from "@/lib/dyeing/dye-lot";

type Lot = { id: string; dyeLotNo: string; partyName: string; shade: string; pantone: string | null; processes: string[] | null; expectedDate: string | null; kg: number; rolls: number; lines: number; state: LotState };

export const processName = (p: string[] | null) => processLabel(p) ?? "Process not stated";
export const TONE: Record<LotState["tone"], string> = { plain: "text-stone-300", good: "text-emerald-400", bad: "text-rose-400", done: "text-stone-500" };
const th = "px-2 py-2 text-left text-[12px] font-semibold text-stone-300";

export function DyeLotList() {
  const router = useRouter();
  const [data, setData] = useState<{ lots: Lot[]; waiting: ReceivedLine[]; shades: ShadeOption[] } | null>(null);
  const [chosenTab, setTab] = useState<"waiting" | "lots" | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [creating, setCreating] = useState<ReceivedLine[] | null>(null);
  const [routes, setRoutes] = useState(false);
  const [limits, setLimits] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);
  const [err, setErr] = useState("");

  async function load() {
    const res = await fetch("/api/customer-stock/dye-lots");
    const d = await res.json().catch(() => null);
    if (!res.ok) { setErr(d?.error || "Could not load dye lots"); return; }
    setData(d); setPicked([]);
  }
  useEffect(() => { load(); }, []);

  const today = localToday();
  const waiting = data?.waiting ?? [];
  // Until someone picks a tab: goods waiting for a lot first, and the lots when nothing waits.
  const tab = chosenTab ?? (data && waiting.length === 0 ? "lots" : "waiting");
  const chosen = waiting.filter(l => picked.includes(l.lotId));
  const oneJob = chosen.length > 0 && new Set(chosen.map(l => l.partyId)).size === 1
    && new Set(chosen.map(l => l.shadeId ?? "").filter(Boolean)).size <= 1;
  const toggle = (id: string) => setPicked(p => (p.includes(id) ? p.filter(x => x !== id) : [...p, id]));
  const due = (d: string | null) => ({ none: "text-stone-500", late: "text-rose-400", soon: "text-amber-400", ok: "text-stone-300" })[dueState(d, today)];
  const pill = (on: boolean) => `h-8 px-3 rounded-md text-[12px] ring-1 ${on ? "ring-stone-600 bg-stone-700 text-stone-100" : "ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200"}`;

  return (
    <ListPage>
      {limits && <LimitsDrawer onClose={() => setLimits(false)} onDone={() => setLimits(false)} />}
      <ListPageHeader title="Dye lots" subtitle="One customer, one shade. Take received goods into a lot, then plan its batches.">
        <button type="button" onClick={() => setLimits(true)} className="h-8 px-3 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100">Test limits</button>
        <button type="button" onClick={() => setRoutes(true)} className="h-8 px-3 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100">Process routes</button>
        <button type="button" className={pill(tab === "waiting")} onClick={() => setTab("waiting")}>Waiting for lot ({waiting.length})</button>
        <button type="button" className={pill(tab === "lots")} onClick={() => setTab("lots")}>Dye lots ({data?.lots.length ?? 0})</button>
        {tab === "waiting" && (
          <Button icon={Layers} disabled={!oneJob} onClick={() => setCreating(chosen)}
            title={oneJob ? undefined : "Tick lines of one customer and one shade"}>Make dye lot</Button>
        )}
      </ListPageHeader>
      <div className="flex-1 overflow-y-auto px-6 py-4">
        {err ? <p className="text-[13px] text-rose-400">{err}</p> : !data ? (
          <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>
        ) : tab === "waiting" ? (waiting.length === 0 ? (
          <EmptyState icon={Layers} title="Nothing waiting for a lot" description="Goods you receive appear here until they are in a dye lot." />
        ) : (
          <table className={listTable}>
            <thead><tr>
              <th className={listCheckCell} />
              {["Gate pass", "Customer", "Material", "Shade", "Process"].map(h => <th key={h} className={th}>{h}</th>)}
              <th className={`${th} text-right`}>Rolls free</th><th className={`${th} text-right`}>Kg free</th><th className={th}>Expected Completion Date</th>
            </tr></thead>
            <tbody>
              {waiting.map(l => (
                <tr key={l.lotId} className={listRow(picked.includes(l.lotId))}>
                  <td className={listCheckCell}><input type="checkbox" className={listCheckbox} checked={picked.includes(l.lotId)} onChange={() => toggle(l.lotId)} aria-label={`Select ${l.itemName}`} /></td>
                  <td className="px-2 py-2 text-stone-300">{l.gatePassNo ?? "—"}<div className="text-[11px] text-stone-500">{l.receivedDate ? formatDateShort(l.receivedDate) : ""}</div></td>
                  <td className="px-2 py-2 text-stone-200">{l.partyName}</td>
                  <td className="px-2 py-2 text-stone-300">{l.itemName}<div className="text-[11px] font-mono text-stone-500">{l.lotNo}</div></td>
                  <td className="px-2 py-2 text-stone-300">{l.shade ?? <span className="text-amber-400">Not set</span>}</td>
                  <td className="px-2 py-2 text-stone-300">{processName(l.processes)}</td>
                  <td className={`${listNumCell} text-stone-300`}>{l.freeRolls ?? "—"}</td>
                  <td className={`${listNumCell} text-stone-200`}>{fmt.qty(l.freeKg)}{l.freeKg < l.receivedKg ? <span className="text-stone-500"> / {fmt.qty(l.receivedKg)}</span> : null}</td>
                  <td className={`px-2 py-2 ${due(l.expectedDate)}`}>{l.expectedDate ? formatDateShort(l.expectedDate) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )) : data.lots.length === 0 ? (
          <EmptyState icon={Layers} title="No dye lots yet" description="Tick received lines on Waiting for lot and press Make dye lot." />
        ) : (
          <table className={listTable}>
            <thead><tr>
              {["Lot no.", "Customer", "Shade", "Process"].map(h => <th key={h} className={th}>{h}</th>)}
              <th className={`${th} text-right`}>Rolls</th><th className={`${th} text-right`}>Kg</th><th className={th}>Expected Completion Date</th><th className={th}>Status</th>
            </tr></thead>
            <tbody>
              {data.lots.map(l => (
                <tr key={l.id} className={`${listRow(false)} cursor-pointer`} onClick={() => router.push(`/supply-chain/dye-lots/${l.id}`)}>
                  <td className="px-2 py-2 font-mono text-[13px] text-stone-100">{l.dyeLotNo}</td>
                  <td className="px-2 py-2 text-stone-200">{l.partyName}</td>
                  <td className="px-2 py-2 text-stone-300">{l.shade}{l.pantone ? <span className="text-stone-500"> · {l.pantone}</span> : null}</td>
                  <td className="px-2 py-2 text-stone-300">{processName(l.processes)}</td>
                  <td className={`${listNumCell} text-stone-300`}>{l.rolls || "—"}</td>
                  <td className={`${listNumCell} text-stone-200`}>{fmt.qty(l.kg)}</td>
                  <td className={`px-2 py-2 ${l.state.tone === "done" ? "text-stone-500" : due(l.expectedDate)}`}>{l.expectedDate ? formatDateShort(l.expectedDate) : "—"}</td>
                  <td className={`px-2 py-2 ${TONE[l.state.tone]}`}>{l.state.label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      {routes && <RoutesDrawer onClose={() => setRoutes(false)} onDone={m => { setRoutes(false); setToast({ message: m, type: "success" }); }} />}
      {creating && data && (
        <LotDrawer lines={creating} free={waiting} shades={data.shades} onClose={() => setCreating(null)}
          onDone={id => { setCreating(null); router.push(`/supply-chain/dye-lots/${id}`); }} />
      )}
      {toast && <Toast message={toast.message} type={toast.type as any} onClose={() => setToast(null)} />}
    </ListPage>
  );
}
