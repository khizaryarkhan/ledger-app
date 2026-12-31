"use client";

/** Dye lots: received goods still waiting for a lot, and the lots themselves with the stage and next step the Job Board shows. */

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarClock, ExternalLink, Layers, Loader2, Printer } from "lucide-react";
import { processLabel } from "@/lib/dyeing/receiving";
import { LimitsDrawer } from "@/components/dye-lots/limits-drawer";
import { Button, EmptyState, Toast } from "@/components/ui";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, listNumCell, listCheckCell, listCheckbox, type ListColumn,
} from "@/components/list-view";
import { ListSelectionBar, useRowSelection } from "@/components/list-chrome";
import { ListFilterBar, RowMenu, RowOpen, openRow } from "@/components/row-actions";
import { ShadeName } from "@/components/shade-name";
import { useJob } from "@/components/use-job";
import { useJobActions } from "@/components/jobs/actions";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { dueState } from "@/lib/dyeing/job-card";
import { matches } from "@/lib/dyeing/batch-list";
import { dutyOfNext, whoHolds } from "@/lib/dyeing/job-duties";
import { JOB_STAGES, JOB_STAGE_LABELS } from "@/lib/dyeing/job-flow";
import { LotDrawer, type ShadeOption } from "@/components/dye-lots/lot-drawer";
import { RoutesDrawer } from "@/components/dye-lots/routes-drawer";
import type { Job } from "@/lib/dyeing/job-flow-server";
import type { ReceivedLine } from "@/lib/dyeing/dye-lot-server";

type Tab = "waiting" | "open" | "stopped" | "closed" | "all";
type Line = ReceivedLine & { id: string };

export const processName = (p: string[] | null) => processLabel(p) ?? "Process not stated";
const DUE: Record<string, string> = { none: "text-stone-500", late: "text-rose-400", soon: "text-amber-400", ok: "text-stone-300" };
/** What the stage alone does not say: rework, how many batches are ahead, and what has already gone. */
function progressOf(j: Job): string {
  const part = [...j.flow.steps].reverse().find(s => s.note?.includes(" of "));
  return [j.reworking ? "Rework" : null, part ? `${part.label} ${part.note}` : null,
    j.deliveredKg > 0 && j.flow.stage !== "closed" ? `${fmt.weight(j.deliveredKg)} kg delivered` : null].filter(Boolean).join(" · ");
}
const plainButton = "h-8 px-3 rounded-md text-[12px] ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100";

