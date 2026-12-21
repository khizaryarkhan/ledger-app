"use client";

/**
 * Production module — schedule & monitor Manufacturing Orders as a flat list
 * (MO #, status, SKUs, expected/actual qty, scheduled/started/manufactured).
 * Two entry points mirror how the rest of Supply Chain separates "add work"
 * from "do work": Schedule MO creates a Draft/Scheduled order; Process MO is
 * a guided drawer — Hub (ready to start / in progress) → one order at a time
 * → allocate each material's lots → complete — the same drilldown shape as
 * Receiving's "Receive stock" (hub of open POs → items → lot capture → post).
 * Row click still opens the full detail drawer (status transitions, cancel,
 * delete, void) for anything outside that guided happy path.
 */

import { Fragment, useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw, Workflow, Loader, Check, Trash2, AlertTriangle, CircleDot, ChevronLeft, ChevronRight, PlayCircle, Package, MapPin, FileText, Download } from "lucide-react";
import { Field, Section, SelectField, controlInset, cell, th, Drawer, DrawerFooter, QtyUnitField, CalcInput } from "@/components/form-kit";
import { ScanLotInput } from "@/components/scan-lot-input";
import { useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, listTable, listRow, listCell, listNumCell, type ListColumn } from "@/components/list-view";
import { batchFromBase } from "@/lib/inventory/batch-unit";
import { totalBase, batchesFromOutputs, scaleOutputsToBatches, batchWarnings, outputUnitOptions } from "@/lib/inventory/mo-batches";
import { localToday, ymd, fmt, formatDateShort } from "@/lib/format";
import { outputCaptureUnits } from "@/lib/inventory/order-options";
import { SCRAP_REASONS, DELAY_REASONS } from "@/lib/inventory/production-performance";
import { askConfirm } from "@/lib/dialogs";

const qtyFmt = (n: any) => fmt.qty(n ?? 0);

const STATUSES = ["Draft", "Scheduled", "Released", "InProgress", "Completed", "Cancelled"] as const;
const STATUS_LABEL: Record<string, string> = { Draft: "Draft", Scheduled: "Scheduled", Released: "Released", InProgress: "In Progress", Completed: "Completed", Cancelled: "Cancelled" };
// One tone per status, everywhere a status is shown — the same rule
// CLAUDE.md's stage-colour section enforces on the Collections Board: derive
// it in one place so a status can't gain or lose colour depending on which
// screen drew it.
const STATUS_TONE: Record<string, string> = {
  Draft: "border-stone-700 text-stone-400 bg-stone-800/60",
  Scheduled: "border-sky-800/50 text-sky-400 bg-sky-500/10",
  Released: "border-violet-800/50 text-violet-400 bg-violet-500/10",
  InProgress: "border-amber-800/50 text-amber-400 bg-amber-500/10",
  Completed: "border-emerald-800/50 text-emerald-400 bg-emerald-500/10",
  Cancelled: "border-rose-800/50 text-rose-400 bg-rose-500/10",
};
function StatusPill({ status }: { status: string }) {
  return <span className={`text-[11px] font-medium px-2 py-0.5 rounded-full border whitespace-nowrap ${STATUS_TONE[status] ?? "border-stone-700 text-stone-400"}`}>{STATUS_LABEL[status] ?? status}</span>;
}

/** The Production Schedule's columns: the Collections Board's list shell (sort + filter on each header, chips, sticky head). */
const MO_COLS: ListColumn<any>[] = [
  { key: "mo", label: "MO #", sort: m => m.moNo ?? "", filter: { kind: "text", value: m => m.moNo } },
  { key: "status", label: "Status", sort: m => m.status, filter: { kind: "multi", value: m => STATUS_LABEL[m.status] ?? m.status } },
  { key: "skus", label: "SKUs", filter: { kind: "text", value: m => m.skuLabel || m.outputItem?.name } },
  { key: "qty", label: "Qty expected", align: "right", sort: m => m.qty, descFirst: true },
  { key: "actual", label: "Actual qty", align: "right", sort: m => m.completedBase, descFirst: true },
  { key: "scheduled", label: "Scheduled", sort: m => m.scheduledDate ?? null },
  { key: "started", label: "Started", sort: m => m.startedAt ?? null },
  { key: "done", label: "Manufactured", sort: m => m.completedAt ?? null },
  { key: "report", label: "", align: "right" },
];