export function DyeLotList() {
  const router = useRouter();
  const [data, setData] = useState<{ jobs: Job[]; waiting: ReceivedLine[]; shades: ShadeOption[] } | null>(null);
  const [chosenTab, setTab] = useState<Tab | null>(null);
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState<ReceivedLine[] | null>(null);
  const [routes, setRoutes] = useState(false);
  const [limits, setLimits] = useState(false);
  const [toast, setToast] = useState<{ message: string; type: string } | null>(null);
  const [err, setErr] = useState("");

  async function load() {
    const res = await fetch("/api/customer-stock/jobs?closed=1").catch(() => null);
    const d = await res?.json().catch(() => null);
    if (!res?.ok || !d?.jobs) { setErr(d?.error || "Could not load dye lots"); return; }
    setErr(""); setData(d);
  }
  useEffect(() => { load(); }, []);
  const { act, drawer } = useJobActions({ onChanged: message => { if (message) setToast({ message, type: "success" }); load(); } });
  const { may, mayOpen } = useJob();

  const today = localToday();
  const waiting = useMemo<Line[]>(() => (data?.waiting ?? []).map(l => ({ ...l, id: l.lotId })), [data]);
  // Until someone picks a tab: goods waiting for a lot first, and the open lots when nothing waits.
  const tab: Tab = chosenTab ?? (waiting.length ? "waiting" : "open");
  const lines = useMemo(() => waiting.filter(l => matches(q, [l.gatePassNo, l.partyName, l.itemName, l.lotNo, l.shade, l.pdoNo, l.styleNo, l.order?.no, l.order?.customerRef])), [waiting, q]);
  const jobs = useMemo(() => (data?.jobs ?? []).filter(j => matches(q, [j.dyeLotNo, j.partyName, j.shade, j.colourCode, ...j.machines, ...j.orders.flatMap(o => [o.no, o.customerRef])])), [data, q]);
  const inTab = (j: Job, k: Tab) => (k === "all" ? true : k === "closed" ? j.flow.stage === "closed" : k === "stopped" ? j.flow.stops.length > 0 : j.flow.stage !== "closed");
  const shown = useMemo(() => jobs.filter(j => inTab(j, tab)), [jobs, tab]);
  const count = (k: Tab) => jobs.filter(j => inTab(j, k)).length;
  const tabs: { key: Tab; label: string; count: number }[] = [
    { key: "waiting", label: "Waiting for a lot", count: lines.length }, { key: "open", label: "Open lots", count: count("open") },
    { key: "stopped", label: "Stopped", count: count("stopped") }, { key: "closed", label: "Closed", count: count("closed") }, { key: "all", label: "All lots", count: jobs.length },
  ];

  const LINE_COLS = useMemo<ListColumn<Line>[]>(() => [
    { key: "pass", label: "Gate pass", sort: r => r.gatePassNo, filter: { kind: "text", value: r => r.gatePassNo } },
    { key: "customer", label: "Customer", sort: r => r.partyName, filter: { kind: "multi", value: r => r.partyName } },
    { key: "item", label: "Material", sort: r => r.itemName, filter: { kind: "multi", value: r => r.itemName } },
    { key: "shade", label: "Colour", sort: r => r.shade, filter: { kind: "multi", value: r => r.shade ?? "Not set" } },
    { key: "process", label: "Process", sort: r => processName(r.processes), filter: { kind: "multi", value: r => processName(r.processes) } },
    { key: "rolls", label: "Rolls free", align: "right", sort: r => r.freeRolls ?? 0 },
    { key: "kg", label: "Kg free", align: "right", sort: r => r.freeKg, descFirst: true, sum: r => r.freeKg, sumFormat: n => fmt.weight(n) },
    { key: "due", label: "Expected Completion Date", sort: r => r.expectedDate },
  ], []);
  const LOT_COLS = useMemo<ListColumn<Job>[]>(() => [
    { key: "no", label: "Dye lot", sort: r => r.dyeLotNo, filter: { kind: "text", value: r => r.dyeLotNo } },
    { key: "customer", label: "Customer", sort: r => r.partyName, filter: { kind: "multi", value: r => r.partyName } },
    { key: "shade", label: "Colour", sort: r => r.shade, filter: { kind: "text", value: r => `${r.shade} ${r.colourCode ?? ""}` } },
    { key: "process", label: "Process", sort: r => processName(r.processes), filter: { kind: "multi", value: r => processName(r.processes) } },
    { key: "rolls", label: "Rolls", align: "right", sort: r => r.rolls },
    { key: "kg", label: "Kg", align: "right", sort: r => r.kg, descFirst: true, sum: r => r.kg, sumFormat: n => fmt.weight(n) },
    { key: "due", label: "Expected Completion Date", sort: r => r.expectedDate },
    { key: "stage", label: "Stage", sort: r => JOB_STAGES.indexOf(r.flow.stage), filter: { kind: "multi", value: r => JOB_STAGE_LABELS[r.flow.stage] } },
  ], []);
  const lineView = useListView(lines, LINE_COLS, { storageKey: "dye-lots-waiting", defaultSort: "due" });
  const lotView = useListView(shown, LOT_COLS, { storageKey: "dye-lots", defaultSort: "due" });
  const sel = useRowSelection(lineView.rows);
  const chosen = lineView.rows.filter(l => sel.isSelected(l.id));
  const oneJob = chosen.length > 0 && new Set(chosen.map(l => l.partyId)).size === 1 && new Set(chosen.map(l => l.shadeId ?? "").filter(Boolean)).size <= 1;
  const filtered = !!q.trim();

  return (
    <ListPage>
      <ListPageHeader title="Dye lots" subtitle="One customer, one colour. Take received goods into a lot, then plan its batches.">
        {may("check") && <button type="button" onClick={() => setLimits(true)} className={plainButton}>Test limits</button>}
        {may("plan") && <button type="button" onClick={() => setRoutes(true)} className={plainButton}>Process routes</button>}
      </ListPageHeader>
      {!data ? (err ? <p className="px-6 py-4 text-[13px] text-rose-400">{err}</p>
        : <div className="flex items-center gap-2 text-[13px] text-stone-500 py-10 justify-center"><Loader2 size={15} className="animate-spin" /> Loading…</div>
      ) : !data.jobs.length && !waiting.length ? (
        <div className="p-6"><EmptyState icon={Layers} title="No dye lots yet" description="Receive a customer's goods first. They wait here until you make a dye lot of them."
          action={may("receive") ? <Button onClick={() => router.push("/supply-chain/customer-stock?new=1")}>Receive goods</Button> : undefined} /></div>
      ) : (
        <>
          {err && <p className="px-6 py-2 text-[13px] text-rose-400">{err}</p>}
          <ListFilterBar label="Dye lots to show" tabs={tabs} value={tab} onChange={setTab} q={q} onSearch={setQ} placeholder={tab === "waiting" ? "Search gate pass, customer…" : "Search lot, customer, colour…"} />
          {tab === "waiting" ? (
            <>
              {sel.count > 0 && may("plan") && (
                <ListSelectionBar onClear={sel.clear} summary={<>{sel.count} line{sel.count === 1 ? "" : "s"} selected · {fmt.weight(chosen.reduce((s, l) => s + l.freeKg, 0))} kg</>}>
                  <Button icon={Layers} disabled={!oneJob} onClick={() => setCreating(chosen)} title={oneJob ? undefined : "Tick lines of one customer and one colour"}>Make one dye lot</Button>
                </ListSelectionBar>
              )}
              <ListToolbar lv={lineView} noun="line" filtered={filtered} />
              <ListChips lv={lineView} />
              <ListScroll lv={lineView} empty={waiting.length ? "No goods match. Clear the search and filters." : "Nothing is waiting: all received goods are in a dye lot."}>
                <table className={listTable}>
                  <ListHead lv={lineView} selection={sel.selection} trailing={1} />
                  <tbody>
                    {lineView.rows.map(l => (
                      <tr key={l.id} className={`${listRow(sel.isSelected(l.id))} cursor-pointer`} onClick={e => openRow(e, () => sel.toggleOne(l.id))}>
                        <td className={listCheckCell}><input type="checkbox" className={listCheckbox} checked={sel.isSelected(l.id)} onChange={() => sel.toggleOne(l.id)} aria-label={`Select ${l.itemName}, gate pass ${l.gatePassNo ?? "not given"}`} /></td>
                        <td className="px-2 py-2 text-stone-300">{l.gatePassNo ?? "—"}<div className="text-[11px] text-stone-500">{l.receivedDate ? formatDateShort(l.receivedDate) : ""}</div></td>
                        <td className="px-2 py-2 text-stone-200">{l.partyName}</td>
                        <td className="px-2 py-2 text-stone-300">{l.itemName}<div className="text-[11px] font-mono text-stone-500">{l.lotNo}</div></td>
                        <td className="px-2 py-2 text-stone-300">{l.shade ? <ShadeName name={l.shade} colour={l.colour} depth={l.depth} /> : <span className="text-amber-400">Not set</span>}</td>
                        <td className="px-2 py-2 text-stone-300">{processName(l.processes)}</td>
                        <td className={`${listNumCell} text-stone-300`}>{l.freeRolls ?? "—"}</td>
                        <td className={`${listNumCell} text-stone-200`}>{fmt.weight(l.freeKg)}{l.freeKg < l.receivedKg ? <span className="text-stone-500"> of {fmt.weight(l.receivedKg)}</span> : null}</td>
                        <td className={`px-2 py-2 ${DUE[dueState(l.expectedDate, today)]}`}>{l.expectedDate ? formatDateShort(l.expectedDate) : "—"}</td>
                        <td className="px-2 py-2 text-right">{may("plan") && <Button size="sm" variant="secondary" onClick={() => setCreating([l])}>Make dye lot</Button>}</td>
                      </tr>
                    ))}
                  </tbody>
                  {lineView.rows.length > 0 && <ListFoot lv={lineView} noun="line" selectable trailing={1} />}
                </table>
              </ListScroll>
            </>
          ) : (
            <>
              <ListToolbar lv={lotView} noun="dye lot" filtered={filtered} />
              <ListChips lv={lotView} />
              <ListScroll lv={lotView} empty="No dye lots here. Try another tab, or clear the search and filters.">
                <table className={listTable}>
                  <ListHead lv={lotView} trailing={1} />
                  <tbody>
                    {lotView.rows.map(j => {
                      const open = () => router.push(`/supply-chain/dye-lots/${j.id}`);
                      const past = j.flow.stage === "invoice" || j.flow.stage === "closed";
                      const next = j.flow.next;
                      return (
                        <tr key={j.id} className={`${listRow()} cursor-pointer`} onClick={e => openRow(e, open)}>
                          <td className="px-2 py-2"><RowOpen onOpen={open}>{j.dyeLotNo}</RowOpen>{j.isSample && <span className="ml-2 text-[11px] text-sky-400">Sample</span>}</td>
                          <td className="px-2 py-2 text-stone-200">{j.partyName}</td>
                          <td className="px-2 py-2 text-stone-300"><ShadeName name={j.shade} colour={j.colour} depth={j.depth} />{j.colourCode ? <span className="text-stone-500"> · {j.colourCode}</span> : null}</td>
                          <td className="px-2 py-2 text-stone-300">{processName(j.processes)}</td>
                          <td className={`${listNumCell} text-stone-300`}>{j.rolls || "—"}</td>
                          <td className={`${listNumCell} text-stone-200`}>{fmt.weight(j.kg)}</td>
                          <td className={`px-2 py-2 ${past ? "text-stone-500" : DUE[dueState(j.expectedDate, today)]}`}>{j.expectedDate ? formatDateShort(j.expectedDate) : "—"}</td>
                          <td className="px-2 py-2 text-stone-300">{JOB_STAGE_LABELS[j.flow.stage]}{progressOf(j) && <div className="text-[11px] text-stone-500">{progressOf(j)}</div>}{j.flow.stops.map(s => <div key={s} className="text-[11px] text-rose-400">{s}</div>)}</td>
                          <td className="px-2 py-2">
                            <div className="flex justify-end items-center gap-1.5 whitespace-nowrap">
                              {next && (may(...dutyOfNext(next, j.flow.stage)) ? <Button size="sm" variant="secondary" title={next.detail} onClick={() => act(j, next)}>{next.label}</Button>
                                : <span className="text-[12px] text-stone-500" title={next.detail}>{next.label}: {whoHolds(...dutyOfNext(next, j.flow.stage))}</span>)}
                              <RowMenu label={j.dyeLotNo} items={[
                                { label: "Open dye lot", icon: ExternalLink, onClick: open },
                                { label: "Print job card", icon: Printer, href: `/print/dye-lot/${j.id}` },
                                j.flow.stage === "planned" && mayOpen("/supply-chain/schedule") && { label: "See the batch schedule", icon: CalendarClock, onClick: () => router.push("/supply-chain/schedule") },
                              ]} />
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  {lotView.rows.length > 0 && <ListFoot lv={lotView} noun="dye lot" trailing={1} />}
                </table>
              </ListScroll>
            </>
          )}
        </>
      )}
      {limits && <LimitsDrawer onClose={() => setLimits(false)} onDone={() => setLimits(false)} />}
      {routes && <RoutesDrawer onClose={() => setRoutes(false)} onDone={m => { setRoutes(false); setToast({ message: m, type: "success" }); }} />}
      {creating && data && (
        <LotDrawer lines={creating} free={data.waiting} shades={data.shades} onClose={() => setCreating(null)}
          onDone={id => { setCreating(null); router.push(`/supply-chain/dye-lots/${id}`); }} />
      )}
      {drawer}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}