export function MoConsole() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [boms, setBoms] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [salesOrders, setSalesOrders] = useState<any[]>([]);
  const [showSchedule, setShowSchedule] = useState(false);
  const [showProcess, setShowProcess] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string | null>(null);

  async function load() { setRows(await fetch(`/api/production/mos`).then(r => r.json()).catch(() => [])); }
  useEffect(() => {
    load();
    fetch(`/api/inventory/boms`).then(r => r.json()).then(r => setBoms(Array.isArray(r) ? r : [])).catch(() => {});
    fetch(`/api/inventory/items`).then(r => r.json()).then(r => setItems(Array.isArray(r) ? r : [])).catch(() => {});
    fetch(`/api/trade-documents/sales-orders`).then(r => r.json()).then(r => setSalesOrders(Array.isArray(r) ? r.filter((o: any) => o.status !== "Closed") : [])).catch(() => {});
  }, []);
  useEffect(() => { if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("new") === "1") setShowSchedule(true); }, []);

  const list = rows ?? [];
  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const s of STATUSES) c[s] = 0;
    for (const m of list) c[m.status] = (c[m.status] ?? 0) + 1;
    return c;
  }, [list]);
  const shown = statusFilter ? list.filter(m => m.status === statusFilter) : list;
  const readyToProcess = useMemo(() => list.filter(m => ["Scheduled", "Released", "InProgress"].includes(m.status)).length, [list]);
  const lv = useListView(shown, MO_COLS, { storageKey: "production-schedule", defaultSort: "scheduled", defaultDir: "desc" });

  return (
    <ListPage>
      <ListPageHeader title="Production Schedule"
        subtitle="Plan and monitor manufacturing orders. Nothing posts until an order is completed: start it, choose the lots it uses, then complete it to consume them and produce the output.">
        <button onClick={load} className="p-2 rounded-lg hover:bg-stone-800 text-stone-500" title="Refresh"><RefreshCw size={15} className={rows === null ? "animate-spin" : ""} /></button>
        <button onClick={() => setShowProcess(true)} disabled={readyToProcess === 0} title={readyToProcess ? "" : "Nothing is scheduled, released or in progress yet"}
          className="flex items-center gap-1.5 text-[13px] font-semibold bg-stone-100 text-stone-900 rounded-lg px-3.5 py-2 hover:bg-white disabled:opacity-40">
          <PlayCircle size={14} /> Process MO{readyToProcess ? ` (${readyToProcess})` : ""}
        </button>
        <button onClick={() => setShowSchedule(true)} className="flex items-center gap-1.5 text-[13px] font-semibold bg-primary text-white rounded-lg px-3.5 py-2 hover:bg-primary-hover"><Plus size={14} /> Schedule MO</button>
      </ListPageHeader>

      <ListToolbar lv={lv} noun="order" filtered={!!statusFilter}>
        <div className="flex items-center gap-1.5 flex-wrap">
          <button onClick={() => setStatusFilter(null)} className={`text-[11px] font-medium px-2.5 py-1 rounded-full border transition-colors ${!statusFilter ? "border-stone-500 text-stone-100 bg-stone-800" : "border-stone-800 text-stone-400 hover:text-stone-200"}`}>
            All <span className="text-stone-400">{list.length}</span>
          </button>
          {STATUSES.map(st => (
            <button key={st} onClick={() => setStatusFilter(f => f === st ? null : st)}
              className={`text-[11px] font-medium px-2.5 py-1 rounded-full border transition-colors ${statusFilter === st ? STATUS_TONE[st] : "border-stone-800 text-stone-400 hover:text-stone-200"}`}>
              {STATUS_LABEL[st]} <span className={statusFilter === st ? "" : "text-stone-500"}>{counts[st]}</span>
            </button>
          ))}
        </div>
      </ListToolbar>
      <ListChips lv={lv} />

      {showSchedule && <ScheduleMoDrawer boms={boms} items={items} salesOrders={salesOrders} onClose={() => setShowSchedule(false)} onCreated={() => { setShowSchedule(false); load(); }} />}
      {showProcess && <ProcessMoDrawer rows={list} onClose={() => setShowProcess(false)} onChanged={load} />}
      {openId && <MoDrawer id={openId} onClose={() => setOpenId(null)} onChanged={load} />}

      <ListScroll lv={lv} empty={rows === null ? "Loading…" : list.length === 0 ? "No manufacturing orders yet. Plan one with Schedule MO." : "No orders match the current filters."}>
        <table className={listTable}>
          <ListHead lv={lv} />
          <tbody>
            {lv.rows.map(m => (
              <tr key={m.id} onClick={() => setOpenId(m.id)} className={`${listRow()} cursor-pointer`}>
                <td className={`${listCell} font-mono text-[12px] text-stone-200 whitespace-nowrap`}>
                  {m.moNo || m.id.slice(0, 8)}{m.priority === "High" && <span className="ml-1.5 text-[10px] text-rose-400 font-medium align-middle">HIGH</span>}
                </td>
                <td className={listCell}><StatusPill status={m.status} /></td>
                <td className={`${listCell} text-stone-300 max-w-[260px] truncate`}>{m.skuLabel || m.outputItem?.name || "—"}</td>
                <td className={`${listNumCell} text-stone-300`}>{qtyFmt(m.qty)} {m.outputItem?.baseUom || ""}</td>
                <td className={listNumCell}>
                  {m.completedBase > 0 ? <span className="text-emerald-400">{qtyFmt(m.completedBase)} {m.outputItem?.baseUom || ""}</span> : <span className="text-stone-500">—</span>}
                </td>
                <td className={`${listCell} text-stone-400 whitespace-nowrap`}>{m.scheduledDate ? fmt.shortDate(m.scheduledDate) : "—"}</td>
                <td className={`${listCell} text-stone-400 whitespace-nowrap`}>{m.startedAt ? fmt.dateTime(m.startedAt) : "—"}</td>
                <td className={`${listCell} text-stone-400 whitespace-nowrap`}>{m.completedAt ? fmt.dateTime(m.completedAt) : "—"}</td>
                <td className={`${listCell} text-right w-10`}>
                  {m.completedBase > 0 && (
                    <a href={`/api/production/mos/${m.id}/report?download=1`} onClick={e => e.stopPropagation()} title="Download the order report (PDF)" aria-label={`Download the report for ${m.moNo ?? "this order"}`}
                      className="inline-flex items-center justify-center rounded-md p-1.5 text-stone-400 hover:text-white hover:bg-stone-800"><Download size={14} /></a>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </ListScroll>
    </ListPage>
  );
}

function ScheduleMoDrawer({ boms, items, salesOrders, onClose, onCreated }: { boms: any[]; items: any[]; salesOrders: any[]; onClose: () => void; onCreated: () => void }) {
  const [bomId, setBomId] = useState("");
  const [bom, setBom] = useState<any>(null);          // { outputItem, outputs:[{skuId, item, qty(unitContent)}] }
  // What the planner typed per output and the unit it was counted in (an index into that output's unit list).
  // The stored truth is PACKS, derived below, so costing and completion never see the unit.
  const [entry, setEntry] = useState<Record<string, { v: string; u: number }>>({});
  // What the user typed into "# of batches", or null while it is simply derived from the SKU quantities.
  // The SKU quantities are the truth: typing batches scales them, typing a SKU quantity clears this.
  const [batchTyped, setBatchTyped] = useState<string | null>(null);
  const [bomQuery, setBomQuery] = useState(""); const [bomOpen, setBomOpen] = useState(false);
  const [meta, setMeta] = useState<Record<string, string>>({ scheduledDate: localToday(), dueDate: "", priority: "Normal", notes: "", status: "Scheduled", salesOrderId: "" });
  const [saving, setSaving] = useState(false); const [err, setErr] = useState("");
  const setM = (k: string, v: string) => setMeta(p => ({ ...p, [k]: v }));

  async function onBom(id: string) {
    setBomId(id); setBom(null); setEntry({}); setBatchTyped(null);
    if (!id) return;
    const d = await fetch(`/api/inventory/boms/${id}`).then(r => r.json()).catch(() => null);
    if (d?.bom) setBom(d);
  }
  const baseUom = bom?.outputItem?.baseUom || "";
  // A BOM with no output packs (the shape the old Build console produced,
  // before it was removed) makes the item's BASE unit: one output, one base
  // unit each. Offered rather than refused, so every existing BOM can be
  // planned as an MO.
  const outs = (bom?.outputs ?? []).length ? bom.outputs
    : bom ? [{ skuId: null, qty: 1, item: { name: `${bom.outputItem?.name ?? "Output"} (${baseUom || "base unit"})` }, base: true }] : [];
  const skuRows: any[] = bom?.outputSkus ?? [];
  const unitsFor = (o: any) => outputUnitOptions(baseUom || null, { skuId: o.skuId, skuName: o.item?.name ?? null, unitContent: Number(o.qty) }, skuRows.find(s => s.id === o.skuId) ?? null);
  const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
  const packsOf = (o: any) => { const e = entry[String(o.skuId)]; return e ? (Number(e.v) || 0) * (unitsFor(o)[e.u]?.perPack ?? 1) : 0; };
  const packQty: Record<string, string> = Object.fromEntries(outs.map((o: any) => [String(o.skuId), String(r6(packsOf(o)))]));
  const baseTotal = useMemo(() => outs.reduce((s: number, o: any) => s + (Number(packQty[String(o.skuId)]) || 0) * Number(o.qty), 0), [outs, packQty]);

  // The BOM's batch (stored in the item's base unit; shown in the unit its author counted it in) and what the
  // SKU quantities add up to. Batches are DERIVED (fractions allowed); part batches and nothing-allocated only warn.
  const batchSizeBase = Number(bom?.batch?.baseSize ?? bom?.bom?.batchSize ?? 0);
  const batchUom: string = bom?.batch?.uom || baseUom;
  const lines = outs.map((o: any) => ({ qty: Number(packQty[String(o.skuId)]) || 0, unitContent: Number(o.qty) }));
  const derivedBatches = batchesFromOutputs(lines, batchSizeBase);
  const warnings = batchWarnings(lines, batchSizeBase);
  const expectedOut = batchFromBase(totalBase(lines), baseUom, batchUom);
  const batchesShown = batchTyped ?? (derivedBatches > 0 ? String(derivedBatches) : "");
  const bomMatches = useMemo(() => {
    const q = bomQuery.trim().toLowerCase();
    return boms.filter(b => b.status !== "Archived" && (!q || `${b.code ?? ""} ${b.name ?? ""} ${b.outputItemName ?? ""}`.toLowerCase().includes(q))).slice(0, 12);
  }, [boms, bomQuery]);
  const pickedBom = boms.find(b => b.id === bomId);
  function onSkuQty(key: string, v: string) { setBatchTyped(null); setEntry(p => ({ ...p, [key]: { v, u: p[key]?.u ?? 0 } })); }
  // Changing the unit keeps the same physical quantity: the number shown is re-expressed in the new unit.
  function onUnit(o: any, u: number) {
    const key = String(o.skuId), packs = packsOf(o), per = unitsFor(o)[u]?.perPack ?? 1;
    setEntry(p => ({ ...p, [key]: { u, v: packs > 0 ? String(r6(packs / per)) : (p[key]?.v ?? "") } }));
  }
  function onBatches(v: string) {
    setBatchTyped(v);
    const scaled = scaleOutputsToBatches(lines, Number(v.replace(",", ".")), batchSizeBase);
    if (scaled) setEntry(p => Object.fromEntries(outs.map((o: any, i: number) => {
      const key = String(o.skuId), u = p[key]?.u ?? 0;
      return [key, scaled[i] > 0 ? { u, v: String(r6(scaled[i] / (unitsFor(o)[u]?.perPack ?? 1))) } : (p[key] ?? { v: "", u: 0 })];
    })));
  }

  async function save() {
    if (!bomId || !bom) { setErr("Choose a BOM."); return; }
    const outputs = outs.map((o: any) => ({ skuId: o.skuId, qty: Number(packQty[String(o.skuId)]) || 0 })).filter((o: any) => o.qty > 0);
    if (!outputs.length) { setErr("Enter a quantity for at least one output pack."); return; }
    setSaving(true); setErr("");
    const r = await fetch(`/api/production/mos`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ bomId, outputItemId: bom.bom.outputItemId, outputs, ...meta }) });
    setSaving(false);
    if (!r.ok) { setErr((await r.json().catch(() => ({})))?.error || "Could not create MO."); return; }
    onCreated();
  }

  return (
    <Drawer title="Schedule a manufacturing order" onClose={onClose} footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Schedule MO" />}>
      <div className="space-y-6">
        <Section title="Order">
          <Field label="Recipe (BOM)" required hint="Search by BOM ID or name.">
            {pickedBom ? (
              <div className="flex items-center gap-3">
                <div className="flex-1 min-w-0 text-[13px] text-stone-100 truncate"><span className="font-mono text-sky-400 mr-2">{pickedBom.code || "—"}</span>{pickedBom.name}</div>
                <button type="button" onClick={() => onBom("")} className="text-[13px] font-semibold text-sky-400 hover:underline">Change</button>
              </div>
            ) : (
              <div className="relative">
                <input className={controlInset} value={bomQuery} autoComplete="off" placeholder="Type a BOM ID or name" aria-label="Recipe (BOM)"
                  onChange={e => { setBomQuery(e.target.value); setBomOpen(true); }} onFocus={() => setBomOpen(true)} onBlur={() => setTimeout(() => setBomOpen(false), 150)} />
                {bomOpen && (
                  <div className="absolute z-10 left-0 right-0 mt-1 max-h-64 overflow-auto rounded-lg border border-stone-700 bg-stone-900 shadow-lg">
                    {bomMatches.length === 0 && <div className="px-3 py-2 text-[12px] text-stone-500">No BOM matches.</div>}
                    {bomMatches.map(b => (
                      <button key={b.id} type="button" onMouseDown={e => e.preventDefault()} onClick={() => { setBomOpen(false); setBomQuery(""); onBom(b.id); }}
                        className="w-full text-left px-3 py-2 hover:bg-stone-800 flex items-baseline gap-2 min-w-0">
                        <span className="text-[12px] font-mono text-sky-400 flex-shrink-0">{b.code || "—"}</span>
                        <span className="text-[13px] text-stone-100 truncate">{b.name}</span>
                        {b.outputItemName && <span className="text-[11px] text-stone-500 truncate">{b.outputItemName}</span>}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </Field>

          {bom && (
            <>
              <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                <Field label="BOM batch type" hint="Always the potential output."><div className={`${controlInset} flex items-center opacity-70`}>Output</div></Field>
                <Field label="BOM batch size"><div className={`${controlInset} flex items-center opacity-70 tabular-nums`}>{qtyFmt(bom.batch?.size ?? batchSizeBase)} {batchUom}</div></Field>
                <Field label="# of batches" hint="Calculated from the quantities below. Type a number to scale them in proportion.">
                  <CalcInput className={`${controlInset} text-right tabular-nums`} value={batchesShown} onChange={onBatches} placeholder="0" aria-label="Number of batches" />
                </Field>
                <Field label="Expected output qty"><div className={`${controlInset} flex items-center opacity-70 tabular-nums`}>{qtyFmt(expectedOut)} {batchUom}</div></Field>
              </div>

              <Field label="Expected qty per output" hint="How much of each SKU to make, counted in the unit you plan in: its pack, a larger pack, or a weight or volume unit. The SKU quantities decide the number of batches.">
                {outs.length === 0 ? <p className="text-[12px] text-amber-400">This BOM has no output — set its output item first.</p> : (
                  <div className="rounded-lg border border-stone-800 divide-y divide-stone-800/60">
                    {outs.map((o: any) => {
                      const key = String(o.skuId), q = Number(packQty[key]) || 0, units = unitsFor(o), u = entry[key]?.u ?? 0;
                      return (
                        <div key={key} className="flex items-center gap-3 px-3 py-2 hover:bg-stone-950/40">
                          <div className="flex-1 min-w-0">
                            <div className="text-[13px] text-stone-100 truncate">{o.item?.name ?? "Pack"}</div>
                            <div className="text-[11px] text-stone-500">{o.base ? "no output packs on this BOM, produced in its base unit" : `${qtyFmt(o.qty)} ${baseUom} per pack`}{q > 0 ? ` · ${qtyFmt(q * Number(o.qty))} ${baseUom} in total` : ""}{q > 0 && u !== 0 && !o.base ? ` · ${qtyFmt(q)} packs` : ""}</div>
                          </div>
                          <div className="w-64 flex-shrink-0">
                            <QtyUnitField variant="cell" qtyWidth="w-20" qty={entry[key]?.v ?? ""} onQty={v => onSkuQty(key, v)} unit={String(u)} onUnit={x => onUnit(o, Number(x))} unitPlaceholder={null}
                              options={units.map((x, i) => ({ value: String(i), label: x.label }))} qtyLabel={`Quantity of ${o.item?.name ?? "pack"}`} unitLabel="Counted in" />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
                {warnings.includes("none-allocated") && <p className="text-[12px] text-amber-400 mt-1.5">Nothing is allocated yet. Enter a quantity for at least one SKU.</p>}
                {warnings.includes("part-batch") && <p className="text-[12px] text-amber-400 mt-1.5">This makes {qtyFmt(derivedBatches)} batches, not a whole number. Ingredients are planned in proportion.</p>}
                {baseTotal > 0 && <p className="text-[11px] text-stone-400 mt-1.5">Produces <span className="text-stone-200 font-medium">{qtyFmt(expectedOut)} {batchUom}</span> of {bom.outputItem?.name} in total. Ingredient cost is shared between the SKUs in proportion to these quantities; packaging is charged to its own SKU.</p>}
              </Field>
            </>
          )}
        </Section>

        <Section title="Schedule">
          <div className="grid grid-cols-2 gap-x-4 gap-y-4">
            <Field label="Priority">
              <SelectField inset value={meta.priority} onChange={e => setM("priority", e.target.value)}><option>Low</option><option>Normal</option><option>High</option></SelectField>
            </Field>
            <Field label="Status">
              <SelectField inset value={meta.status} onChange={e => setM("status", e.target.value)}><option>Draft</option><option>Scheduled</option></SelectField>
            </Field>
            <Field label="Scheduled date">
              <input type="date" className={controlInset} value={meta.scheduledDate} onChange={e => setM("scheduledDate", e.target.value)} />
            </Field>
            <Field label="Due date">
              <input type="date" className={controlInset} value={meta.dueDate} onChange={e => setM("dueDate", e.target.value)} />
            </Field>
            <Field label="For Sales Order" className="col-span-2" hint="Optional — links this MO to a customer order's Production Tracker">
              <SelectField inset value={meta.salesOrderId} onChange={e => setM("salesOrderId", e.target.value)}>
                <option value="">None</option>
                {salesOrders.map((o: any) => <option key={o.id} value={o.id}>{o.docNumber} — {o.partyLabel}</option>)}
              </SelectField>
            </Field>
            <Field label="Notes" className="col-span-2">
              <textarea className={`${controlInset} !h-auto py-2`} rows={2} value={meta.notes} onChange={e => setM("notes", e.target.value)} />
            </Field>
          </div>
        </Section>
        {err && <p className="text-[12px] text-rose-400">{err}</p>}
      </div>
      </Drawer>
  );
}

/* =========================================================================
 * Process MO — a guided drawer: Hub (ready to start / in progress) → one
 * order at a time → allocate each material's lots → complete. Mirrors the
 * Receiving console's "Receive stock" drilldown (hub of open POs → items →
 * lot capture → post) so the two production-facing guided flows in Supply
 * Chain feel like one system rather than two.
 * ======================================================================= */

type ProcessView = { v: "hub" } | { v: "order"; moId: string; run?: boolean } | { v: "lot"; moId: string; itemId: string };

function ProcessMoDrawer({ rows, onClose, onChanged }: { rows: any[]; onClose: () => void; onChanged: () => void }) {
  const [tab, setTab] = useState<"start" | "inprogress">("start");
  const [view, setView] = useState<ProcessView>({ v: "hub" });
  const [list, setList] = useState<any[]>(rows);
  const [notice, setNotice] = useState("");

  async function refresh() {
    const r = await fetch(`/api/production/mos`).then(x => x.json()).catch(() => null);
    if (Array.isArray(r)) setList(r);
  }

  const readyToStart = list.filter(m => ["Scheduled", "Released"].includes(m.status));
  const inProgress = list.filter(m => m.status === "InProgress");

  function openOrder(id: string) { setNotice(""); setView({ v: "order", moId: id }); }
  function backToHub() { setNotice(""); setView({ v: "hub" }); }

  return (
    <Drawer title="Process manufacturing order" onClose={onClose} wide pad={false}>
      {view.v === "hub" && (
        <ProcessHub readyToStart={readyToStart} inProgress={inProgress} tab={tab} setTab={setTab} notice={notice} onOpen={openOrder} />
      )}
      {view.v === "order" && (
        <OrderStep key={`${view.moId}:${view.run ? "run" : ""}`} moId={view.moId} startRun={!!view.run} onBack={backToHub}
          onOpenLot={(itemId) => setView({ v: "lot", moId: view.moId, itemId })}
          onProgressed={async (msg) => { await refresh(); onChanged(); setNotice(msg); }}
          onCompleted={async (msg) => { await refresh(); onChanged(); setNotice(msg); setView({ v: "hub" }); }}
        />
      )}
      {view.v === "lot" && (
        <LotStep moId={view.moId} itemId={view.itemId} onBack={() => setView({ v: "order", moId: view.moId })}
          onRun={() => setView({ v: "order", moId: view.moId, run: true })} />
      )}
    </Drawer>
  );
}

function ProcessHub({ readyToStart, inProgress, tab, setTab, notice, onOpen }: {
  readyToStart: any[]; inProgress: any[]; tab: "start" | "inprogress"; setTab: (t: "start" | "inprogress") => void;
  notice: string; onOpen: (id: string) => void;
}) {
  const list = tab === "start" ? readyToStart : inProgress;
  return (
    <>
      <div className="flex items-center gap-1 sticky top-0 z-10 bg-stone-900 px-5 pt-4 border-b border-stone-800">
        <TabButton active={tab === "start"} onClick={() => setTab("start")} label="Ready to start" count={readyToStart.length} />
        <TabButton active={tab === "inprogress"} onClick={() => setTab("inprogress")} label="In progress" count={inProgress.length} />
      </div>
      <div className="p-5">
        {notice && <div className="mb-4 text-[12.5px] text-emerald-300 bg-emerald-950/30 border border-emerald-900 rounded-lg px-3 py-2">{notice}</div>}
        {list.length === 0 && (
          <p className="text-[13px] text-stone-500 text-center py-10">
            {tab === "start" ? "Nothing is scheduled or released yet — plan one with Schedule MO." : "Nothing is in progress right now."}
          </p>
        )}
        <div className="grid grid-cols-2 gap-3">
          {list.map(m => (
            <button key={m.id} onClick={() => onOpen(m.id)}
              className="text-left rounded-lg border border-stone-800 bg-stone-900 hover:border-stone-700 hover:bg-stone-800/50 p-4 transition-colors">
              <div className="flex items-start justify-between gap-2 mb-2">
                <span className="text-[13.5px] font-semibold text-stone-100 truncate">{m.outputItem?.name || "Unknown item"}</span>
                <ChevronRight size={15} className="text-stone-600 shrink-0" />
              </div>
              <div className="flex items-center gap-1.5 text-[12px] text-stone-400 font-mono mb-1.5">
                <Workflow size={12} className="text-orange-500" /> {m.moNo || m.id.slice(0, 8)}
              </div>
              <div className="flex items-center justify-between text-[11.5px] gap-2">
                <span className="text-stone-500 truncate">{qtyFmt(m.qty)} {m.outputItem?.baseUom || ""}{m.scheduledDate ? ` · ${fmt.shortDate(m.scheduledDate)}` : ""}</span>
                <StatusPill status={m.status} />
              </div>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

function TabButton({ active, onClick, label, count }: { active: boolean; onClick: () => void; label: string; count: number }) {
  return (
    <button onClick={onClick}
      className={`px-3 py-2.5 text-[13px] font-medium border-b-2 -mb-px transition-colors ${active ? "border-emerald-500 text-stone-100" : "border-transparent text-stone-500 hover:text-stone-300"}`}>
      {label} {count > 0 && <span className={`ml-1 text-[11px] ${active ? "text-emerald-400" : "text-stone-600"}`}>({count})</span>}
    </button>
  );
}

/**
 * One order, one step at a time: the next lifecycle action is always the one
 * primary button in the footer — Release, then Start, then Complete once
 * every material has lots. Materials become clickable rows once the order is
 * In Progress, each opening its own LotStep, exactly as a receipt line opens
 * its own LotCapture in Receiving.
 */
function OrderStep({ moId, startRun = false, onBack, onOpenLot, onProgressed, onCompleted }: {
  moId: string; startRun?: boolean; onBack: () => void; onOpenLot: (itemId: string) => void;
  onProgressed: (msg: string) => void; onCompleted: (msg: string) => void;
}) {
  const [d, setD] = useState<any>(null);
  const [alloc, setAlloc] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [completing, setCompleting] = useState(false);
  const [tab, setTab] = useState<"input" | "output" | "ops">("input");
  // Captured actual output, in PACKS per mo_outputs row — pre-fills Complete production.
  const [produced, setProduced] = useState<Record<string, number>>({});
  const [openOut, setOpenOut] = useState<string | null>(null);
  const [pendingRun, setPendingRun] = useState(startRun);
  const [runFromAlloc, setRunFromAlloc] = useState(false);

  async function load() {
    const det = await fetch(`/api/production/mos/${moId}`).then(r => r.json()).catch(() => null);
    // Loaded from Draft onward so a card can show its lots read-only before
    // production starts; only In Progress may change them.
    // Set together, so nothing reacting to a fresh order (Save & complete a
    // run) can read the allocations from before the save.
    const al = det?.mo && !["Completed", "Cancelled"].includes(det.mo.status)
      ? await fetch(`/api/production/mos/${moId}/allocations`).then(r => r.json()).catch(() => null) : null;
    setD(det); setAlloc(al);
  }
  useEffect(() => { load(); }, [moId]);

  const mo = d?.mo;
  const lines: any[] = d?.materials?.lines ?? [];
  const stocked = lines.filter(l => l.tracked && l.required > 0);
  const unallocated = stocked.filter(l => !isCovered(l));
  const pending = !!mo?.completionPendingAt;
  const canComplete = mo?.status === "InProgress" && stocked.length > 0 && unallocated.length === 0 && !pending;
  useEffect(() => {
    if (!pendingRun || !d) return;
    setPendingRun(false);
    const why = runBlocker(d);
    if (why) { setErr(why); return; }
    setRunFromAlloc(true); setCompleting(true);
  }, [pendingRun, d]);

  async function transition(to: string, msg: string) {
    if (to === "InProgress") { const q = startPrompt(lines); if (q && !await askConfirm(q)) return; }
    setBusy(true); setErr("");
    const r = await fetch(`/api/production/mos/${moId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: to }) });
    setBusy(false);
    if (!r.ok) { setErr((await r.json().catch(() => ({})))?.error || "Failed."); return; }
    await load(); onProgressed(msg);
  }
  /** The planner accepts a proposed substitute: reserve its suggested lots. Nothing is applied without this click. */
  async function useSubstitute(itemId: string, subId: string) {
    const sub = alloc?.materials?.find((x: any) => x.itemId === itemId)?.substitutes?.find((x: any) => x.itemId === subId);
    if (!sub?.suggestion?.length) return;
    setBusy(true); setErr("");
    const r = await fetch(`/api/production/mos/${moId}/allocations`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ itemId: subId, picks: sub.suggestion.map((p: any) => ({ ...p, suggested: true })) }) });
    if (!r.ok) setErr((await r.json().catch(() => ({})))?.error || "Could not allocate the substitute.");
    setBusy(false); await load();
  }
  function onRunPosted(res: any) {
    setCompleting(false);
    if (!res?.pending) setProduced({});
    if (res?.pending) { onProgressed("This completion exceeds your org's approval threshold and has been submitted for approval — nothing has posted yet. See Approvals."); return; }
    if (res?.final) onCompleted(`Completed — ${res.runNo} posted.`);
    else { load(); onProgressed(`Partial completion ${res.runNo} posted — allocate the rest, or complete again.`); }
  }

  if (!d || !mo) return <div className="p-5"><p className="text-[13px] text-stone-500">Loading…</p></div>;

  return (
    <>
      {completing && <CompletionDrawer id={moId} d={d} alloc={alloc} produced={produced} useAllocated={runFromAlloc} onClose={() => { setCompleting(false); setRunFromAlloc(false); }} onDone={r => { setRunFromAlloc(false); onRunPosted(r); }} />}
      <div className="sticky top-0 z-10 bg-stone-900 px-5 pt-4 pb-3 border-b border-stone-800">
        <button onClick={onBack} className="flex items-center gap-1 text-[12px] text-stone-500 hover:text-stone-300 mb-2"><ChevronLeft size={13} /> All orders</button>
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-orange-500/15 flex items-center justify-center shrink-0"><Workflow size={15} className="text-orange-400" /></div>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold text-stone-100 truncate">{mo.moNo} · {d.outputItem?.name ?? ""}</div>
            <div className="text-[11.5px] text-stone-500">{qtyFmt(mo.qty)} {d.outputItem?.baseUom || ""}{mo.scheduledDate ? ` · scheduled ${fmt.shortDate(mo.scheduledDate)}` : ""}</div>
          </div>
          <StatusPill status={mo.status} />
        </div>
      </div>
      <div className="p-5 space-y-4">
        <StageNote status={mo.status} runs={(d.completions ?? []).length} />
        <PendingBanner mo={mo} />
        <RunList d={d} onChanged={async () => { await load(); onProgressed("Run voided."); }} />

        <MoTabs d={d} tab={tab} setTab={setTab} />
        {tab === "input" && <InputPanel d={d} alloc={alloc} busy={busy || pending} onOpen={onOpenLot} onUseSubstitute={useSubstitute} />}
        {tab === "output" && (openOut && (d.outputs ?? []).some((o: any) => o.id === openOut)
          ? <OutputPicker key={openOut} d={d} o={d.outputs.find((o: any) => o.id === openOut)} value={produced[openOut]} onBack={() => setOpenOut(null)}
              onSave={packs => { setProduced(p => { const n = { ...p }; if (packs == null) delete n[openOut]; else n[openOut] = packs; return n; }); setOpenOut(null); }} />
          : <OutputPanel d={d} produced={produced} editable={d.mo.status === "InProgress"} onOpen={setOpenOut} />)}
        {tab === "ops" && <OperationsPanel d={d} />}

        {err && <p className="text-[12px] text-rose-400">{err}</p>}
      </div>
      <div className="sticky bottom-0 z-10 bg-stone-900 border-t border-stone-800 px-5 py-3 flex items-center justify-end gap-2">
        {mo.status === "Scheduled" && (
          <button onClick={() => transition("Released", "Released for production.")} disabled={busy || pending} className="flex items-center gap-1.5 text-[13px] font-semibold bg-primary text-white rounded-lg px-3.5 py-2 hover:bg-primary-hover disabled:opacity-50">
            {busy ? <Loader size={14} className="animate-spin" /> : <ChevronRight size={14} />} Release for production
          </button>
        )}
        {mo.status === "Released" && (
          <button onClick={() => transition("InProgress", "Production started.")} disabled={busy} className="flex items-center gap-1.5 text-[13px] font-semibold bg-primary text-white rounded-lg px-3.5 py-2 hover:bg-primary-hover disabled:opacity-50">
            {busy ? <Loader size={14} className="animate-spin" /> : <PlayCircle size={14} />} Start production
          </button>
        )}
        {mo.status === "InProgress" && (
          <button onClick={() => { setRunFromAlloc(false); setCompleting(true); }} disabled={busy || !canComplete} title={canComplete ? "" : "Allocate lots for every material first"}
            className="flex items-center gap-1.5 text-[13px] font-semibold bg-primary text-white rounded-lg px-3.5 py-2 hover:bg-primary-hover disabled:opacity-50">
            <Check size={14} /> Complete production →
          </button>
        )}
      </div>
    </>
  );
}

/** Allocate one material's lots — a dedicated step, like Receiving's LotCapture. */
function LotStep({ moId, itemId, onBack, onRun }: { moId: string; itemId: string; onBack: () => void; onRun: () => void }) {
  const [d, setD] = useState<any>(null);
  const [alloc, setAlloc] = useState<any>(null);
  const [err, setErr] = useState("");

  async function load() {
    const [det, al] = await Promise.all([
      fetch(`/api/production/mos/${moId}`).then(r => r.json()).catch(() => null),
      fetch(`/api/production/mos/${moId}/allocations`).then(r => r.json()).catch(() => null),
    ]);
    setD(det); setAlloc(al);
  }
  useEffect(() => { load(); }, [moId, itemId]);

  const line = (d?.materials?.lines ?? []).find((l: any) => l.itemId === itemId);
  const m = (alloc?.materials ?? []).find((x: any) => x.itemId === itemId);
  // A material is made from ONE source: its main item or one substitute. The planner picks which here.
  const [pickedSrc, setPickedSrc] = useState<string | null>(null);
  const activeId: string = pickedSrc ?? m?.usingSubstitute ?? itemId;
  const src = activeId === itemId ? m : (m?.substitutes ?? []).find((x: any) => x.itemId === activeId);
  const srcLine = activeId === itemId || !line ? line : { ...line, name: src?.name ?? line.name, required: src?.planned ?? line.required, baseUom: src?.baseUom ?? line.baseUom };

  async function put(picks: LotPick[]) {
    setErr("");
    const r = await fetch(`/api/production/mos/${moId}/allocations`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ itemId: activeId, picks }) });
    if (!r.ok) { setErr((await r.json().catch(() => ({})))?.error || "Could not allocate."); return false; }
    return true;
  }
  async function save(picks: LotPick[]) { const ok = await put(picks); if (ok) onBack(); return ok; }
  async function saveAndRun(picks: LotPick[]) { const ok = await put(picks); if (ok) onRun(); return ok; }

  return (
    <>
      <div className="sticky top-0 z-10 bg-stone-900 px-5 pt-4 pb-3 border-b border-stone-800">
        <button onClick={onBack} className="flex items-center gap-1 text-[12px] text-stone-500 hover:text-stone-300 mb-2"><ChevronLeft size={13} /> Inputs</button>
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-orange-500/15 flex items-center justify-center shrink-0"><Package size={15} className="text-orange-400" /></div>
          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-stone-100 truncate">{line?.name ?? "Material"}</div>
            <div className="text-[11.5px] text-stone-500">Needs {line ? qtyFmt(line.required) : "—"} {line?.baseUom || ""}</div>
          </div>
        </div>
      </div>
      <div className="p-5">
        {d?.mo?.completionPendingAt && <div className="mb-3"><PendingBanner mo={d.mo} /></div>}
        {!d || !alloc ? <p className="text-[13px] text-stone-500">Loading…</p> : !m ? (
          <p className="text-[13px] text-rose-400">{err || "This material isn't part of the order."}</p>
        ) : (
          <>
            {(m.substitutes ?? []).length > 0 && (
              <div className="flex flex-wrap items-center gap-2 mb-3">
                <span className="text-[12px] text-stone-500">Source:</span>
                {[{ id: itemId, label: `${line?.name ?? "Main item"} (main)` }, ...m.substitutes.map((x: any) => ({ id: x.itemId, label: `${x.name} (substitute ${x.order})` }))].map((o: any) => (
                  <button key={o.id} type="button" onClick={() => setPickedSrc(o.id)} className={`text-[12px] font-semibold rounded-lg border px-2.5 py-1 ${o.id === activeId ? "border-sky-700 text-sky-300 bg-sky-500/10" : "border-stone-700 text-stone-400 hover:border-stone-500"}`}>{o.label}</button>
                ))}
                <span className="text-[11px] text-stone-500">A material uses one source, never a mix.</span>
              </div>
            )}
            {(src?.refused ?? []).length > 0 && <p className="text-[12px] text-amber-400 mb-2">{src.refused.length} lot{src.refused.length === 1 ? "" : "s"} not offered: {src.refused[0].message}</p>}
            <LotPicker key={activeId} line={srcLine} m={src ?? m} editable={d?.mo?.status === "InProgress"} locked={!!d?.mo?.completionPendingAt} onSave={save} onSaveAndRun={saveAndRun} />
          </>
        )}
        {err && <p className="text-[12px] text-rose-400 mt-2">{err}</p>}
      </div>
    </>
  );
}

/* =========================================================================
 * Detail drawer (row click) — unchanged behaviour: status transitions, void,
 * delete, and the same inline allocate-and-complete flow, for anything the
 * guided Process MO drawer above doesn't cover on its own happy path.
 * ======================================================================= */

function MoDrawer({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: () => void }) {
  const [d, setD] = useState<any>(null);
  const [alloc, setAlloc] = useState<any>(null);
  const [openItem, setOpenItem] = useState<string | null>(null);
  const [pendingRun, setPendingRun] = useState(false);
  const [runFromAlloc, setRunFromAlloc] = useState(false);
  const [tab, setTab] = useState<"input" | "output" | "ops">("input");
  // Captured actual output, in PACKS per mo_outputs row — pre-fills Complete production.
  const [produced, setProduced] = useState<Record<string, number>>({});
  const [openOut, setOpenOut] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState(""); const [info, setInfo] = useState("");
  const [completing, setCompleting] = useState(false);
  async function load() {
    const det = await fetch(`/api/production/mos/${id}`).then(r => r.json()).catch(() => null);
    // Lots are shown from Draft onward (read-only until In Progress), so the
    // floor can see what it will pick from before it starts.
    // Set together, so nothing reacting to a fresh order (Save & complete a
    // run) can read the allocations from before the save.
    const al = det?.mo && !["Completed", "Cancelled"].includes(det.mo.status)
      ? await fetch(`/api/production/mos/${id}/allocations`).then(r => r.json()).catch(() => null) : null;
    setD(det); setAlloc(al);
  }
  useEffect(() => { load(); }, [id]);

  const mo = d?.mo;
  const NEXT: Record<string, { to: string; label: string }[]> = {
    Draft: [{ to: "Scheduled", label: "Schedule" }, { to: "Cancelled", label: "Cancel" }],
    Scheduled: [{ to: "Released", label: "Release" }, { to: "Cancelled", label: "Cancel" }],
    Released: [{ to: "InProgress", label: "Start production" }, { to: "Cancelled", label: "Cancel" }],
    InProgress: [{ to: "Released", label: "Back to released" }, { to: "Cancelled", label: "Cancel" }],
    Completed: [], Cancelled: [{ to: "Draft", label: "Reopen" }],
  };
  const lines: any[] = d?.materials?.lines ?? [];
  const stocked = lines.filter(l => l.tracked && l.required > 0);
  const unallocated = stocked.filter(l => !isCovered(l));
  const canComplete = mo?.status === "InProgress" && unallocated.length === 0;
  const pending = !!mo?.completionPendingAt;
  const hasRuns = (d?.completions ?? []).length > 0;
  // "Save & complete a run" — wait for the reload, then open completion with
  // exactly what was just allocated (or say what is still missing).
  useEffect(() => {
    if (!pendingRun || !d) return;
    setPendingRun(false);
    const why = runBlocker(d);
    if (why) { setErr(why); return; }
    setRunFromAlloc(true); setCompleting(true);
  }, [pendingRun, d]);

  async function transition(to: string) {
    if (to === "Cancelled") { const q = cancelPrompt(d, lines); if (q && !await askConfirm(q)) return; }
    if (to === "InProgress") { const q = startPrompt(lines); if (q && !await askConfirm(q)) return; }
    setBusy(true); setErr("");
    const r = await fetch(`/api/production/mos/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ status: to }) });
    setBusy(false);
    if (!r.ok) { setErr((await r.json().catch(() => ({})))?.error || "Failed."); return; }
    load(); onChanged();
  }
  function onCompleted(res: any) {
    setCompleting(false);
    if (!res?.pending) setProduced({});
    if (res?.pending) setInfo("This completion exceeds your org's approval threshold and has been submitted for approval — nothing has posted yet. See Approvals.");
    else setInfo(res?.final ? `Completed — ${res.runNo} posted.` : `Partial completion ${res.runNo} posted. The order stays in progress.`);
    load(); onChanged();
  }
  async function del() {
    if (!await askConfirm("Delete this MO?")) return;
    const r = await fetch(`/api/production/mos/${id}`, { method: "DELETE" });
    if (!r.ok) { setErr((await r.json().catch(() => ({})))?.error || "Could not delete."); return; }
    onChanged(); onClose();
  }
  /**
   * Void the run this MO was completed by — reverses the consumed/produced
   * lots and their GL entry, then reopens the order In Progress with nothing
   * re-allocated (the same behaviour the standalone Build console used to
   * expose; that console is gone, so this is the only way to undo a
   * completion now). Reuses the DELETE route unchanged — voidProductionRun
   * doesn't care whether the run came from a build or an MO completion.
   */
  /** Save one material's allocation. */
  async function saveAlloc(itemId: string, picks: LotPick[]) {
    setErr("");
    const r = await fetch(`/api/production/mos/${id}/allocations`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ itemId, picks }) });
    if (!r.ok) { setErr((await r.json().catch(() => ({})))?.error || "Could not allocate."); return false; }
    await load(); return true;
  }
  /** The planner accepts a proposed substitute: reserve its suggested lots. */
  async function useSubstitute(itemId: string, subId: string) {
    const sub = alloc?.materials?.find((x: any) => x.itemId === itemId)?.substitutes?.find((x: any) => x.itemId === subId);
    if (sub?.suggestion?.length) await saveAlloc(subId, sub.suggestion.map((p: any) => ({ ...p, suggested: true })));
  }

  const footer = mo && (
    <div className="flex flex-wrap items-center gap-2">
      {mo.status !== "Completed" && !mo.productionRunId && (
        <button onClick={del} className="p-1.5 rounded hover:bg-stone-800 text-stone-500 hover:text-rose-400" title="Delete MO"><Trash2 size={14} /></button>
      )}
      <a href={`/api/production/mos/${id}/report`} target="_blank" rel="noopener noreferrer" title="Open the order report as a PDF"
        className="flex items-center gap-1.5 text-[12px] font-medium text-stone-300 hover:text-white rounded-lg px-2 py-1.5 hover:bg-stone-800"><FileText size={14} /> Report</a>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {(NEXT[mo.status] ?? []).filter(t => !(mo.status === "Cancelled" && hasRuns)).map(t => (
          <button key={t.to} onClick={() => transition(t.to)} disabled={busy || (pending && ["Cancelled", "Released"].includes(t.to))} className="text-[12px] font-medium text-stone-200 bg-stone-800 hover:bg-stone-700 rounded-lg px-3 py-1.5 disabled:opacity-50">{t.label}</button>
        ))}
        {mo.status === "InProgress" && (
          <button onClick={() => { setRunFromAlloc(false); setCompleting(true); }} disabled={busy || !canComplete || pending} title={canComplete ? "" : "Allocate lots for every material first"}
            className="flex items-center gap-1.5 text-[12px] font-semibold bg-primary text-white rounded-lg px-3.5 py-1.5 hover:bg-primary-hover disabled:opacity-50">
            {busy ? <Loader size={13} className="animate-spin" /> : <Check size={13} />} Complete…
          </button>
        )}
      </div>
    </div>
  );

  return (
    <>
    {completing && d && <CompletionDrawer id={id} d={d} alloc={alloc} produced={produced} useAllocated={runFromAlloc} onClose={() => { setCompleting(false); setRunFromAlloc(false); }} onDone={r => { setRunFromAlloc(false); onCompleted(r); }} />}
    <Drawer title={mo ? `${mo.moNo} · ${d.outputItem?.name ?? ""}` : "Manufacturing order"} onClose={onClose} size="xl" footer={footer}>
      {!d ? <p className="text-[13px] text-stone-500">Loading…</p> : (
        <div className="space-y-4">
          <div className="flex items-center gap-2 text-[12px] text-stone-400">
            <StatusPill status={mo.status} />
            <span>{qtyFmt(mo.qty)} {d.outputItem?.baseUom || ""}</span>
            {mo.scheduledDate && <span>· scheduled {mo.scheduledDate}</span>}
            {mo.priority === "High" && <span className="text-rose-400">· HIGH</span>}
          </div>

          <StageNote status={mo.status} runs={(d.completions ?? []).length} />
          <PendingBanner mo={mo} />
          <RunList d={d} onChanged={async () => { await load(); onChanged(); }} />

          <SchedulePanel mo={mo} onSaved={() => { load(); onChanged(); }} />

          <MoTabs d={d} tab={tab} setTab={setTab} />

          {tab === "input" && (openItem && lines.some((l: any) => l.itemId === openItem) && alloc?.materials?.some((x: any) => x.itemId === openItem)
            ? <LotPicker key={openItem} line={lines.find((l: any) => l.itemId === openItem)} m={alloc.materials.find((x: any) => x.itemId === openItem)}
                editable={mo.status === "InProgress"} locked={pending} onBack={() => setOpenItem(null)}
                onSave={async picks => { const ok = await saveAlloc(openItem, picks); if (ok) setOpenItem(null); return ok; }}
                onSaveAndRun={async picks => { const ok = await saveAlloc(openItem, picks); if (ok) { setOpenItem(null); setPendingRun(true); } return ok; }} />
            : <InputPanel d={d} alloc={alloc} busy={busy || pending} onOpen={setOpenItem} onUseSubstitute={useSubstitute} />)}

          {tab === "output" && (openOut && (d.outputs ?? []).some((o: any) => o.id === openOut)
          ? <OutputPicker key={openOut} d={d} o={d.outputs.find((o: any) => o.id === openOut)} value={produced[openOut]} onBack={() => setOpenOut(null)}
              onSave={packs => { setProduced(p => { const n = { ...p }; if (packs == null) delete n[openOut]; else n[openOut] = packs; return n; }); setOpenOut(null); }} />
          : <OutputPanel d={d} produced={produced} editable={d.mo.status === "InProgress"} onOpen={setOpenOut} />)}

          {tab === "ops" && <OperationsPanel d={d} />}

          {mo.notes && <div className="text-[12px] text-stone-400"><span className="text-stone-500">Notes: </span>{mo.notes}</div>}
          {err && <p className="text-[12px] text-rose-400">{err}</p>}
          {info && <p className="text-[12px] text-amber-400 bg-amber-950/30 border border-amber-900 rounded-lg px-3 py-2">{info}</p>}
        </div>
      )}
    </Drawer>
    </>
  );
}

/**
 * One completion run. Everything defaults to "the rest of the order, with
 * everything allocated", so a single-run order is one click; a partial run
 * changes the good packs and the lots used. The preview is the server's own
 * costing of exactly this input, so what is confirmed is what posts.
 */
function CompletionDrawer({ id, d, alloc, produced = {}, useAllocated = false, onClose, onDone }: { id: string; d: any; alloc: any; produced?: Record<string, number>; useAllocated?: boolean; onClose: () => void; onDone: (res: any) => void }) {
  const baseUom = d.outputItem?.baseUom || "";
  const [date, setDate] = useState(localToday());
  const [good, setGood] = useState<Record<string, string>>(() => Object.fromEntries((d.outputs ?? []).map((o: any) => [o.skuId, String(produced[o.id] ?? o.remainingQty ?? o.qty)])));
  const [rejected, setRejected] = useState("");
  const [rejectReason, setRejectReason] = useState("");
  const [rejectNote, setRejectNote] = useState("");
  // Final unless this run leaves packs unmade — or the user says otherwise.
  const [finalSet, setFinalSet] = useState<boolean | null>(null);
  const autoFinal = (d.outputs ?? []).every((o: any) => (Number(good[o.skuId]) || 0) + 1e-6 >= Number(o.remainingQty ?? o.qty));
  const final = finalSet ?? autoFinal;
  const [hours, setHours] = useState<Record<string, string>>({});
  // From "Save & complete a run": the lots just saved ARE this run's usage,
  // so start from every allocated quantity instead of the server's pro-rata
  // share. Otherwise the server's default (everything on a final run, this
  // run's share on a partial one).
  const [use, setUse] = useState<Record<string, string>>(() => useAllocated
    ? Object.fromEntries((alloc?.materials ?? []).flatMap((m: any) => (m.lots ?? []).filter((l: any) => l.mine > 0).map((l: any) => [l.lotId, String(l.mine)])))
    : {});       // lotId -> qty
  const [touchedUse, setTouchedUse] = useState(useAllocated);
  const [pv, setPv] = useState<any>(null);
  const [saving, setSaving] = useState(false); const [err, setErr] = useState<string | null>(null);

  const allocated: { itemId: string; lotId: string; lotNo: string; mine: number; name: string }[] = (alloc?.materials ?? []).flatMap((m: any) =>
    (m.lots ?? []).filter((l: any) => l.mine > 0).map((l: any) => ({ itemId: m.itemId, lotId: l.lotId, lotNo: l.lotNo, mine: l.mine, name: (d.materials?.lines ?? []).find((x: any) => x.itemId === m.itemId)?.name ?? "" })));

  // Warn only: none of these blocks posting.
  const warnings: string[] = [];
  if (final) {
    for (const l of (d.materials?.lines ?? []).filter((x: any) => x.tracked && x.required > 0 && !x.substitute)) {
      const used = allocated.filter(a => a.itemId === l.itemId).reduce((s, a) => s + (Number(use[a.lotId]) || 0), 0);
      if (Math.abs(used - l.required) > 1e-6) warnings.push(`${l.name}: using ${qtyFmt(used)} ${l.baseUom || ""} of ${qtyFmt(l.required)} ${l.baseUom || ""} planned`);
    }
  }
  for (const o of d.outputs ?? []) {
    const g = Number(good[o.skuId]) || 0, rem = Number(o.remainingQty ?? o.qty);
    if (g > rem + 1e-6) warnings.push(`Over-production: ${qtyFmt(g)} packs vs ${qtyFmt(rem)} remaining${o.skuName ? ` (${o.skuName})` : ""}`);
  }
  if (date > localToday()) warnings.push(`The completion date ${fmt.shortDate(date)} is in the future.`);

  const body = () => ({
    date,
    outputs: (d.outputs ?? []).map((o: any) => ({ skuId: o.skuId, goodPacks: Number(good[o.skuId]) || 0 })),
    rejectedBase: Number(rejected) || 0,
    ...(Number(rejected) > 0 ? { rejectReason: rejectReason || null, rejectNote: rejectNote || null } : {}),
    final,
    ...(Object.keys(hours).length ? { hours: Object.entries(hours).map(([operationId, h]) => ({ operationId, hours: Number(h) || 0 })) } : {}),
    // Untouched: the server's default — everything on a final run, this run's share on a partial one.
    ...(touchedUse ? { consume: allocated.map(a => ({ itemId: a.itemId, lotId: a.lotId, qty: Number(use[a.lotId]) || 0 })) } : {}),
  });

  // Live preview, debounced.
  useEffect(() => {
    const h = setTimeout(async () => {
      const r = await fetch(`/api/production/mos/${id}/complete?preview=1`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body()) });
      const res = await r.json().catch(() => ({}));
      if (!r.ok) { setPv(null); setErr(res?.error || "Can't preview this."); return; }
      setErr(null); setPv(res);
      if (!touchedUse) setUse(Object.fromEntries((res.consume ?? []).map((c: any) => [c.lotId, String(c.qty)])));
      if (!Object.keys(hours).length) { /* keep defaults visible below */ }
    }, 350);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [date, JSON.stringify(good), rejected, final, JSON.stringify(hours), JSON.stringify(touchedUse ? use : {})]);

  async function post() {
    setSaving(true); setErr(null);
    const r = await fetch(`/api/production/mos/${id}/complete`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body()) });
    const res = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) { setErr(res?.error || "Could not complete."); return; }
    onDone(res);
  }

  return (
    <Drawer title={`Complete ${d.mo.moNo ?? "order"}`} subtitle="One completion posts one entry. Leave the order open for a partial run." onClose={onClose} size="xl" elevated
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={post} saveLabel={final ? "Post and complete the order" : "Post partial completion"} err={err} saveDisabled={!pv} />}>
      <div className="space-y-5">
        {warnings.length > 0 && (
          <div className="rounded-lg border border-amber-900 bg-amber-950/30 px-3 py-2 text-[12px] text-amber-400">
            <div className="font-semibold mb-1">Check before posting (you can still post)</div>
            <ul className="list-disc pl-4 space-y-0.5">{warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
          </div>
        )}
        <div className="grid grid-cols-2 gap-4">
          <Field label="Completion date"><input type="date" className={controlInset} value={date} onChange={e => setDate(e.target.value)} /></Field>
          <Field label={`Rejected (${baseUom || "base units"})`} hint="Product that came out unusable in this run.">
            <input type="number" min="0" step="any" className={controlInset} value={rejected} onChange={e => setRejected(e.target.value)} placeholder="0" />
          </Field>
        </div>
        {Number(rejected) > 0 && (
          <div className="grid grid-cols-2 gap-4">
            <Field label="Why was it rejected?" required>
              <SelectField inset value={rejectReason} onChange={e => setRejectReason(e.target.value)}>
                <option value="">Choose a reason…</option>
                {SCRAP_REASONS.map(r => <option key={r.code} value={r.code}>{r.label}</option>)}
              </SelectField>
            </Field>
            <Field label="Detail"><input className={controlInset} value={rejectNote} onChange={e => setRejectNote(e.target.value)} placeholder="Optional" /></Field>
          </div>
        )}

        <Section title="Good output this run">
          <div className="rounded-lg border border-stone-800 overflow-hidden">
            <table className="w-full text-[12px]">
              <thead><tr className="border-b border-stone-800"><th className={th}>Pack</th><th className={`${th} text-right`}>Remaining</th><th className={`${th} text-right w-32`}>Good packs</th></tr></thead>
              <tbody>
                {(d.outputs ?? []).map((o: any) => (
                  <tr key={o.skuId} className="border-b border-stone-800/50">
                    <td className="px-3 py-1.5 text-stone-200">{o.skuName || (o.skuId ? "Pack" : `Base unit (${baseUom || "units"})`)}</td>
                    <td className="px-3 py-1.5 text-right text-stone-400 tabular-nums">{qtyFmt(o.remainingQty)}</td>
                    <td className="px-3 py-1"><input type="number" min="0" step="any" className={`${cell} text-right tabular-nums`} value={good[o.skuId] ?? ""} onChange={e => setGood(g => ({ ...g, [o.skuId]: e.target.value }))} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        <Section title="Lots used this run" desc={final ? "A final run uses everything allocated unless you change it; what's left over goes back to stock." : "Defaults to this run's share of what's allocated."}>
          <div className="rounded-lg border border-stone-800 overflow-hidden">
            <table className="w-full text-[12px]">
              <thead><tr className="border-b border-stone-800"><th className={th}>Material</th><th className={th}>Lot</th><th className={`${th} text-right`}>Allocated</th><th className={`${th} text-right w-32`}>Use</th></tr></thead>
              <tbody>
                {allocated.length === 0 && <tr><td colSpan={4} className="px-3 py-3 text-center text-stone-500">Nothing allocated.</td></tr>}
                {allocated.map(a => (
                  <tr key={a.lotId} className="border-b border-stone-800/50">
                    <td className="px-3 py-1.5 text-stone-200">{a.name}</td>
                    <td className="px-3 py-1.5 font-mono text-[12px] text-stone-400">{a.lotNo || "—"}</td>
                    <td className="px-3 py-1.5 text-right text-stone-400 tabular-nums">{qtyFmt(a.mine)}</td>
                    <td className="px-3 py-1"><input type="number" min="0" step="any" className={`${cell} text-right tabular-nums`} value={use[a.lotId] ?? ""}
                      onChange={e => { setTouchedUse(true); setUse(u => ({ ...u, [a.lotId]: e.target.value })); }} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>

        {(pv?.operations ?? []).length > 0 && (
          <Section title="Hours this run" desc="Defaults to the planned hours in proportion to what this run made.">
            <div className="rounded-lg border border-stone-800 overflow-hidden">
              <table className="w-full text-[12px]">
                <thead><tr className="border-b border-stone-800"><th className={th}>Operation</th><th className={`${th} text-right w-32`}>Hours</th><th className={`${th} text-right`}>Labour</th><th className={`${th} text-right`}>Overhead</th></tr></thead>
                <tbody>
                  {pv.operations.map((o: any) => (
                    <tr key={o.id} className="border-b border-stone-800/50">
                      <td className="px-3 py-1.5 text-stone-200">{o.name}</td>
                      <td className="px-3 py-1"><input type="number" min="0" step="any" className={`${cell} text-right tabular-nums`} value={hours[o.id] ?? String(o.hours)} onChange={e => setHours(h => ({ ...h, [o.id]: e.target.value }))} /></td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-stone-300">{fmt.num2(o.labour)}</td>
                      <td className="px-3 py-1.5 text-right tabular-nums text-stone-300">{fmt.num2(o.overhead)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Section>
        )}

        <label className="flex items-start gap-2.5 rounded-lg border border-stone-700 px-3 py-2.5 cursor-pointer">
          <input type="checkbox" checked={final} onChange={e => setFinalSet(e.target.checked)} className="accent-emerald-600 mt-0.5" />
          <div>
            <div className="text-[13px] font-medium text-stone-200">This is the last run — complete the order</div>
            <p className="text-[12px] text-stone-400">Anything still allocated and not used goes back to stock. Untick to leave the order in progress for another run.</p>
          </div>
        </label>

        {pv && (
          <Section title="What will post">
            <div className="rounded-lg border border-stone-800 divide-y divide-stone-800/60 text-[12px]">
              {[["Materials", pv.materials], ["Labour", pv.labour], ["Overhead", pv.overhead]].map(([k, v]) => (
                <div key={k as string} className="flex justify-between px-3 py-1.5"><span className="text-stone-400">{k}</span><span className="tabular-nums text-stone-200">{fmt.num2(v as number)}</span></div>
              ))}
              {(pv.outputs ?? []).map((o: any) => (
                <div key={o.skuId} className="flex justify-between px-3 py-1.5">
                  <span className="text-stone-400">Into stock · {(d.outputs ?? []).find((x: any) => (x.skuId ?? "") === o.skuId)?.skuName ?? (o.skuId ? "pack" : "base unit")} · {qtyFmt(o.baseQty)} {baseUom} at {fmt.num2(o.unitCost)}</span>
                  <span className="tabular-nums text-emerald-400">{fmt.num2(o.amount)}</span>
                </div>
              ))}
              {pv.scrap > 0 && <div className="flex justify-between px-3 py-1.5"><span className="text-stone-400">Scrap &amp; yield loss · {qtyFmt(pv.abnormalBase)} {baseUom} beyond expected yield</span><span className="tabular-nums text-rose-400">{fmt.num2(pv.scrap)}</span></div>}
              {pv.normalLossBase > 0 && <div className="px-3 py-1.5 text-stone-500">{qtyFmt(pv.normalLossBase)} {baseUom} rejected within the expected yield — absorbed into the product's cost.</div>}
              <div className="flex justify-between px-3 py-1.5 font-semibold"><span className="text-stone-300">Total</span><span className="tabular-nums text-stone-100">{fmt.num2(pv.total)}</span></div>
            </div>
          </Section>
        )}
      </div>
    </Drawer>
  );
}

/** What this stage means for stock and the books — said once, where the user is. */
function cancelPrompt(d: any, lines: any[]): string | null {
  const runs = (d?.completions ?? []).length;
  if (d?.mo?.status !== "InProgress" && !lines.some(l => isCovered(l))) return null;
  return `Cancel this order? Its allocated lots are released back to stock.${runs > 0 ? ` ${runs} completion run${runs === 1 ? "" : "s"} stay posted: their stock and entries are real.` : ""}`;
}

function startPrompt(lines: any[]): string | null {
  const short = lines.filter(l => l.tracked && (l.ok === false || l.short > 0));
  if (!short.length) return null;
  return `${short.length} material${short.length === 1 ? " is" : "s are"} short: ${short.map(l => l.name).join(", ")}. Start anyway? You will need stock before you can complete.`;
}

const PENDING_TEXT ="A completion is waiting for approval. Lots, cancel and a second completion are locked until it is approved or rejected.";

function PendingBanner({ mo }: { mo: any }) {
  if (!mo?.completionPendingAt) return null;
  return <p className="text-[12px] text-amber-400 bg-amber-950/30 border border-amber-900 rounded-lg px-3 py-2">{PENDING_TEXT}</p>;
}

/** Posted completion runs, each with its own Void — returns the consumed lots and removes that run's output. */
function RunList({ d, onChanged }: { d: any; onChanged: () => void | Promise<void> }) {
  const runs: any[] = d?.completions ?? [];
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const status = d?.mo?.status;
  if (!runs.length || !["InProgress", "Completed"].includes(status)) return null;
  async function voidRun(run: any) {
    if (!await askConfirm(`Void ${run.runNo ?? "this run"}? This returns the consumed lots and removes the output.`)) return;
    setBusyId(run.id); setErr("");
    const r = await fetch(`/api/inventory/production/${run.id}`, { method: "DELETE" });
    setBusyId(null);
    if (!r.ok) { setErr((await r.json().catch(() => ({})))?.error || "Could not void the run."); return; }
    await onChanged();
  }
  return (
    <div className="rounded-lg border border-stone-800">
      <div className="px-3 py-1.5 text-[10px] uppercase tracking-wide text-stone-500 border-b border-stone-800">Completion runs</div>
      {runs.map(run => (
        <div key={run.id} className="flex items-center justify-between gap-2 px-3 py-1.5 text-[12px] border-b border-stone-800/50 last:border-b-0">
          <span className="text-stone-300"><span className="font-mono">{run.runNo ?? "Run"}</span> · {run.date ? fmt.shortDate(run.date) : "—"} · {qtyFmt(run.goodQty)} good</span>
          <button type="button" onClick={() => voidRun(run)} disabled={busyId !== null} className="text-[12px] font-medium text-stone-400 hover:text-rose-400 disabled:opacity-50">
            {busyId === run.id ? "Voiding…" : "Void"}
          </button>
        </div>
      ))}
      {err && <p className="px-3 py-1.5 text-[12px] text-rose-400">{err}</p>}
    </div>
  );
}

function StageNote({ status, runs = 0 }: { status: string; runs?: number }) {
  const text: Record<string, string> = {
    Draft: "Draft — nothing is planned or reserved yet.",
    Scheduled: "Scheduled — the output shows as expected stock. No accounting entry.",
    Released: "Released — ready for the floor. Start production to allocate lots. No accounting entry.",
    InProgress: "In progress — pick the lots of each material. Allocated lots are reserved for this order and can't be used elsewhere. No accounting entry until you complete it.",
    Completed: "Completed — the allocated lots were consumed and the output produced; the ledger entry is posted.",
    Cancelled: runs > 0
      ? `Cancelled — allocated lots were released back to stock. ${runs} completion run${runs === 1 ? "" : "s"} remain posted: their stock and entries are real.`
      : "Cancelled — anything allocated was released back to stock.",
  };
  return <p className="text-[12px] text-stone-400 rounded-lg border border-stone-800 px-3 py-2">{text[status] ?? status}</p>;
}

function MaterialStatus({ l, inProgress }: { l: any; inProgress: boolean }) {
  if (!l.tracked) return <span className="text-stone-500">not stocked</span>;
  if (!inProgress) return l.ok
    ? <span className="text-emerald-400 inline-flex items-center gap-1"><CircleDot size={11} /> OK</span>
    : <span className="text-rose-400 inline-flex items-center gap-1"><AlertTriangle size={11} /> short {qtyFmt(l.short)}</span>;
  if (l.coverage === "none") return <span className="text-amber-400">allocate lots</span>;
  if (l.coverage === "partial") return <span className="text-amber-400">{qtyFmt(l.required - l.allocated)} less than planned</span>;
  if (l.coverage === "over") return <span className="text-sky-400">{qtyFmt(l.allocated - l.required)} more than planned</span>;
  return <span className="text-emerald-400 inline-flex items-center gap-1"><Check size={11} /> allocated</span>;
}

/* =========================================================================
 * Order tabs — Input / Output / Operations. Shared by the guided Process MO
 * drawer and the row-click detail drawer, so the two can't drift into
 * showing an order differently.
 * ======================================================================= */

type MoTab = "input" | "output" | "ops";

function MoTabs({ d, tab, setTab }: { d: any; tab: MoTab; setTab: (t: MoTab) => void }) {
  const tabs: [MoTab, string, number][] = [
    ["input", "Input", (d?.materials?.lines ?? []).length],
    ["output", "Output", (d?.outputs ?? []).length],
    ...((d?.operations ?? []).length ? [["ops", "Operations", d.operations.length] as [MoTab, string, number]] : []),
  ];
  return (
    <div role="tablist" className="flex items-center gap-1 border-b border-stone-800">
      {tabs.map(([k, label, n]) => (
        <TabButton key={k} active={tab === k} onClick={() => setTab(k)} label={label} count={n} />
      ))}
    </div>
  );
}

/** Input: one card per material. A card opens that material's lots. */
function InputPanel({ d, alloc, busy, onOpen, onUseSubstitute }: {
  d: any; alloc: any; busy: boolean; onOpen: (itemId: string) => void;
  /** Accept the proposed substitute for a material: reserves its suggested lots. */
  onUseSubstitute?: (itemId: string, subId: string) => void;
}) {
  const mo = d.mo;
  const lines: any[] = d?.materials?.lines ?? [];
  const stocked = lines.filter(l => l.tracked && l.required > 0);
  const unallocated = stocked.filter(l => !isCovered(l));
  const inProgress = mo.status === "InProgress";
  return (
    <div className="space-y-4">
      {inProgress && stocked.length > 0 && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-stone-800 bg-stone-900/40 px-3 py-2">
          <span className="text-[12px] text-stone-400">
            {unallocated.length ? `${unallocated.length} of ${stocked.length} material${stocked.length === 1 ? "" : "s"} still need lots — open one to pick its lots.` : "Every material has lots allocated — ready to complete."}
          </span>
        </div>
      )}
      {(["ingredient", "packaging"] as const).map(kind => {
        const group = lines.filter(l => l.kind === kind);
        if (!group.length) return null;
        return (
          <div key={kind}>
            <div className="text-[11px] font-semibold uppercase tracking-wide text-stone-500 mb-2">{kind === "ingredient" ? "Ingredients" : "Packaging"}</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {group.map(l => (
                <InputCard key={l.itemId} l={l} inProgress={inProgress} m={alloc?.materials?.find((x: any) => x.itemId === l.itemId)}
                  onUseSubstitute={onUseSubstitute && alloc?.materials?.find((x: any) => x.itemId === l.itemId)?.proposal ? () => onUseSubstitute(l.itemId, alloc.materials.find((x: any) => x.itemId === l.itemId).proposal.itemId) : undefined}
                  onOpen={l.tracked && alloc?.materials?.some((x: any) => x.itemId === l.itemId) ? () => onOpen(l.itemId) : undefined} />
              ))}
            </div>
          </div>
        );
      })}
      {lines.length === 0 && <p className="text-[12px] text-stone-500">No materials planned (the BOM has no ingredients/packaging yet).</p>}
      {!inProgress && d.materials?.anyShort && <p className="text-[11px] text-amber-400">Some materials are short — receive or produce them before production starts; completion takes only allocated lots.</p>}
    </div>
  );
}

/**
 * Output: one card per output pack, the same shape as Input. A card opens
 * OutputPicker to capture what was actually produced; captured figures are
 * held by the drawer and pre-fill "Complete production" — nothing posts here.
 */
function OutputPanel({ d, produced, editable, onOpen }: {
  d: any; produced: Record<string, number>; editable: boolean; onOpen: (outputId: string) => void;
}) {
  const baseUom = d.outputItem?.baseUom || "";
  const captured = (d.outputs ?? []).filter((o: any) => produced[o.id] != null).length;
  return (
    <div className="space-y-4">
      {editable && (d.outputs ?? []).length > 0 && (
        <p className="text-[12px] text-stone-400 rounded-lg border border-stone-800 bg-stone-900/40 px-3 py-2">
          {captured
            ? `${captured} of ${d.outputs.length} captured — Complete production will use these figures.`
            : "Open a pack to capture how much was actually produced. Anything not captured defaults to what remains."}
        </p>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {(d.outputs ?? []).map((o: any) => {
          const done = Number(o.completedQty) || 0;
          const pct = o.qty > 0 ? Math.min(100, (done / o.qty) * 100) : 0;
          const actual = produced[o.id];
          const unit = o.skuId ? "packs" : (baseUom || "units");
          const body = (
            <>
              <div className="flex items-start justify-between gap-2">
                <span className="text-[13px] font-medium text-stone-100 truncate">{o.skuName || (o.skuId ? "Pack" : `${d.outputItem?.name ?? "Output"} — base unit`)}</span>
                {editable && <ChevronRight size={14} className="shrink-0 mt-0.5 text-stone-600 group-hover:text-stone-300" />}
              </div>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-stone-500">Expected</div>
                  <div className="flex items-baseline gap-1.5"><span className="text-[20px] font-semibold tabular-nums text-stone-100">{qtyFmt(o.qty)}</span><span className="text-[12px] text-stone-500">{unit}</span></div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-stone-500">Actual</div>
                  <div className="flex items-baseline gap-1.5">
                    {actual != null
                      ? <><span className="text-[20px] font-semibold tabular-nums text-emerald-400">{qtyFmt(actual)}</span><span className="text-[12px] text-stone-500">{unit}</span></>
                      : <span className="text-[20px] font-semibold text-stone-600">—</span>}
                  </div>
                </div>
              </div>
              {o.skuId && <div className="text-[11px] text-stone-500 tabular-nums">= {qtyFmt(o.qty * o.unitContent)} {baseUom}{actual != null ? ` expected · ${qtyFmt(actual * o.unitContent)} ${baseUom} actual` : ""}</div>}
              <div className="mt-2 h-1 rounded-full bg-stone-800 overflow-hidden"><div className="h-full bg-emerald-500" style={{ width: `${pct}%` }} /></div>
              <div className="mt-1 text-[11px] text-stone-500 tabular-nums">{done > 0 ? `${qtyFmt(done)} already completed · ${qtyFmt(o.remainingQty)} remaining` : "Nothing completed yet"}</div>
            </>
          );
          const cls = actual != null
            ? "group text-left rounded-lg border p-3 border-emerald-800/60 bg-emerald-950/10"
            : "group text-left rounded-lg border p-3 border-stone-800 bg-stone-900/40";
          return editable
            ? <button key={o.id} onClick={() => onOpen(o.id)} className={`${cls} hover:border-stone-600 hover:bg-stone-900/80 transition-colors`}>{body}</button>
            : <div key={o.id} className={cls}>{body}</div>;
        })}
      </div>
      {(d.outputs ?? []).length === 0 && <p className="text-[12px] text-stone-500">No output planned.</p>}
      {d.materials?.baseTotal > 0 && <p className="text-[11px] text-stone-500">Total base to produce: {qtyFmt(d.materials.baseTotal)} {baseUom}</p>}
      {d.mo.expYield != null && <p className="text-[11px] text-stone-500">Expected yield {d.mo.expYield}% — loss within it stays in the product&apos;s cost; loss beyond it goes to Scrap &amp; yield loss.</p>}
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-wide text-stone-500 mb-2">Completions</div>
        {(d.completions ?? []).length === 0 ? <p className="text-[12px] text-stone-500">None yet. Complete the order (or part of it) to produce stock.</p> : (
          <div className="rounded-lg border border-stone-800 overflow-hidden">
            <table className="w-full text-[12px]">
              <thead><tr className="border-b border-stone-800"><th className={th}>Run</th><th className={th}>Date</th><th className={`${th} text-right`}>Good</th><th className={`${th} text-right`}>Rejected</th><th className={`${th} text-right`}>Materials</th><th className={`${th} text-right`}>Labour + OH</th><th className={`${th} text-right`}>Scrap</th></tr></thead>
              <tbody>
                {d.completions.map((c: any) => (
                  <tr key={c.id} className="border-b border-stone-800/50">
                    <td className="px-3 py-1.5 font-mono text-[12px] text-stone-300">{c.runNo}</td>
                    <td className="px-3 py-1.5 text-stone-400">{c.date}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-stone-200">{qtyFmt(c.goodQty)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-stone-400">{c.rejectedQty ? qtyFmt(c.rejectedQty) : "—"}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-stone-300">{fmt.num2(c.materialCost)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-stone-300">{fmt.num2(c.labourCost + c.overheadCost)}</td>
                    <td className="px-3 py-1.5 text-right tabular-nums text-stone-400">{c.scrapCost ? fmt.num2(c.scrapCost) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Capture one output pack's actual production, in any unit its SKU nests
 * into (bottle, shrink, carton) or the base unit — outputCaptureUnits in
 * lib/inventory/order-options.ts. Held as PACKS, which is what completion
 * takes; switching unit keeps the same physical quantity.
 */
function OutputPicker({ d, o, value, onBack, onSave }: {
  d: any; o: any; value: number | undefined; onBack: () => void; onSave: (packs: number | null) => void;
}) {
  const baseUom = d.outputItem?.baseUom || "";
  const units = outputCaptureUnits(baseUom, o, o.pack);
  const start = value ?? o.remainingQty ?? o.qty;
  const [u, setU] = useState(0);
  const [v, setV] = useState(start > 0 ? String(start) : "");
  const packs = (Number(v) || 0) * (units[u]?.perPack ?? 1);
  const name = o.skuName || (o.skuId ? "Pack" : `${d.outputItem?.name ?? "Output"} — base unit`);
  const unitWord = o.skuId ? "packs" : (baseUom || "units");
  const over = packs > (Number(o.remainingQty ?? o.qty) || 0) + 1e-6;

  function setUnit(next: number) {
    const per = units[next]?.perPack ?? 1;
    setU(next);
    if (packs > 0) setV(String(Number((packs / per).toFixed(6))));
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <button onClick={onBack} className="inline-flex items-center gap-1 text-[12px] text-stone-400 hover:text-stone-200"><ChevronLeft size={13} /> All outputs</button>
          <div className="mt-1 text-[15px] font-semibold text-stone-100">{name}</div>
          {o.skuId && <div className="text-[12px] text-stone-500 tabular-nums">1 pack = {qtyFmt(o.unitContent)} {baseUom}</div>}
        </div>
      </div>

      <div className="rounded-lg border border-stone-800 bg-stone-900/40 p-3">
        <div className="grid grid-cols-3 gap-2">
          <div>
            <div className="text-[10px] uppercase tracking-wide text-stone-500">Expected</div>
            <div className="text-[15px] font-medium tabular-nums text-stone-200">{qtyFmt(o.qty)} <span className="text-[11px] font-normal text-stone-500">{unitWord}</span></div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wide text-stone-500">Completed</div>
            <div className="text-[15px] font-medium tabular-nums text-stone-200">{qtyFmt(o.completedQty)} <span className="text-[11px] font-normal text-stone-500">{unitWord}</span></div>
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wide text-stone-500">Remaining</div>
            <div className="text-[15px] font-medium tabular-nums text-stone-200">{qtyFmt(o.remainingQty)} <span className="text-[11px] font-normal text-stone-500">{unitWord}</span></div>
          </div>
        </div>
        <div className="mt-3">
          <div className="text-[10px] uppercase tracking-wide text-stone-500 mb-1">Actually produced (good)</div>
          <QtyUnitField qty={v} onQty={setV} unit={String(u)} onUnit={x => setUnit(Number(x))} unitPlaceholder={null}
            options={units.map((x, i) => ({ value: String(i), label: x.label }))} qtyLabel={`Quantity of ${name} produced`} unitLabel="Counted in" />
          {packs > 0 && (
            <div className="mt-1 text-[11px] text-stone-500 tabular-nums">
              = {o.skuId ? `${qtyFmt(packs)} packs · ` : ""}{qtyFmt(packs * (o.unitContent || 1))} {baseUom}
            </div>
          )}
          {over && <div className="mt-1 text-[11px] text-amber-400">More than the {qtyFmt(o.remainingQty)} {unitWord} still to make — that&apos;s allowed, but check the count.</div>}
        </div>
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        {value != null && <button onClick={() => onSave(null)} className="text-[12px] text-stone-400 hover:text-stone-200 px-2 py-1">Clear</button>}
        <button onClick={() => onSave(Number(packs.toFixed(6)))} disabled={!(Number(v) >= 0) || v === ""}
          className="text-[12px] font-semibold bg-primary text-white rounded-lg px-3.5 py-1.5 hover:bg-primary-hover disabled:opacity-50">
          Save {qtyFmt(packs)} {unitWord}
        </button>
      </div>
    </div>
  );
}

function OperationsPanel({ d }: { d: any }) {
  if (!(d.operations ?? []).length) return null;
  return (
    <div className="rounded-lg border border-stone-800 overflow-hidden">
      <table className="w-full text-[12px]">
        <thead><tr className="border-b border-stone-800"><th className={th}>Operation</th><th className={`${th} text-right`}>Planned hours</th><th className={`${th} text-right`}>Rate / hour</th><th className={`${th} text-right`}>Planned cost</th></tr></thead>
        <tbody>
          {d.operations.map((o: any) => (
            <tr key={o.id} className="border-b border-stone-800/50">
              <td className="px-3 py-1.5 text-stone-200">{o.name}</td>
              <td className="px-3 py-1.5 text-right text-stone-300 tabular-nums">{qtyFmt(o.plannedHours)}</td>
              <td className="px-3 py-1.5 text-right text-stone-400 tabular-nums">{fmt.num2(o.labourRate + o.overheadRate)}</td>
              <td className="px-3 py-1.5 text-right text-stone-300 tabular-nums">{fmt.num2(o.plannedCost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Why a completion run can't be recorded yet, or null. Completion consumes
 * every stocked material from its allocations and refuses one with none, so
 * a run needs lots for all of them — say which, rather than open a drawer
 * that can only fail.
 */
/** A material is covered by its main item's lots, or by the lots of the ONE substitute chosen for it. */
function isCovered(l: any): boolean { return l.allocated > 0 || (l.substitute?.allocated ?? 0) > 0; }

function runBlocker(d: any): string | null {
  if (d?.mo?.status !== "InProgress") return "The order must be In Progress to record a run.";
  const missing = (d?.materials?.lines ?? []).filter((l: any) => l.tracked && l.required > 0 && !isCovered(l));
  if (!missing.length) return null;
  return `Saved. To record a run, also pick lots for ${missing.map((l: any) => l.name).join(", ")} — a run consumes every material.`;
}

/** One input material as a card: what the order expects, and where it stands. */
function InputCard({ l, m, inProgress, onOpen, onUseSubstitute }: { l: any; m?: any; inProgress: boolean; onOpen?: () => void; onUseSubstitute?: () => void }) {
  const attention = l.tracked && (inProgress ? l.coverage === "none" || l.coverage === "partial" : !l.ok);
  const body = (
    <>
      <div className="flex items-start justify-between gap-2">
        <span className="text-[13px] font-medium text-stone-100 leading-snug">{l.name}</span>
        {onOpen && <ChevronRight size={14} className="shrink-0 mt-0.5 text-stone-600 group-hover:text-stone-300" />}
      </div>
      <div className="mt-2 text-[10px] uppercase tracking-wide text-stone-500">Expected</div>
      <div className="flex items-baseline gap-1.5">
        <span className="text-[20px] font-semibold tabular-nums text-stone-100">{qtyFmt(l.required)}</span>
        <span className="text-[12px] text-stone-500">{l.baseUom}</span>
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
        <span className="text-stone-500 tabular-nums">{!l.tracked ? "" : inProgress ? `Allocated ${qtyFmt(l.allocated)}` : `On hand ${qtyFmt(l.onHand)}`}</span>
        <MaterialStatus l={l} inProgress={inProgress} />
      </div>
      {l.substitute && <div className="mt-2 text-[11px] text-sky-400">Using {l.substitute.name} (substitute {l.substitute.order}) · {qtyFmt(l.substitute.allocated)} of {qtyFmt(l.substitute.planned)} {l.substitute.baseUom}</div>}
    </>
  );
  const cls = attention
    ? "group text-left rounded-lg border p-3 border-amber-800/60 bg-amber-950/10"
    : "group text-left rounded-lg border p-3 border-stone-800 bg-stone-900/40";
  const card = onOpen
    ? <button onClick={onOpen} className={`${cls} hover:border-stone-600 hover:bg-stone-900/80 transition-colors`}>{body}</button>
    : <div className={cls}>{body}</div>;
  // A substitute is only ever PROPOSED: the planner accepts it with this click, and nothing is reserved before.
  const proposed = inProgress && m?.proposal ? (m.substitutes ?? []).find((x: any) => x.itemId === m.proposal.itemId) : null;
  if (!proposed) return card;
  return (
    <div className="space-y-1.5">
      {card}
      <div className="rounded-lg border border-sky-800/50 bg-sky-500/10 px-3 py-2 text-[12px] text-stone-300">
        Not enough {l.name} to cover this order. {proposed.name} (substitute {proposed.order}) can cover {qtyFmt(proposed.planned)} {proposed.baseUom}.{" "}
        {onUseSubstitute && <button type="button" onClick={onUseSubstitute} className="font-semibold text-sky-300 hover:underline">Use {proposed.name}</button>}
      </div>
    </div>
  );
}

/**
 * One material's lots as cards, earliest expiry first. "Planned" is the
 * earliest-expiry share of the order's requirement; "Actual" is what will be
 * consumed at completion, counted in any unit the lot comes in (its supplier's
 * packs, our own SKU packs, or the base unit — lib/inventory/order-options.ts
 * `consumptionUnits`) and sent to the server in BASE units. It may differ from
 * the plan; the material's status says by how much.
 */
type LotPick = { lotId: string; qty: number; suggested?: boolean; expiryReason?: string };

function LotPicker({ line, m, editable, locked = false, onBack, onSave, onSaveAndRun }: {
  line: any; m: any; editable: boolean; locked?: boolean; onBack?: () => void;
  onSave: (picks: LotPick[]) => Promise<boolean>;
  /** Save, then record a completion run consuming what is allocated — for an order finished over several runs. */
  onSaveAndRun?: (picks: LotPick[]) => Promise<boolean>;
}) {
  const baseUom = line.baseUom || "";
  const unitsOf = (l: any): { label: string; perUnit: number }[] => (l.units?.length ? l.units : [{ label: `${baseUom || "unit"} — base`, perUnit: 1 }]);
  const planned = new Map<string, number>((m.suggestion ?? []).map((p: any) => [p.lotId, Number(p.qty) || 0]));
  const lots: any[] = m.lots ?? [];
  const hasMine = lots.some(l => l.mine > 0);
  // The planner chooses the lots. Opening this screen shows what is ALREADY allocated to the order and nothing else:
  // the earliest-expiry plan is only a suggestion, applied by the "Suggest" button or a lot's own "Use this lot".
  const seed = (from: "current" | "suggest") => Object.fromEntries(lots.map(l => {
    const base = from === "current" ? (l.mine ?? 0) : (planned.get(l.lotId) ?? 0);
    return [l.lotId, { v: base > 0 ? String(base) : "", u: 0 }];
  }));
  const [rows, setRows] = useState<Record<string, { v: string; u: number }>>(() => seed("current"));
  const [saving, setSaving] = useState(false);

  const baseOf = (l: any) => { const r = rows[l.lotId]; return r ? (Number(r.v) || 0) * (unitsOf(l)[r.u]?.perUnit ?? 1) : 0; };
  const total = lots.reduce((sm, l) => sm + baseOf(l), 0);
  const over = lots.filter(l => baseOf(l) > l.available + 1e-6);
  // An expired lot may be used, but only with a reason; it is sent with that lot's pick.
  const [reasons, setReasons] = useState<Record<string, string>>(() => Object.fromEntries(lots.filter(l => l.expired).map(l => [l.lotId, l.expiryReason ?? ""])));
  const picks: LotPick[] = lots.map(l => ({ lotId: l.lotId, qty: Number(baseOf(l).toFixed(6)), expired: !!l.expired }))
    .filter(p => p.qty > 0)
    .map(p => ({
      lotId: p.lotId, qty: p.qty,
      suggested: Math.abs((planned.get(p.lotId) ?? -1) - p.qty) < 1e-6,
      ...(p.expired ? { expiryReason: (reasons[p.lotId] ?? "").trim() } : {}),
    }));
  const missingReason = picks.some(p => p.expiryReason !== undefined && !p.expiryReason);
  const cantSave = locked || missingReason;

  /** Switching unit keeps the same physical quantity — 50 kg becomes 2 bags, not 50 bags. */
  function setUnit(l: any, u: number) {
    const cur = baseOf(l), per = unitsOf(l)[u]?.perUnit ?? 1;
    setRows(r => ({ ...r, [l.lotId]: { u, v: cur > 0 ? String(Number((cur / per).toFixed(6))) : r[l.lotId]?.v ?? "" } }));
  }

  /** Take this lot: as much as it can give toward what the order still needs. Reversible with "Unselect". */
  function useLot(l: any) {
    const others = total - baseOf(l);
    const take = Math.max(0, Math.min(l.available, line.required - others));
    const per = unitsOf(l)[rows[l.lotId]?.u ?? 0]?.perUnit ?? 1;
    setRows(r => ({ ...r, [l.lotId]: { u: r[l.lotId]?.u ?? 0, v: take > 0 ? String(Number((take / per).toFixed(6))) : "" } }));
  }
  const unselect = (l: any) => setRows(r => ({ ...r, [l.lotId]: { u: r[l.lotId]?.u ?? 0, v: "" } }));
  const clearAll = () => setRows(Object.fromEntries(lots.map(l => [l.lotId, { v: "", u: rows[l.lotId]?.u ?? 0 }])));

  const matches = Math.abs(total - line.required) < 1e-6;

  /** A scanned label takes that lot for the order (as much as it can give toward what is still needed), like "Use this lot". */
  function scanLot(lot: { id: string; lotNo: string | null }): string | void {
    const l = lots.find(x => x.lotId === lot.id);
    if (!l) return `${lot.lotNo ?? "That lot"} is not offered for this material (another item, or not an allowed supplier SKU).`;
    if (l.available <= 1e-6) return `${l.lotNo ?? "That lot"} has nothing free: it is held by other orders.`;
    if (line.required - total <= 1e-6 && baseOf(l) <= 0) return `The order already has everything it needs (${qtyFmt(line.required)} ${baseUom}).`;
    useLot(l);
  }
  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {onBack && <button onClick={onBack} className="inline-flex items-center gap-1 text-[12px] text-stone-400 hover:text-stone-200"><ChevronLeft size={13} /> All inputs</button>}
          {onBack && <div className="mt-1 text-[15px] font-semibold text-stone-100">{line.name}</div>}
          <div className="text-[10px] uppercase tracking-wide text-stone-500">Expected</div>
          <div className="text-[18px] font-semibold tabular-nums text-stone-100">{qtyFmt(line.required)} <span className="text-[12px] font-normal text-stone-500">{baseUom}</span></div>
        </div>
        <div className="text-right shrink-0">
          <div className="text-[10px] uppercase tracking-wide text-stone-500">Using</div>
          <div className={matches ? "text-[18px] font-semibold tabular-nums text-emerald-400" : total > 0 ? "text-[18px] font-semibold tabular-nums text-amber-400" : "text-[18px] font-semibold tabular-nums text-stone-300"}>
            {qtyFmt(total)} <span className="text-[12px] font-normal text-stone-500">{baseUom}</span>
          </div>
          <div className="text-[11px] text-stone-500 tabular-nums">of {qtyFmt(m.planned)} planned</div>
        </div>
      </div>

      {!editable && <p className="text-[12px] text-stone-400 rounded-lg border border-stone-800 px-3 py-2">Start production to allocate lots. Until then these are the lots it would pick from.</p>}
      {!lots.length && <p className="text-[12px] text-amber-400">No open lots of this material. Receive or produce it first.</p>}
      {editable && !locked && lots.length > 0 && <ScanLotInput onLot={scanLot} placeholder="Scan a lot label to use it for this order" />}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {lots.map(l => {
          const units = unitsOf(l);
          const r = rows[l.lotId] ?? { v: "", u: 0 };
          const base = baseOf(l);
          const tooMuch = base > l.available + 1e-6;
          const cls = tooMuch
            ? "rounded-lg border p-3 border-rose-800/70 bg-rose-950/10"
            : base > 0 ? "rounded-lg border p-3 border-emerald-800/60 bg-emerald-950/10" : "rounded-lg border p-3 border-stone-800 bg-stone-900/40";
          return (
            <div key={l.lotId} className={cls}>
              <div className="flex items-start justify-between gap-2">
                <span className="font-mono text-[13px] text-stone-100">{l.lotNo || "—"}</span>
                {l.expired
                  ? <span className="text-[11px] font-semibold text-amber-400">Expired {l.expiryDate ? formatDateShort(l.expiryDate) : ""}</span>
                  : <span className="text-[11px] text-stone-500">{l.expiryDate ? `Exp ${formatDateShort(l.expiryDate)}` : "No expiry"}</span>}
              </div>
              {(l.where ?? []).length > 0 && <div className="mt-0.5 flex items-center gap-1 text-[11px] text-stone-500"><MapPin size={10} /> {l.where.join(", ")}</div>}
              <div className="mt-2 grid grid-cols-2 gap-2">
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-stone-500">Available</div>
                  <div className="text-[15px] font-medium tabular-nums text-stone-200">{qtyFmt(l.available)} <span className="text-[11px] font-normal text-stone-500">{baseUom}</span></div>
                  {l.allocatedElsewhere > 0 && <div className="text-[10px] text-stone-500">{qtyFmt(l.allocatedElsewhere)} held by other orders</div>}
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-stone-500">Planned</div>
                  <div className="text-[15px] font-medium tabular-nums text-stone-200">
                    {planned.get(l.lotId) ? <>{qtyFmt(planned.get(l.lotId))} <span className="text-[11px] font-normal text-stone-500">{baseUom}</span></> : "—"}
                  </div>
                </div>
              </div>
              {editable && (
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className="text-[11px] text-stone-500">{base > 0 ? "Selected for this order" : "Not selected"}</span>
                  {base > 0
                    ? <button type="button" onClick={() => unselect(l)} disabled={locked} className="text-[12px] font-semibold text-rose-400 hover:text-rose-300 disabled:opacity-40">Unselect</button>
                    : <button type="button" onClick={() => useLot(l)} disabled={locked || l.available <= 0 || total >= line.required - 1e-6} className="text-[12px] font-semibold text-sky-400 hover:text-sky-300 disabled:opacity-40 disabled:cursor-not-allowed">Use this lot</button>}
                </div>
              )}
              <div className="mt-2.5">
                <div className="text-[10px] uppercase tracking-wide text-stone-500 mb-1">Actual</div>
                <QtyUnitField variant="cell" qtyWidth="w-24" qty={r.v} disabled={!editable || locked}
                  onQty={v => setRows(x => ({ ...x, [l.lotId]: { ...r, v } }))}
                  unit={String(r.u)} onUnit={u => setUnit(l, Number(u))} unitPlaceholder={null}
                  options={units.map((u, i) => ({ value: String(i), label: u.label }))}
                  qtyLabel={`Quantity used from lot ${l.lotNo ?? ""}`} unitLabel="Counted in" />
                {r.u > 0 && base > 0 && <div className="mt-1 text-[11px] text-stone-500 tabular-nums">= {qtyFmt(base)} {baseUom}</div>}
                {tooMuch && <div className="mt-1 text-[11px] text-rose-400">Only {qtyFmt(l.available)} {baseUom} available in this lot.</div>}
                {l.expired && base > 0 && (
                  <div className="mt-2">
                    <div className="text-[10px] uppercase tracking-wide text-stone-500 mb-1">Reason for using an expired lot</div>
                    <input className={controlInset} value={reasons[l.lotId] ?? ""} disabled={!editable || locked}
                      onChange={e => setReasons(x => ({ ...x, [l.lotId]: e.target.value }))} placeholder="Required" aria-label={`Reason for using expired lot ${l.lotNo ?? ""}`} />
                    {!(reasons[l.lotId] ?? "").trim() && <div className="mt-1 text-[11px] text-amber-400">Give a reason to use this expired lot.</div>}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {editable && lots.length > 0 && picks.length > 0 && onSaveAndRun && (
        <p className="text-[11px] text-stone-500">
          <span className="text-stone-400">Save for later</span> reserves {qtyFmt(total)} {baseUom} for this order and posts nothing.{" "}
          <span className="text-stone-400">Save &amp; complete a run</span> also records a completion that consumes what is allocated — for an order finished over several runs.
        </p>
      )}
      {editable && lots.length > 0 && (
        <div className="flex items-center justify-end gap-2 pt-1">
          {missingReason && <span className="text-[12px] text-amber-400 mr-auto">Add a reason for each expired lot to save.</span>}
          {picks.length > 0 && <button onClick={clearAll} disabled={locked} className="text-[12px] text-stone-400 hover:text-rose-400 px-2 py-1 disabled:opacity-40">Clear all</button>}
          <button onClick={() => setRows(seed("suggest"))} disabled={locked} className="text-[12px] text-stone-400 hover:text-stone-200 px-2 py-1 disabled:opacity-40">Suggest by earliest expiry</button>
          {picks.length === 0 && !hasMine ? (
            <span className="text-[12px] text-stone-500">Choose the lots this order will use.</span>
          ) : picks.length === 0 ? (
            <button disabled={saving || locked} onClick={async () => { setSaving(true); await onSave(picks); setSaving(false); }}
              className="text-[12px] font-semibold text-stone-200 bg-stone-800 hover:bg-stone-700 rounded-lg px-3.5 py-1.5 disabled:opacity-50">
              {saving ? "Saving…" : "Release"}
            </button>
          ) : (
            <>
              <button disabled={saving || over.length > 0 || cantSave} onClick={async () => { setSaving(true); await onSave(picks); setSaving(false); }}
                title="Reserve these lots for the order. Nothing posts."
                className={onSaveAndRun
                  ? "text-[12px] font-semibold text-stone-200 bg-stone-800 hover:bg-stone-700 rounded-lg px-3.5 py-1.5 disabled:opacity-50"
                  : "text-[12px] font-semibold bg-primary text-white rounded-lg px-3.5 py-1.5 hover:bg-primary-hover disabled:opacity-50"}>
                {saving ? "Saving…" : "Save for later"}
              </button>
              {onSaveAndRun && (
                <button disabled={saving || over.length > 0 || cantSave} onClick={async () => { setSaving(true); await onSaveAndRun(picks); setSaving(false); }}
                  title="Save, then record a completion run that consumes these lots. The order stays open unless every output is done."
                  className="text-[12px] font-semibold bg-primary text-white rounded-lg px-3.5 py-1.5 hover:bg-primary-hover disabled:opacity-50">
                  {saving ? "Saving…" : "Save & complete a run →"}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Planned vs actual at a glance, plus the two plan facts that can change while
 * an order is open (0115): the due date (every move is counted and the first
 * date kept, so a slipping order can't read as on time) and why it is late.
 */
function SchedulePanel({ mo, onSaved }: { mo: any; onSaved: () => void }) {
  const editable = mo.status !== "Completed" && mo.status !== "Cancelled";
  const [due, setDue] = useState<string>(mo.dueDate ?? "");
  const [reason, setReason] = useState<string>(mo.delayReason ?? "");
  const [note, setNote] = useState<string>(mo.delayNote ?? "");
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { setDue(mo.dueDate ?? ""); setReason(mo.delayReason ?? ""); setNote(mo.delayNote ?? ""); }, [mo.id, mo.dueDate, mo.delayReason, mo.delayNote]);
  const today = localToday();
  const late = !!mo.dueDate && (mo.completedAt ? ymd(new Date(mo.completedAt)) > mo.dueDate : today > mo.dueDate);
  const dirty = due !== (mo.dueDate ?? "") || reason !== (mo.delayReason ?? "") || note !== (mo.delayNote ?? "");
  async function save() {
    setSaving(true); setMsg(null);
    const r = await fetch(`/api/production/mos/${mo.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dueDate: due || null, delayReason: reason || null, delayNote: note || null }) });
    setSaving(false);
    if (!r.ok) { setMsg((await r.json().catch(() => ({})))?.error || "Could not save."); return; }
    onSaved();
  }
  const cellCls = "text-[12px] text-stone-300 tabular-nums";
  return (
    <div className="rounded-lg border border-stone-800 bg-stone-900/40 p-3 space-y-3">
      <div className="grid grid-cols-4 gap-3">
        <div><div className="text-[10px] uppercase tracking-wider text-stone-500">Planned start</div><div className={cellCls}>{mo.scheduledDate ? formatDateShort(mo.scheduledDate) : "—"}</div></div>
        <div><div className="text-[10px] uppercase tracking-wider text-stone-500">Actual start</div><div className={cellCls}>{mo.startedAt ? formatDateShort(ymd(new Date(mo.startedAt))) : "—"}</div></div>
        <div><div className="text-[10px] uppercase tracking-wider text-stone-500">Due</div>
          <div className={`text-[12px] tabular-nums ${late ? "text-rose-400" : "text-stone-300"}`}>{mo.dueDate ? formatDateShort(mo.dueDate) : "—"}</div>
          {mo.rescheduleCount > 0 && <div className="text-[10px] text-amber-400">moved {mo.rescheduleCount}× · first {mo.originalDueDate ? formatDateShort(mo.originalDueDate) : "—"}</div>}
        </div>
        <div><div className="text-[10px] uppercase tracking-wider text-stone-500">Finished</div><div className={cellCls}>{mo.completedAt ? formatDateShort(ymd(new Date(mo.completedAt))) : "—"}</div></div>
      </div>
      {editable && (
        <div className="grid grid-cols-3 gap-3 items-end">
          <Field label="Due date" hint="Moving it is recorded as a reschedule.">
            <input type="date" className={controlInset} value={due} onChange={e => setDue(e.target.value)} />
          </Field>
          <Field label={late ? "Why is it late?" : "Delay reason"}>
            <SelectField inset value={reason} onChange={e => setReason(e.target.value)}>
              <option value="">{late ? "Not recorded" : "None"}</option>
              {DELAY_REASONS.map(r => <option key={r.code} value={r.code}>{r.label}</option>)}
            </SelectField>
          </Field>
          <Field label="Detail"><input className={controlInset} value={note} onChange={e => setNote(e.target.value)} placeholder="Optional" /></Field>
        </div>
      )}
      {!editable && mo.delayReason && (
        <div className="text-[12px] text-stone-400">Delay: <span className="text-stone-200">{DELAY_REASONS.find(r => r.code === mo.delayReason)?.label ?? mo.delayReason}</span>{mo.delayNote ? ` — ${mo.delayNote}` : ""}</div>
      )}
      {editable && dirty && (
        <div className="flex items-center justify-end gap-3">
          {msg && <span className="text-[12px] text-rose-400">{msg}</span>}
          <button onClick={save} disabled={saving} className="h-8 px-3 rounded-md bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-[12px]">{saving ? "Saving…" : "Save schedule"}</button>
        </div>
      )}
    </div>
  );
}
