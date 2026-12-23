"use client";

/**
 * Receiving — post goods receipts (Dr Inventory / Cr GR/IR) against a PO or
 * ad-hoc, capturing lot/batch numbers, then create a Bill from received-but-
 * unbilled receipts (clears GR/IR → A/P). Supports partial receipts and
 * receiving/billing across multiple POs.
 */

import { useEffect, useMemo, useState } from "react";
import { useStockLocations, LocationField, defaultLocationId } from "@/components/location-picker";
import { useData } from "@/components/data-provider";
import { useWorkspaces } from "@/components/use-workspaces";
import { suggestLot } from "@/lib/inventory/lot-suggestion-client";
import { Plus, RefreshCw, X, Loader, Check, Trash2, FileText, ChevronLeft, ChevronRight, Truck, Package, Boxes, Pencil, Search, Clock, Tag } from "lucide-react";
import { kindOf } from "@/lib/inventory/item-kinds";
import { fmt, localToday } from "@/lib/format";
import { QTY_EPSILON, roundQty } from "@/lib/inventory/round";
import { orderOptions, type OrderOption } from "@/lib/inventory/order-options";
import { Field, Section, SelectField, controlInset, Drawer, QtyUnitField } from "@/components/form-kit";
import { ClosePoLineDrawer } from "@/components/po-workflow-drawers";
import { CLOSE_REASONS } from "@/lib/accounting/po-workflow";
import { CREATE_NEW, CreateNewDrawer, createNewLabel, type CreateKind } from "@/components/create-new";
import { ReceiptSsccDrawer } from "@/components/receipt-sscc-drawer";
import { ExpectedDeliveriesDrawer } from "@/components/expected-deliveries-drawer";
import { prefillFromDelivery } from "@/lib/inventory/expected-delivery";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, listCheckCell, listCheckbox, listMoneyCell, listNumCell, type ListColumn,
} from "@/components/list-view";
import { askConfirm } from "@/lib/dialogs";

const money = fmt.num2;

export function ReceivingConsole() {
  const { orgSettings } = useData() as any;
  const ccy = orgSettings?.currency ?? "EUR";
  // The Co-Manufacturer menu names this screen differently. False until the organisation has loaded, so the server and first
  // client render agree.
  const { department } = useWorkspaces();
  const inCoManufacturer = !!orgSettings?.enabledModules && department === "processing";
  const [rows, setRows] = useState<any[] | null>(null);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [items, setItems] = useState<any[]>([]);
  const [taxes, setTaxes] = useState<any[]>([]);
  const [showNew, setShowNew] = useState(false);
  const [sel, setSel] = useState<Record<string, boolean>>({});
  const [billing, setBilling] = useState(false);
  const [voidErr, setVoidErr] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  // SSCCs read from the supplier's pallet labels (0143).
  const [ssccFor, setSsccFor] = useState<any | null>(null);
  // What suppliers say is on its way (0144): ASNs, or typed by hand.
  const [showExpected, setShowExpected] = useState(false);

  async function load() {
    const r = await fetch(`/api/inventory/receiving`).then(x => x.json()).catch(() => []);
    setRows(Array.isArray(r) ? r : []);
  }
  useEffect(() => {
    load();
    fetch(`/api/parties/suppliers?native=1`).then(x => x.json()).then(r => setSuppliers(Array.isArray(r) ? r : [])).catch(() => {});
    fetch(`/api/inventory/items`).then(x => x.json()).then(r => setItems(Array.isArray(r) ? r.filter((i: any) => kindOf(i.productType).tracked) : [])).catch(() => {});
    fetch(`/api/accounting/tax-rates`).then(x => x.json()).then(r => setTaxes(Array.isArray(r) ? r : [])).catch(() => {});
  }, []);
  useEffect(() => { if (typeof window !== "undefined" && new URLSearchParams(window.location.search).get("new") === "1") setShowNew(true); }, []);

  // After posting a receipt: bill it straight away, or open it for a correction.
  async function billReceipt(id: string) {
    setShowNew(false);
    const r = await fetch(`/api/inventory/receiving`).then(x => x.json()).catch(() => []);
    const list = Array.isArray(r) ? r : [];
    setRows(list);
    if (list.some((x: any) => x.id === id)) { setSel({ [id]: true }); setBilling(true); }
  }
  function openReceipt(id: string) { setShowNew(false); load(); setEditingId(id); }

  async function voidRow(id: string, no: string) {
    if (!await askConfirm(`Delete receipt ${no}? This reverses its stock and GL entry and removes the receipt entirely.`)) return;
    setVoidErr("");
    const r = await fetch(`/api/inventory/receiving/${id}`, { method: "DELETE" });
    if (!r.ok) { setVoidErr((await r.json().catch(() => ({})))?.error || "Could not delete receipt."); return; }
    load();
  }

  const listRows = rows ?? [];
  const RECV_COLS = useMemo<ListColumn<any>[]>(() => [
    { key: "receiptNo", label: "Receipt #", sort: r => r.receiptNo, filter: { kind: "text", value: r => r.receiptNo } },
    { key: "supplier", label: "Supplier", sort: r => r.supplierLabel, filter: { kind: "multi", value: r => r.supplierLabel } },
    { key: "date", label: "Date", sort: r => r.receiptDate },
    { key: "grirTotal", label: "Received value", align: "right", sort: r => r.grirTotal, descFirst: true, money: r => ({ amount: r.grirTotal, currency: ccy }) },
    { key: "billedAmount", label: "Billed", align: "right", sort: r => r.billedAmount, descFirst: true, money: r => ({ amount: r.billedAmount, currency: ccy }) },
    { key: "open", label: "Awaiting bill", align: "right", sort: r => r.open, descFirst: true, money: r => ({ amount: r.open, currency: ccy }) },
  ], [ccy]);
  const lv = useListView(listRows, RECV_COLS, { storageKey: "receiving", defaultSort: "date", defaultDir: "desc", summary: "open" });

  // Batch actions must never silently act on rows hidden by a filter — prune
  // the selection the same way customers/page.tsx does.
  useEffect(() => {
    const visibleIds = new Set(lv.rows.map((r: any) => r.id));
    setSel(prev => {
      const stale = Object.keys(prev).filter(id => !visibleIds.has(id));
      if (stale.length === 0) return prev;
      const next = { ...prev };
      stale.forEach(id => delete next[id]);
      return next;
    });
  }, [lv.rows]);

  const selectableIds = useMemo(() => new Set(lv.rows.filter((r: any) => r.open > 0.005).map((r: any) => r.id)), [lv.rows]);
  const allSelected = selectableIds.size > 0 && [...selectableIds].every(id => sel[id]);
  const someSelected = [...selectableIds].some(id => sel[id]);
  function toggleAll() {
    setSel(s => {
      const next = { ...s };
      selectableIds.forEach(id => { if (allSelected) delete next[id]; else next[id] = true; });
      return next;
    });
  }

  const selectedIds = Object.keys(sel).filter(k => sel[k]);
  const selectedReceipts = listRows.filter(r => sel[r.id]);
  const selSuppliers = [...new Set(selectedReceipts.map(r => r.supplierId ?? "—"))];
  const canBill = selectedReceipts.length > 0 && selSuppliers.length === 1 && selectedReceipts.every(r => r.open > 0.005);

  return (
    <ListPage>
      <ListPageHeader title={inCoManufacturer ? "Dyes & chemicals received" : "Receiving"} subtitle="Record goods received into stock — against a PO or ad-hoc. Then tick received receipts and create a Bill to clear the GR/IR accrual to Accounts Payable.">
        {selectedIds.length > 0 && (
          <button disabled={!canBill} onClick={() => setBilling(true)} className="flex items-center gap-1.5 text-[13px] font-semibold bg-stone-100 text-stone-900 rounded-lg px-3.5 py-2 hover:bg-white disabled:opacity-40" title={canBill ? "" : "Select unbilled receipts from one supplier"}>
            <FileText size={14} /> Bill {selectedIds.length} receipt{selectedIds.length > 1 ? "s" : ""}
          </button>
        )}
        <button onClick={() => setShowExpected(true)} className="flex items-center gap-1.5 text-[13px] font-medium text-stone-200 border border-stone-700 rounded-lg px-3 py-2 hover:bg-stone-800"><Truck size={14} /> Expected deliveries</button>
        <button onClick={load} className="p-2 rounded-lg hover:bg-stone-800 text-stone-500" title="Refresh"><RefreshCw size={15} className={rows === null ? "animate-spin" : ""} /></button>
        <button onClick={() => setShowNew(true)} className="flex items-center gap-1.5 text-[13px] font-semibold bg-primary text-white rounded-lg px-3.5 py-2 hover:bg-primary-hover"><Plus size={14} /> Receive stock</button>
      </ListPageHeader>
      {voidErr && <div className="mx-4 mt-3 text-[12.5px] text-rose-400 bg-rose-950/30 border border-rose-900 rounded-lg px-3 py-2">{voidErr}</div>}

      {showNew && <ReceiveDrawer suppliers={suppliers} items={items} onClose={() => { setShowNew(false); load(); }} onBillReceipt={billReceipt} onOpenReceipt={openReceipt} />}
      {billing && <BillDrawer receipts={selectedReceipts} taxes={taxes} onClose={() => setBilling(false)} onDone={() => { setBilling(false); setSel({}); load(); }} />}
      {ssccFor && <ReceiptSsccDrawer receipt={ssccFor} onClose={() => setSsccFor(null)} />}
      {showExpected && <ExpectedDeliveriesDrawer items={items} onClose={() => setShowExpected(false)} />}
      {editingId && <EditReceiptDrawer receiptId={editingId} items={items} onClose={() => { setEditingId(null); load(); }} />}

      {rows === null ? (
        <div className="px-4 py-8 text-center text-stone-500 text-[13px]">Loading…</div>
      ) : (
        <>
          <ListToolbar lv={lv} noun="receipt" selected={selectedIds.length} />
          <ListChips lv={lv} />
          <ListScroll lv={lv} empty={listRows.length === 0 ? "No goods receipts yet — record one with Receive stock." : "No receipts match the current filters."}>
            <table className={listTable}>
              <ListHead lv={lv} selection={{ all: allSelected, some: someSelected, onToggle: toggleAll }} trailing={1} />
              <tbody>
                {lv.rows.map((r: any) => {
                  const canSel = r.open > 0.005;
                  const isSel = !!sel[r.id];
                  return (
                    <tr key={r.id} className={listRow(isSel)}>
                      <td className={listCheckCell}>
                        {canSel && <input type="checkbox" checked={isSel} onChange={e => setSel(s => ({ ...s, [r.id]: e.target.checked }))} className={listCheckbox} aria-label={`Select ${r.receiptNo || r.id}`} />}
                      </td>
                      <td className="px-2 py-2 font-mono text-[12px] text-stone-200">{r.receiptNo || r.id.slice(0, 8)}</td>
                      <td className="px-2 py-2 text-stone-200">{r.supplierLabel || "—"}</td>
                      <td className="px-2 py-2 text-stone-400">{r.receiptDate}</td>
                      <td className={`${listNumCell} text-stone-300`}>{money(r.grirTotal)}</td>
                      <td className={`${listNumCell} text-stone-400`}>{money(r.billedAmount)}</td>
                      <td className={listMoneyCell}><span className={r.open > 0.005 ? "text-amber-400 font-medium" : "text-stone-500"}>{money(r.open)}</span></td>
                      <td className="px-2 py-2 flex items-center gap-0.5">
                        {r.billedAmount <= 0.005 ? (
                          <button onClick={() => setEditingId(r.id)} className="p-1 rounded hover:bg-stone-700 text-stone-600 hover:text-stone-200" title="Edit / correct this receipt"><Pencil size={13} /></button>
                        ) : (
                          <span className="p-1 text-stone-500 opacity-40" title="Already billed — reverse the bill first to edit"><Pencil size={13} /></span>
                        )}
                        <a href={`/print/lot-labels?receiptId=${r.id}`} target="_blank" rel="noopener noreferrer" className="p-1 rounded hover:bg-stone-700 text-stone-600 hover:text-stone-200" title="Print lot labels (barcode of each internal lot number)" aria-label="Print lot labels"><Tag size={13} /></a>
                        <button onClick={() => setSsccFor(r)} className="p-1 rounded hover:bg-stone-700 text-stone-600 hover:text-stone-200" title="Pallet labels (SSCC)" aria-label="Pallet labels (SSCC)"><Boxes size={13} /></button>
                        <button onClick={() => voidRow(r.id, r.receiptNo || r.id.slice(0, 8))} className="p-1 rounded hover:bg-stone-700 text-stone-600 hover:text-rose-400" title="Delete receipt"><Trash2 size={13} /></button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun="receipt" selectable trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}
    </ListPage>
  );
}

type RLine = { key: string; itemId: string; itemName: string; baseUom: string | null; skuId: string | null; poId: string | null; poLineId: string | null; qtyBase: string; unitCost: string; lotNo: string; expiryDate: string; supplierBatchNo: string; productionDate: string; bestBeforeDate: string };
let keySeq = 0;
const newKey = () => `l${keySeq++}`;

// Finished Product / Work in Progress lots are always system-generated at
// commit time (never editable here); Stock Item / Raw Material get a
// suggested code pre-filled — accept it or overwrite with the supplier's own
// batch number.
function isFPWIP(it: any) { return ["FinishedProduct", "WorkInProgress"].includes(kindOf(it?.productType).kind); }

type PoLine = {
  lineId: string; itemId: string; skuId: string | null; itemName: string; skuLabel: string | null;
  baseUom: string | null; orderedBaseQty: number; receivedQty: number; remainingQty: number; unitCostBase: number;
  orderUom?: string | null; packLevel?: string | null; unitsPerOrderUnit?: number;
};
type OpenPo = {
  id: string; docNumber: string | null; partyId: string | null; partyLabel: string | null;
  currency: string | null; exchangeRate: number; issueDate: string | null; expiryDate: string | null; lines: PoLine[];
};
// A PO line's lots are captured in their own screen (LotCapture), but must
// still post as ONE receipt when several lines are received in the same
// visit — a DraftLine is what that screen hands back instead of posting
// directly: the computed payloadLines for just that line, held in the
// ReceiveDrawer until "Post receipt" combines every staged line into one
// POST (mirrors how AdhocReceive already builds one multi-line payload).
type DraftLine = {
  itemName: string; baseUom: string | null; qty: number; lines: any[];
  /** The receiver said the shortfall is not coming: close the line (with this reason) once the receipt has posted. */
  closeShort?: { code: string };
};

type LotRow = { key: string; qty: string; unitIdx: number; lotNo: string; expiryDate: string; supplierBatchNo: string; productionDate: string; bestBeforeDate: string };
let lotKeySeq = 0;
const newLotRow = (qty = "", unitIdx = 0): LotRow => ({ key: `lot${lotKeySeq++}`, qty, unitIdx, lotNo: "", expiryDate: "", supplierBatchNo: "", productionDate: "", bestBeforeDate: "" });
const lotQtyTotal = (rows: LotRow[]) => rows.reduce((s, r) => s + (Number(r.qty) || 0), 0);

/** "4 case" — a base quantity read back in the line's own order unit, when one is known. */
function packEquivalent(baseQty: number, orderUom?: string | null, unitsPerOrderUnit?: number): string | null {
  if (!orderUom || !unitsPerOrderUnit || unitsPerOrderUnit <= 1) return null;
  return `${fmt.qty(roundQty(baseQty / unitsPerOrderUnit))} ${orderUom}`;
}

/**
 * "20 case · 80 bag · 1,280 lb" — every pack level AND the supplier's own
 * unit read back from one base quantity, largest first. packEquivalent()
 * above only knows the single unit the PO line happened to be raised in; this
 * reads the full set orderOptions() already resolved (inner/outer packs plus
 * the supplier's own UoM), so a receiver sees the inner-pack count too, not
 * just the outer one.
 */
function packLadder(baseQty: number, opts: OrderOption[]): string | null {
  const parts = opts
    .filter(o => o.packLevel !== "base" && o.unitsPerOrderUnit > 0)
    .sort((a, b) => b.unitsPerOrderUnit - a.unitsPerOrderUnit)
    .map(o => `${fmt.qty(roundQty(baseQty / o.unitsPerOrderUnit))} ${o.orderUom}`);
  return parts.length ? parts.join(" · ") : null;
}

// A PO with nothing received yet is "Expected"; one line's receivedQty above
// zero moves the whole PO to "In progress" — it stays there until every line
// is fully received, at which point po-open stops returning it and it drops
// off both tabs (fully received receipts are visible only as GRNs on the
// Receiving page itself, per the product decision this drawer implements).
const isStarted = (po: OpenPo) => po.lines.some(l => l.receivedQty > QTY_EPSILON);

/**
 * Whole calendar days from today to `dateStr` (negative = past). Both sides
 * are literal YYYY-MM-DD strings read into Date.UTC purely as a calendar-day
 * counter — never `new Date(dateStr)`, which parses as UTC midnight and then
 * drifts a day in local rendering. See CLAUDE.md "a date is a date".
 */
function daysFromToday(dateStr: string): number {
  const [y1, m1, d1] = localToday().split("-").map(Number);
  const [y2, m2, d2] = dateStr.split("-").map(Number);
  return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000);
}

/** Overdue / due-soon badge for a PO's expected date — the colour coding a
 *  buyer scanning a long list actually needs, not just a plain date string. */
function poUrgency(po: OpenPo): "overdue" | "soon" | null {
  if (!po.expiryDate) return null;
  const d = daysFromToday(po.expiryDate);
  if (d < 0) return "overdue";
  if (d <= 2) return "soon";
  return null;
}

/** Global PO search — supplier, PO number, or any item/SKU on it, so a
 *  buyer who only remembers what they ordered can still find the PO. */
function matchesPoSearch(po: OpenPo, q: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  if ((po.partyLabel || "").toLowerCase().includes(needle)) return true;
  if ((po.docNumber || "").toLowerCase().includes(needle)) return true;
  return po.lines.some(l => l.itemName.toLowerCase().includes(needle) || (l.skuLabel || "").toLowerCase().includes(needle));
}

type View = { v: "hub" } | { v: "items"; poId: string } | { v: "lots"; poId: string; lineId: string } | { v: "adhoc" } | { v: "posted" };

/** What the "posted" screen shows: the receipt just made and what happened to the order. */
type PostedInfo = {
  id: string | null; receiptNo: string | null; supplier: string | null; poNo: string | null; date: string; deliveryNote: string;
  rows: { name: string; qty: number; uom: string | null }[];
  stillExpected: number; closedShort: number; closeFailed: number;
};

function ReceiveDrawer({ suppliers, items, onClose, onBillReceipt, onOpenReceipt }: {
  suppliers: any[]; items: any[]; onClose: () => void;
  onBillReceipt: (receiptId: string) => void; onOpenReceipt: (receiptId: string) => void;
}) {
  const [view, setView] = useState<View>({ v: "hub" });
  const [openPos, setOpenPos] = useState<OpenPo[] | null>(null);
  const [notice, setNotice] = useState("");
  const { locations } = useStockLocations();
  const [locationId, setLocationId] = useState("");
  useEffect(() => { if (!locationId && locations.length) setLocationId(defaultLocationId(locations)); }, [locations]);
  const [date, setDate] = useState(localToday());

  // Lines captured against a PO are staged here, per PO line id, until
  // "Post receipt" combines every staged line into ONE POST — see the
  // DraftLine comment above. Cleared on leaving the PO (back to hub) or
  // once the combined receipt actually posts.
  const [drafts, setDrafts] = useState<Record<string, DraftLine>>({});
  const [deliveryNote, setDeliveryNote] = useState("");   // supplier's delivery note / ASN no. (0114)
  const [posting, setPosting] = useState(false);
  const [postErr, setPostErr] = useState("");
  const [pendingMsg, setPendingMsg] = useState("");
  const [posted, setPosted] = useState<PostedInfo | null>(null);
  // Deliveries the supplier announced for the open PO, and the one this receipt is being counted from (0144).
  const [deliveries, setDeliveries] = useState<any[]>([]);
  const [deliveryId, setDeliveryId] = useState("");

  async function fetchPos(): Promise<OpenPo[]> {
    const r = await fetch(`/api/inventory/po-open`).then(x => x.json()).catch(() => []);
    const list: OpenPo[] = Array.isArray(r) ? r : [];
    setOpenPos(list);
    return list;
  }
  useEffect(() => { fetchPos(); }, []);

  const expected = (openPos ?? []).filter(po => !isStarted(po));
  const inProgress = (openPos ?? []).filter(isStarted);
  const selectedPo = (view.v === "items" || view.v === "lots") ? (openPos ?? []).find(p => p.id === view.poId) ?? null : null;
  const selectedLine = view.v === "lots" ? selectedPo?.lines.find(l => l.lineId === view.lineId) ?? null : null;

  function openPo(po: OpenPo) {
    setNotice(""); setDrafts({}); setDeliveryNote(""); setPostErr(""); setPendingMsg(""); setDeliveryId(""); setDeliveries([]);
    setView({ v: "items", poId: po.id });
    fetch(`/api/inventory/expected-deliveries?poId=${po.id}&state=expected`).then(x => x.json()).then(r => setDeliveries(Array.isArray(r) ? r : [])).catch(() => setDeliveries([]));
  }
  function backToHub() { setNotice(""); setDrafts({}); setDeliveryNote(""); setPostErr(""); setPendingMsg(""); setPosted(null); setDeliveryId(""); setDeliveries([]); setView({ v: "hub" }); }

  /** Stage what the supplier announced. Still a claim: the receiver opens any line to correct the count. */
  function useDelivery(d: any) {
    if (!selectedPo) return;
    const { drafts: pre, skipped, over } = prefillFromDelivery(d.lines ?? [], selectedPo.id, selectedPo.lines);
    setDrafts(pre as Record<string, DraftLine>);
    setDeliveryNote(d.reference ?? "");
    setDeliveryId(d.id);
    setPostErr("");
    const parts = [`Filled from ${d.reference ? `delivery ${d.reference}` : "the announced delivery"}. Count the goods and open any item to correct it.`];
    if (skipped) parts.push(`${skipped} announced line${skipped === 1 ? " is" : "s are"} for items this order no longer expects and ${skipped === 1 ? "was" : "were"} left out.`);
    if (over.length) parts.push(`More than still expected: ${over.join(", ")}.`);
    setNotice(parts.join(" "));
  }
  function clearDelivery() { setDrafts({}); setDeliveryNote(""); setDeliveryId(""); setNotice(""); }

  function stageLine(lineId: string, draft: DraftLine) { setPostErr(""); setDrafts(d => ({ ...d, [lineId]: draft })); }
  function removeDraft(lineId: string) { setDrafts(d => { const n = { ...d }; delete n[lineId]; return n; }); }

  /**
   * "Everything arrived as ordered": stage every line not yet counted at the
   * full quantity still expected. No lot number is sent, so the server assigns
   * the next one exactly as it does for a lot left blank in the lot screen.
   */
  function allArrived() {
    if (!selectedPo) return;
    setPostErr("");
    setDrafts(d => {
      const n = { ...d };
      for (const l of selectedPo.lines) {
        if (n[l.lineId] || l.remainingQty <= QTY_EPSILON) continue;
        n[l.lineId] = {
          itemName: l.itemName, baseUom: l.baseUom, qty: l.remainingQty,
          lines: [{
            itemId: l.itemId, skuId: l.skuId, poId: selectedPo.id, poLineId: l.lineId, description: l.itemName,
            qtyBase: l.remainingQty, unitCost: l.unitCostBase, lotNo: null, expiryDate: null,
            supplierBatchNo: null, productionDate: null, bestBeforeDate: null,
          }],
        };
      }
      return n;
    });
  }

  async function postReceipt() {
    if (!selectedPo) return;
    const draftEntries = Object.entries(drafts);
    const allLines = draftEntries.flatMap(([, d]) => d.lines);
    if (!allLines.length) return;
    setPosting(true); setPostErr("");
    const r = await fetch(`/api/inventory/receiving`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      supplierId: selectedPo.partyId, supplierLabel: selectedPo.partyLabel, receiptDate: date,
      currency: selectedPo.currency, exchangeRate: selectedPo.exchangeRate, locationId: locationId || null, lines: allLines,
      deliveryNoteNo: deliveryNote.trim() || null, expectedDeliveryId: deliveryId || null,
    }) });
    const d = await r.json().catch(() => ({}));
    setPosting(false);
    if (!r.ok) { setPostErr(d?.error || "Could not post receipt."); return; }
    if (d.pending) { setPendingMsg("This receipt exceeds your org's approval threshold and has been submitted for approval — nothing has posted yet. See Approvals."); return; }

    // "It is not coming": closed only AFTER the receipt has posted, so a failed
    // receipt never leaves a line closed with nothing received against it. A
    // failure here is reported, never allowed to undo the receipt.
    const closing = draftEntries.filter(([, dr]) => dr.closeShort);
    let closeFailed = 0;
    for (const [lineId, dr] of closing) {
      const cr = await fetch(`/api/inventory/po-lines/${lineId}/close`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: dr.closeShort!.code }),
      }).catch(() => null);
      if (!cr || !cr.ok) closeFailed++;
    }

    const doneRows = draftEntries.map(([, dr]) => ({ name: dr.itemName, qty: dr.qty, uom: dr.baseUom }));
    setDrafts({}); setDeliveryId(""); setDeliveries(ds => ds.filter(x => x.id !== deliveryId));
    const fresh = await fetchPos();
    const still = fresh.find(p => p.id === selectedPo.id);
    setPosted({
      id: d.id ?? null, receiptNo: d.receiptNo ?? null, supplier: selectedPo.partyLabel, poNo: selectedPo.docNumber, date,
      deliveryNote: deliveryNote.trim(), rows: doneRows,
      stillExpected: still ? still.lines.filter(l => l.remainingQty > QTY_EPSILON).length : 0,
      closedShort: closing.length - closeFailed, closeFailed,
    });
    setView({ v: "posted" });
  }

  // xl, not wide (max-w-lg) — the lot row's Qty column now holds a combined
  // qty+unit control (QtyUnitField), which was being squeezed to near-zero
  // width in a 512px drawer, so the selected unit was invisible once picked.
  // form-kit.tsx's own Drawer doc comment: "xl is for grids — five columns of
  // cells do not fit in 32rem."
  return (
    <Drawer title="Receive stock" onClose={onClose} size="xl" pad={false}>
      {view.v === "hub" && (
          <ReceiveHub
            expected={expected} inProgress={inProgress} loaded={openPos !== null} notice={notice}
            onOpenPo={openPo} onAdhoc={() => setView({ v: "adhoc" })}
          />
        )}
        {view.v === "items" && selectedPo && (
          <ItemsHub po={selectedPo} notice={notice} onBack={backToHub}
            onOpenLine={(lineId) => setView({ v: "lots", poId: selectedPo.id, lineId })}
            drafts={drafts} onRemoveDraft={removeDraft} onAllArrived={allArrived}
            date={date} setDate={setDate} locationId={locationId} setLocationId={setLocationId} locations={locations}
            deliveryNote={deliveryNote} setDeliveryNote={setDeliveryNote}
            deliveries={deliveries} deliveryId={deliveryId} onUseDelivery={useDelivery} onClearDelivery={clearDelivery}
            posting={posting} postErr={postErr} pendingMsg={pendingMsg} onPost={postReceipt}
            onClosed={async (msg) => {
              const fresh = await fetchPos();
              const stillOpen = fresh.find(p => p.id === selectedPo.id);
              setNotice(msg);
              setView(stillOpen ? { v: "items", poId: stillOpen.id } : { v: "hub" });
            }} />
        )}
        {view.v === "lots" && selectedPo && selectedLine && (
          <LotCapture
            po={selectedPo} line={selectedLine} items={items}
            draft={drafts[selectedLine.lineId]} onStage={stageLine}
            usedLots={Object.entries(drafts).filter(([id]) => id !== selectedLine.lineId).flatMap(([, d]) => d.lines.map((l: any) => l.lotNo || "")).filter(Boolean)}
            onBack={() => setView({ v: "items", poId: selectedPo.id })}
          />
        )}
        {view.v === "adhoc" && (
          <AdhocReceive suppliers={suppliers} items={items} locationId={locationId} setLocationId={setLocationId} locations={locations}
            onBack={backToHub}
            onPosted={async (msg) => { await fetchPos(); setNotice(msg); setView({ v: "hub" }); }}
          />
        )}
        {view.v === "posted" && posted && (
          <PostedScreen info={posted} onAnother={backToHub} onDone={onClose}
            onBill={() => { if (posted.id) onBillReceipt(posted.id); }}
            onOpen={() => { if (posted.id) onOpenReceipt(posted.id); }} />
        )}
    </Drawer>
  );
}

/* ------------------------------- Step header ---------------------------- */

/** Where the receiver is: choose the order, count it, post it. 4 = all three done. */
function StepHeader({ step }: { step: 1 | 2 | 3 | 4 }) {
  const steps = ["Choose order", "Count items", "Post receipt"];
  return (
    <ol className="flex items-center gap-2.5 text-[12px] font-medium">
      {steps.map((label, i) => {
        const n = i + 1;
        const done = n < step || step === 4;
        const now = n === step;
        return (
          <li key={label} className={`flex items-center gap-2 ${i < steps.length - 1 ? "flex-1" : ""}`} aria-current={now ? "step" : undefined}>
            <span className={`w-[22px] h-[22px] rounded-full flex items-center justify-center text-[12px] font-semibold shrink-0 ${done ? "bg-emerald-600 text-white" : now ? "bg-primary text-white" : "border border-stone-500 text-stone-400"}`}>
              {done ? <Check size={12} strokeWidth={3} /> : n}
            </span>
            <span className={done ? "text-emerald-400" : now ? "text-stone-100" : "text-stone-400"}>{label}</span>
            {i < steps.length - 1 && <span aria-hidden="true" className={`flex-1 h-px ${done ? "bg-emerald-600" : "bg-stone-700"}`} />}
          </li>
        );
      })}
    </ol>
  );
}

/* --------------------------------- Posted ------------------------------- */

function PostedScreen({ info, onAnother, onBill, onOpen, onDone }: {
  info: PostedInfo; onAnother: () => void; onBill: () => void; onOpen: () => void; onDone: () => void;
}) {
  return (
    <>
      <div className="sticky top-0 z-10 bg-stone-900 px-5 pt-4 pb-3 border-b border-stone-800">
        <StepHeader step={4} />
      </div>
      <div className="p-5 space-y-5">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-full bg-emerald-500/15 flex items-center justify-center shrink-0"><Check size={24} className="text-emerald-400" /></div>
          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-stone-100">Receipt {info.receiptNo || ""} posted</div>
            <div className="text-[12px] text-stone-400 mt-0.5">
              {[info.supplier, info.poNo, fmt.shortDate(info.date), info.deliveryNote ? `note ${info.deliveryNote}` : ""].filter(Boolean).join(" · ")}
            </div>
          </div>
        </div>

        <div className="rounded-lg border border-stone-800 overflow-hidden bg-stone-900">
          <table className="w-full text-[13px]">
            <thead>
              <tr className="bg-stone-900/60 border-b border-stone-800 text-[12px] text-stone-400">
                <th scope="col" className="text-left font-semibold px-4 py-2.5">Item</th>
                <th scope="col" className="text-right font-semibold px-4 py-2.5">Into stock</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-800/80">
              {info.rows.map((r, i) => (
                <tr key={i}>
                  <td className="px-4 py-2.5 text-stone-100 font-medium">{r.name}</td>
                  <td className="px-4 py-2.5 text-right tabular-nums text-stone-300">{fmt.qty(r.qty)} {r.uom || ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {info.stillExpected > 0 && (
          <div className="text-[13px] text-stone-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-4 py-3 leading-relaxed">
            {info.poNo || "The order"} stays open. {info.stillExpected} item{info.stillExpected > 1 ? "s are" : " is"} still expected and will show as part received.
          </div>
        )}
        {info.closedShort > 0 && (
          <div className="text-[13px] text-stone-300 bg-stone-800/60 border border-stone-700 rounded-lg px-4 py-3">
            {info.closedShort} item{info.closedShort > 1 ? "s" : ""} will no longer be expected on {info.poNo || "the order"}.
          </div>
        )}
        {info.closeFailed > 0 && (
          <div className="text-[13px] text-rose-300 bg-rose-950/30 border border-rose-900 rounded-lg px-4 py-3">
            The receipt posted, but {info.closeFailed} item{info.closeFailed > 1 ? "s" : ""} could not be marked as not coming. Use "Stop expecting…" on the order.
          </div>
        )}

        <div className="space-y-2.5">
          <div className="text-[11.5px] font-semibold text-stone-500 uppercase tracking-wide">What next</div>
          <button onClick={onBill} disabled={!info.id}
            className="w-full text-left rounded-lg bg-primary hover:bg-primary-hover text-white px-4 py-3 flex items-center gap-3 disabled:opacity-60">
            <span className="flex-1 min-w-0">
              <span className="block text-[15px] font-semibold">Create the bill for this receipt</span>
              <span className="block text-[12px] text-white/75 mt-0.5">Have the supplier's invoice? Match it now.</span>
            </span>
            <ChevronRight size={16} className="shrink-0" />
          </button>
          <div className="grid grid-cols-2 gap-2.5">
            <button onClick={onAnother} className="h-11 rounded-lg border border-stone-600 text-[13px] font-medium text-stone-200 hover:bg-stone-800">Receive another delivery</button>
            <button onClick={onOpen} disabled={!info.id} className="h-11 rounded-lg border border-stone-600 text-[13px] font-medium text-stone-200 hover:bg-stone-800 disabled:opacity-60">Open the receipt</button>
          </div>
        </div>
      </div>
      <div className="sticky bottom-0 z-10 bg-stone-900 border-t border-stone-800 px-5 py-3.5 flex items-center gap-3">
        <p className="flex-1 text-[12px] text-stone-400">Made a mistake? The receipt can be corrected from the list.</p>
        <button onClick={onDone} className="h-11 px-5 rounded-lg border border-stone-600 text-[13px] font-medium text-stone-200 hover:bg-stone-800">Done</button>
      </div>
    </>
  );
}

/* ------------------------------- Hub: PO cards -------------------------- */

/** Days from today to the PO's expected date; null when it has none. */
const poDueIn = (po: OpenPo): number | null => (po.expiryDate ? daysFromToday(po.expiryDate) : null);

/** How much of the order has arrived, 0-1: each open line's share, averaged, so a line of 5 kg and a line of 5,000 units count alike. */
function receivedFraction(po: OpenPo): number {
  const parts = po.lines.filter(l => l.orderedBaseQty > QTY_EPSILON).map(l => Math.min(1, l.receivedQty / l.orderedBaseQty));
  return parts.length ? parts.reduce((s, x) => s + x, 0) / parts.length : 0;
}

const dueLabel = (d: number) => d < 0 ? `${-d} day${d === -1 ? "" : "s"} late` : d === 0 ? "Due today" : d === 1 ? "Due tomorrow" : `Due in ${d} days`;

type HubFilter = "all" | "overdue" | "week" | "part";

function ReceiveHub({ expected, inProgress, loaded, notice, onOpenPo, onAdhoc }: {
  expected: OpenPo[]; inProgress: OpenPo[]; loaded: boolean; notice: string;
  onOpenPo: (po: OpenPo) => void; onAdhoc: () => void;
}) {
  const all = useMemo(() => [...expected, ...inProgress], [expected, inProgress]);
  // Global search across the whole list — a shop with 100+ open POs can't
  // scroll to find one, so this is the real affordance.
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<HubFilter>("all");

  const inWeek = (po: OpenPo) => { const d = poDueIn(po); return d !== null && d >= 0 && d <= 7; };
  const isLate = (po: OpenPo) => { const d = poDueIn(po); return d !== null && d < 0; };
  const counts = { overdue: all.filter(isLate).length, week: all.filter(inWeek).length, part: inProgress.length };

  const visible = useMemo(() => all
    .filter(po => matchesPoSearch(po, q))
    .filter(po => filter === "overdue" ? isLate(po) : filter === "week" ? inWeek(po) : filter === "part" ? isStarted(po) : true)
    .sort((a, b) => (a.expiryDate ?? "9999-12-31").localeCompare(b.expiryDate ?? "9999-12-31")),
  [all, q, filter]);

  // Grouped by urgency, most urgent first, so the order that arrived late is at the top.
  const groups = useMemo(() => {
    const late = visible.filter(isLate), week = visible.filter(inWeek);
    const later = visible.filter(po => { const d = poDueIn(po); return d !== null && d > 7; });
    const none = visible.filter(po => poDueIn(po) === null);
    return [
      { key: "overdue", title: "Overdue", danger: true, pos: late },
      { key: "week", title: "Due this week", danger: false, pos: week },
      { key: "later", title: "Later", danger: false, pos: later },
      { key: "none", title: "No date", danger: false, pos: none },
    ].filter(g => g.pos.length > 0);
  }, [visible]);

  const tile = (key: HubFilter, label: string, n: number, danger = false) => {
    const on = filter === key;
    return (
      <button key={key} onClick={() => setFilter(on ? "all" : key)} aria-pressed={on}
        className={`text-left rounded-lg border px-3.5 py-3 transition-colors ${on ? "border-stone-500 bg-stone-800" : "border-stone-800 bg-stone-900 hover:bg-stone-800/50"}`}>
        <div className={`text-[20px] font-semibold tabular-nums ${danger && n > 0 ? "text-rose-400" : "text-stone-100"}`}>{n}</div>
        <div className="text-[12px] text-stone-400">{label}</div>
      </button>
    );
  };

  return (
    <>
      <div className="sticky top-0 z-10 bg-stone-900 px-5 pt-4 pb-3 border-b border-stone-800 space-y-3">
        <StepHeader step={1} />
        <div className="grid grid-cols-3 gap-2.5">
          {tile("overdue", "Overdue", counts.overdue, true)}
          {tile("week", "Due this week", counts.week)}
          {tile("part", "Part received", counts.part)}
        </div>
        <div className="relative">
          <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-500 pointer-events-none" />
          <input
            value={q} onChange={e => setQ(e.target.value)} aria-label="Search orders"
            placeholder="Search supplier, PO number, or item…"
            className="w-full h-11 rounded-lg bg-stone-800/70 border border-transparent pl-9 pr-8 text-[13px] text-stone-100 placeholder:text-stone-500 outline-none focus:border-stone-600 focus:bg-stone-800 transition-colors"
          />
          {q && (
            <button onClick={() => setQ("")} aria-label="Clear search" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-500 hover:text-stone-300">
              <X size={14} />
            </button>
          )}
        </div>
      </div>
      <div className="p-5 space-y-5">
        {notice && <div className="text-[12.5px] text-emerald-300 bg-emerald-950/30 border border-emerald-900 rounded-lg px-3 py-2">{notice}</div>}
        {!loaded && <p className="text-[13px] text-stone-500 text-center py-10">Loading open purchase orders…</p>}
        {loaded && all.length === 0 && (
          <p className="text-[13px] text-stone-500 text-center py-10">No open purchase orders are waiting to be received.</p>
        )}
        {loaded && all.length > 0 && visible.length === 0 && (
          <p className="text-[13px] text-stone-500 text-center py-10">{q ? `No purchase orders match "${q}".` : "No orders in this group."}</p>
        )}
        {groups.map(g => (
          <section key={g.key} className="space-y-2">
            <h2 className={`text-[11px] font-semibold uppercase tracking-wider ${g.danger ? "text-rose-400" : "text-stone-400"}`}>{g.title}</h2>
            <div className="space-y-2">
              {g.pos.map(po => {
                const d = poDueIn(po);
                const started = isStarted(po);
                const pct = started ? Math.round(receivedFraction(po) * 100) : null;
                const names = po.lines.slice(0, 3).map(l => l.itemName).join(", ") + (po.lines.length > 3 ? ` +${po.lines.length - 3} more` : "");
                const chip = d === null ? null
                  : d < 0 ? { text: dueLabel(d), cls: "bg-rose-500/15 text-rose-400 border-transparent" }
                  : d <= 2 ? { text: dueLabel(d), cls: "bg-amber-500/15 text-amber-400 border-transparent" }
                  : { text: d <= 7 ? dueLabel(d) : fmt.shortDate(po.expiryDate!), cls: "text-stone-300 border-stone-700" };
                return (
                  <button key={po.id} onClick={() => onOpenPo(po)}
                    className="w-full flex items-center gap-3.5 rounded-lg border border-stone-800 bg-stone-900 hover:bg-stone-800/40 active:bg-stone-800/70 px-4 py-3.5 transition-colors text-left">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline gap-2">
                        <span className="text-[15px] font-semibold text-stone-100 truncate">{po.partyLabel || "Unknown supplier"}</span>
                        <span className="text-[12px] text-stone-400 font-mono shrink-0">{po.docNumber || po.id.slice(0, 8)}</span>
                      </div>
                      <div className="text-[13px] text-stone-400 truncate mt-0.5">{names}</div>
                      {pct !== null && (
                        <div className="flex items-center gap-2.5 mt-2">
                          <span aria-hidden="true" className="flex-1 h-1 rounded-full bg-stone-800 overflow-hidden"><span className="block h-full bg-emerald-600" style={{ width: `${pct}%` }} /></span>
                          <span className="text-[12px] text-stone-400 shrink-0">{pct}% received</span>
                        </div>
                      )}
                    </div>
                    {chip && <span className={`text-[12px] font-medium px-2.5 py-0.5 rounded-full border whitespace-nowrap ${chip.cls}`}>{chip.text}</span>}
                    <ChevronRight size={16} className="text-stone-500 shrink-0" />
                  </button>
                );
              })}
            </div>
          </section>
        ))}
      </div>
      <div className="sticky bottom-0 z-10 bg-stone-900 border-t border-stone-800 px-5 py-3.5 flex items-center justify-between gap-4">
        <span className="text-[13px] text-stone-400">Goods arrived with no order?</span>
        <button onClick={onAdhoc} className="flex items-center gap-1.5 h-11 text-[13px] font-medium text-stone-200 border border-stone-600 hover:bg-stone-800 rounded-lg px-4 transition-colors">
          <Plus size={15} /> Receive without a PO
        </button>
      </div>
    </>
  );
}

/** Pinned primary/cancel pair in the pill shape native iOS/Android bottom
 *  action bars use — kept local to this drawer rather than changed on the
 *  shared `DrawerFooter`, which every other screen's drawer still uses. */
function PillFooter({ saving, onClose, onSave, saveLabel = "Save", err, pendingMsg, saveDisabled }: {
  saving: boolean; onClose: () => void; onSave: () => void; saveLabel?: string;
  err?: string | null; pendingMsg?: string; saveDisabled?: boolean;
}) {
  if (pendingMsg) {
    return (
      <div className="flex items-center gap-2">
        <p className="flex-1 text-[12px] text-stone-400 leading-snug">{pendingMsg}</p>
        <button onClick={onClose} className="text-[13px] font-semibold bg-stone-800 text-stone-200 rounded-full px-5 py-2.5 hover:bg-stone-700">Done</button>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-2">
      {err ? <p className="flex-1 text-[12px] text-rose-400 leading-snug">{err}</p> : <div className="flex-1" />}
      <button onClick={onClose} className="text-[13px] font-medium text-stone-300 px-4 py-2.5 rounded-full hover:bg-stone-800">Cancel</button>
      <button onClick={onSave} disabled={saving || saveDisabled}
        className="flex items-center gap-1.5 text-[13px] font-semibold bg-primary text-white rounded-full px-5 py-2.5 hover:bg-primary-hover disabled:opacity-60 shrink-0">
        {saving ? <Loader size={14} className="animate-spin" /> : <Check size={14} />} {saveLabel}
      </button>
    </div>
  );
}

/* --------------------------- PO drilldown: items ------------------------- */

function ItemsHub({ po, notice, onBack, onOpenLine, onClosed, drafts, onRemoveDraft, onAllArrived, date, setDate, locationId, setLocationId, locations, deliveryNote, setDeliveryNote, deliveries, deliveryId, onUseDelivery, onClearDelivery, posting, postErr, pendingMsg, onPost }: {
  po: OpenPo; notice: string; onBack: () => void; onOpenLine: (lineId: string) => void; onClosed: (msg: string) => void;
  drafts: Record<string, DraftLine>; onRemoveDraft: (lineId: string) => void; onAllArrived: () => void;
  date: string; setDate: (d: string) => void; locationId: string; setLocationId: (id: string) => void; locations: any[];
  deliveryNote: string; setDeliveryNote: (v: string) => void;
  deliveries: any[]; deliveryId: string; onUseDelivery: (d: any) => void; onClearDelivery: () => void;
  posting: boolean; postErr: string; pendingMsg: string; onPost: () => void;
}) {
  // The same "Stop expecting this item" drawer the Purchase Orders list uses —
  // one reason list, one set of consequences, whichever screen you close from.
  const [closingLine, setClosingLine] = useState<PoLine | null>(null);
  const closeLine = (l: PoLine) => setClosingLine(l);
  const stagedCount = Object.keys(drafts).length;
  const [q, setQ] = useState("");
  const filteredLines = useMemo(() => {
    if (!q) return po.lines;
    const needle = q.toLowerCase();
    return po.lines.filter(l => l.itemName.toLowerCase().includes(needle) || (l.skuLabel || "").toLowerCase().includes(needle));
  }, [po.lines, q]);
  const allStaged = po.lines.length > 0 && po.lines.every(l => drafts[l.lineId] || l.remainingQty <= QTY_EPSILON);
  const pct = po.lines.length ? Math.round((stagedCount / po.lines.length) * 100) : 0;
  return (
    <>
      <div className="sticky top-0 z-10 bg-stone-900 px-5 pt-4 pb-3 border-b border-stone-800 space-y-3">
        <button onClick={onBack} className="flex items-center gap-0.5 text-[13px] font-medium text-cyan-400 hover:text-cyan-300 -ml-1">
          <ChevronLeft size={16} /> All open purchase orders
        </button>
        <div className="flex items-center gap-2.5">
          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-stone-100 truncate">{po.partyLabel || "Unknown supplier"}</div>
            <div className="text-[12px] text-stone-400 font-mono">{po.docNumber || po.id.slice(0, 8)}{po.expiryDate ? ` · expected ${fmt.shortDate(po.expiryDate)}` : ""}</div>
          </div>
        </div>
        <StepHeader step={2} />
      </div>
      <div className="p-5 space-y-5">
        {notice && <div className="text-[12.5px] text-emerald-300 bg-emerald-950/30 border border-emerald-900 rounded-lg px-3 py-2">{notice}</div>}

        {deliveries.length > 0 && (
          <div className="rounded-lg border border-cyan-900/60 bg-cyan-950/20 px-3.5 py-3 space-y-2">
            <div className="text-[12px] font-semibold text-cyan-300 flex items-center gap-1.5"><Truck size={13} /> The supplier announced {deliveries.length === 1 ? "a delivery" : `${deliveries.length} deliveries`} for this order</div>
            {deliveries.map(d => {
              const using = d.id === deliveryId;
              return (
                <div key={d.id} className="flex items-center justify-between gap-3 text-[12.5px]">
                  <span className="text-stone-300 min-w-0 truncate">
                    {d.reference || "No reference"}{d.expectedDate ? ` · due ${fmt.shortDate(d.expectedDate)}` : ""} · {d.lines.length} line{d.lines.length === 1 ? "" : "s"}{d.packages.length ? ` · ${d.packages.length} SSCC` : ""}{d.source === "asn" ? " · ASN" : ""}
                  </span>
                  {using
                    ? <button onClick={onClearDelivery} className="h-8 px-3 rounded-md border border-stone-600 text-[12px] text-stone-300 hover:bg-stone-800 shrink-0">Clear</button>
                    : <button onClick={() => onUseDelivery(d)} className="h-8 px-3 rounded-md bg-cyan-700 hover:bg-cyan-600 text-white text-[12px] font-medium shrink-0">Fill from this delivery</button>}
                </div>
              );
            })}
          </div>
        )}

        {/* Asked once for the whole delivery, not per item. */}
        <div className="grid grid-cols-3 gap-3">
          <Field label="Received on"><input type="date" className={controlInset} value={date} onChange={e => setDate(e.target.value)} /></Field>
          <LocationField label="Into location" value={locationId} onChange={setLocationId} locations={locations} />
          <Field label="Delivery note no." hint="The paperwork it arrived with.">
            <input value={deliveryNote} onChange={e => setDeliveryNote(e.target.value)} maxLength={64} className={controlInset} placeholder="e.g. DN-50421" />
          </Field>
        </div>

        <div className="flex items-center justify-between gap-3">
          <h2 className="text-[11px] font-semibold text-stone-400 uppercase tracking-wider">Items on this order</h2>
          <button onClick={onAllArrived} disabled={allStaged}
            className="h-9 px-3 rounded-lg border border-stone-600 text-[12px] font-medium text-stone-200 hover:bg-stone-800 disabled:opacity-50">
            Everything arrived as ordered
          </button>
        </div>
        {po.lines.length > 6 && (
          <div className="relative">
            <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-stone-500 pointer-events-none" />
            <input
              value={q} onChange={e => setQ(e.target.value)} aria-label="Search items"
              placeholder={`Search ${po.lines.length} items…`}
              className="w-full h-11 rounded-lg bg-stone-800/70 border border-transparent pl-9 pr-8 text-[13px] text-stone-100 placeholder:text-stone-500 outline-none focus:border-stone-600 focus:bg-stone-800 transition-colors"
            />
            {q && (
              <button onClick={() => setQ("")} aria-label="Clear search" className="absolute right-2.5 top-1/2 -translate-y-1/2 text-stone-500 hover:text-stone-300">
                <X size={14} />
              </button>
            )}
          </div>
        )}
        {q && filteredLines.length === 0 && (
          <p className="text-[13px] text-stone-500 text-center py-10">No items match "{q}".</p>
        )}
        <div className="space-y-2.5">
          {filteredLines.map(l => {
            const started = l.receivedQty > QTY_EPSILON;
            const staged = drafts[l.lineId];
            const short = staged ? l.remainingQty - staged.qty > QTY_EPSILON : false;
            return (
              <article key={l.lineId} className={`rounded-lg border ${staged ? "border-emerald-700/50 bg-emerald-500/5" : "border-stone-800 bg-stone-900"}`}>
                <button onClick={() => onOpenLine(l.lineId)}
                  className="w-full flex items-center gap-3 px-4 py-3.5 hover:bg-stone-800/30 transition-colors text-left rounded-lg">
                  <span className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 ${staged ? "bg-emerald-500/15 text-emerald-400" : "border border-dashed border-stone-500"}`}>
                    {staged && <Check size={14} strokeWidth={3} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[15px] font-semibold text-stone-100 truncate">{l.itemName}</span>
                    {staged ? (
                      <span className={`block text-[13px] mt-0.5 font-medium ${short ? "text-amber-400" : "text-emerald-400"}`}>
                        Counted {fmt.qty(staged.qty)} {staged.baseUom || ""}
                        {short ? ` of ${fmt.qty(l.remainingQty)}${staged.closeShort ? " · rest not coming" : " · rest still coming"}` : " · all of it"}
                      </span>
                    ) : (
                      <span className="block text-[13px] text-stone-400 mt-0.5">
                        {l.skuLabel ? `${l.skuLabel} · ` : ""}Expected <span className="text-stone-200">{fmt.qty(l.remainingQty)}</span> {l.baseUom || ""}
                        {packEquivalent(l.remainingQty, l.orderUom, l.unitsPerOrderUnit) && ` (${packEquivalent(l.remainingQty, l.orderUom, l.unitsPerOrderUnit)})`}
                        {started ? ` · ${fmt.qty(l.receivedQty)} already in` : ""}
                      </span>
                    )}
                  </span>
                  <span className="text-[13px] font-medium text-cyan-400 shrink-0">{staged ? "Change" : "Count"}</span>
                  <ChevronRight size={16} className="text-stone-500 shrink-0" />
                </button>
                <div className="pl-14 pr-4 pb-2.5 -mt-1 flex items-center justify-between">
                  <button onClick={() => closeLine(l)} className="text-[12px] text-stone-400 hover:text-rose-400">
                    Not coming? Stop expecting it
                  </button>
                  {staged && (
                    <button onClick={() => onRemoveDraft(l.lineId)} className="text-[12px] text-stone-400 hover:text-rose-400">
                      Remove count
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      </div>
      <div className="sticky bottom-0 z-10 bg-stone-900 border-t border-stone-800 px-5 py-3.5 space-y-3">
        <div className="flex items-center gap-3 text-[12px] text-stone-300">
          <span className="shrink-0">{stagedCount} of {po.lines.length} item{po.lines.length === 1 ? "" : "s"} counted</span>
          <span aria-hidden="true" className="flex-1 h-1 rounded-full bg-stone-800 overflow-hidden"><span className="block h-full bg-emerald-600" style={{ width: `${pct}%` }} /></span>
        </div>
        <PillFooter
          saving={posting} onClose={onBack} onSave={onPost}
          saveLabel={stagedCount > 0 ? `Post receipt (${stagedCount} item${stagedCount > 1 ? "s" : ""})` : "Post receipt"}
          saveDisabled={stagedCount === 0} err={postErr} pendingMsg={pendingMsg}
        />
      </div>
      {closingLine && (
        <ClosePoLineDrawer currency={po.currency} onClose={() => setClosingLine(null)}
          line={{
            id: closingLine.lineId, name: closingLine.itemName, orderUom: closingLine.baseUom, baseUom: closingLine.baseUom,
            qty: closingLine.orderedBaseQty, receivedOrder: closingLine.receivedQty, balanceOrder: closingLine.remainingQty,
            balanceBase: closingLine.remainingQty, rate: closingLine.unitCostBase,
          }}
          onDone={m => { setClosingLine(null); onClosed(m); }} />
      )}
    </>
  );
}

/* ----------------------------- Item: lot capture -------------------------- */

function LotCapture({ po, line, items, draft, usedLots, onStage, onBack }: {
  po: OpenPo; line: PoLine; items: any[];
  /** Lot numbers already staged on OTHER lines of this receipt. */
  usedLots: string[];
  draft?: DraftLine; onStage: (lineId: string, draft: DraftLine) => void; onBack: () => void;
}) {
  const item = items.find(i => i.id === line.itemId);
  const fpwip = isFPWIP(item);
  // Reopening a line already staged for this receipt resumes exactly what
  // was entered — qty is kept in base units (same convention every fresh
  // row uses), so the unit picker below re-displays it correctly once
  // unitOpts loads.
  const [rows, setRows] = useState<LotRow[]>(() => {
    if (draft?.lines?.length) {
      return draft.lines.map((l: any, i: number) => ({
        key: `l${i}`, qty: String(l.qtyBase), unitIdx: 0, lotNo: l.lotNo || "", expiryDate: l.expiryDate || "",
        supplierBatchNo: l.supplierBatchNo || "", productionDate: l.productionDate || "", bestBeforeDate: l.bestBeforeDate || "",
      }));
    }
    return [newLotRow(String(line.remainingQty))];
  });
  const [moreFor, setMoreFor] = useState<Record<string, boolean>>({});
  const [err, setErr] = useState("");
  // When less than expected arrived: is the rest still coming, or should the
  // order stop expecting it? Applied only after the receipt has posted.
  const [shortAction, setShortAction] = useState<"keep" | "close">(draft?.closeShort ? "close" : "keep");
  const [closeCode, setCloseCode] = useState(draft?.closeShort?.code ?? "supplier_cannot_deliver");

  // Let the receiver count each LOT in whichever pack level is actually in
  // front of them — the first few pallets might arrive by the case, the last
  // partial one by the bag, or even loose at the base unit. So the unit choice
  // lives per ROW, not once for the whole line. Scoped to this PO's supplier,
  // same rule orderOptions already enforces for ordering (one vendor's "bag"
  // isn't another's). Each new row defaults to whatever unit the PO line was
  // actually raised in — or, once a row exists, whatever the previous row used.
  const [unitOpts, setUnitOpts] = useState<OrderOption[]>([]);
  const perOf = (idx: number) => { const u = unitOpts[idx]; return u?.unitsPerOrderUnit && u.unitsPerOrderUnit > 0 ? u.unitsPerOrderUnit : 1; };
  useEffect(() => {
    fetch(`/api/inventory/items/${line.itemId}`).then(r => r.json()).then(r => {
      const opts = orderOptions(item?.baseUom ?? line.baseUom ?? null, r?.supplierSkus ?? [], po.partyId || "");
      setUnitOpts(opts);
      const match = line.packLevel ? opts.findIndex(o => o.packLevel === line.packLevel) : -1;
      const def = match >= 0 ? match : 0;
      // Only the still-pristine rows from before options loaded get the
      // matched default — a user who has already touched the picker (unlikely
      // in the brief window before this resolves, but possible) keeps their choice.
      setRows(rs => rs.map(r => r.unitIdx === 0 ? { ...r, unitIdx: def } : r));
    }).catch(() => setUnitOpts([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line.lineId]);

  useEffect(() => {
    // A reopened staged line already has its own lot numbers — a fresh
    // suggestion here would silently overwrite what was staged.
    if (fpwip || draft?.lines?.length) return;
    // One suggestion for the single starting row — accept it or overwrite.
    suggestLot(usedLots).then(code => {
      if (code) setRows(rs => rs.map((r, i) => i === 0 ? { ...r, lotNo: code } : r));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [line.lineId]);

  function update(key: string, patch: Partial<LotRow>) { setRows(rs => rs.map(r => r.key === key ? { ...r, ...patch } : r)); }
  async function addRow() {
    const remaining = Math.max(0, line.remainingQty - lotQtyTotal(rows));
    const unitIdx = rows[rows.length - 1]?.unitIdx ?? 0;
    const row = newLotRow(remaining > 0 ? String(remaining) : "", unitIdx);
    setRows(rs => [...rs, row]);
    if (!fpwip) {
      const code = await suggestLot([...usedLots, ...rows.map(r => r.lotNo)]);
      if (code) update(row.key, { lotNo: code });
    }
  }
  function removeRow(key: string) { setRows(rs => rs.filter(r => r.key !== key)); }

  const total = lotQtyTotal(rows);
  const over = total - line.remainingQty > QTY_EPSILON;
  const short = total > QTY_EPSILON && line.remainingQty - total > QTY_EPSILON;

  function stage() {
    const payloadLines = rows.filter(r => Number(r.qty) > 0).map(r => ({
      itemId: line.itemId, skuId: line.skuId, poId: po.id, poLineId: line.lineId, description: line.itemName,
      qtyBase: Number(r.qty), unitCost: line.unitCostBase,
      lotNo: r.lotNo || null, expiryDate: r.expiryDate || null,
      supplierBatchNo: r.supplierBatchNo || null, productionDate: r.productionDate || null, bestBeforeDate: r.bestBeforeDate || null,
    }));
    if (!payloadLines.length) { setErr("Enter a quantity for at least one lot."); return; }
    if (over) { setErr(`That's more than the ${fmt.qty(line.remainingQty)} ${line.baseUom || ""} still expected — split it across a smaller quantity, or check the PO.`); return; }
    setErr("");
    const qty = payloadLines.reduce((s, l) => s + l.qtyBase, 0);
    onStage(line.lineId, {
      itemName: line.itemName, baseUom: line.baseUom, qty, lines: payloadLines,
      closeShort: short && shortAction === "close" ? { code: closeCode } : undefined,
    });
    onBack();
  }

  return (
    <>
      <div className="sticky top-0 z-10 bg-stone-900 px-5 pt-4 pb-3 border-b border-stone-800">
        <button onClick={onBack} className="flex items-center gap-0.5 text-[13px] font-medium text-cyan-400 hover:text-cyan-300 mb-2 -ml-1">
          <ChevronLeft size={16} /> {po.docNumber || "Purchase order"}
        </button>
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-full bg-cyan-500/15 flex items-center justify-center shrink-0"><Package size={17} className="text-cyan-400" /></div>
          <div className="min-w-0">
            <div className="text-[15px] font-semibold text-stone-100 truncate">{line.itemName}</div>
            <div className="text-[11.5px] text-stone-500">
              {line.skuLabel ? `${line.skuLabel} · ` : ""}Expecting {fmt.qty(line.remainingQty)} {line.baseUom || ""}
              {packLadder(line.remainingQty, unitOpts) && ` (${packLadder(line.remainingQty, unitOpts)})`}
            </div>
          </div>
        </div>
        <div className="mt-3"><StepHeader step={2} /></div>
      </div>
      <div className="p-5 space-y-4">
        {/* Ordered vs received-to-date vs balance — the PO's own history, not
            just what's being entered in this receipt. A line received over
            several visits needs this to say where it actually stands. */}
        <div className="grid grid-cols-3 gap-2 rounded-lg border border-stone-800 bg-stone-900/40 px-3 py-2 text-[12px]">
          <div><div className="text-stone-500">Ordered</div><div className="text-stone-200 font-medium">{fmt.qty(line.orderedBaseQty)} {line.baseUom || ""}</div></div>
          <div><div className="text-stone-500">Received so far</div><div className="text-stone-200 font-medium">{fmt.qty(line.receivedQty)} {line.baseUom || ""}</div></div>
          <div><div className="text-stone-500">Balance</div><div className="text-stone-200 font-medium">{fmt.qty(line.remainingQty)} {line.baseUom || ""}</div></div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-[11.5px] font-semibold text-stone-500 uppercase tracking-wide">Lots received</span>
            <button onClick={addRow} className="flex items-center gap-1 text-[12px] font-medium text-emerald-400 hover:text-emerald-300"><Plus size={13} /> Add another lot</button>
          </div>
          <p className="text-[11.5px] text-stone-500 mb-2">
            {fpwip ? "This item's lot number is assigned automatically when it's produced." : "Split the delivery into more than one lot if it arrived with different batch numbers or expiry dates — each one can be counted in a different pack size."}
          </p>
          <div className="space-y-2">
            {rows.map((r, idx) => (
              <div key={r.key} className="rounded-lg border border-stone-800 p-3">
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-[11.5px] font-semibold text-stone-400">Lot {idx + 1}</span>
                  {rows.length > 1 && <button onClick={() => removeRow(r.key)} className="text-stone-600 hover:text-rose-400"><Trash2 size={13} /></button>}
                </div>
                <div className="grid grid-cols-[1.3fr_1fr_1fr] gap-x-3 gap-y-3">
                  <Field label="Qty">
                    {unitOpts.length > 1 ? (
                      <QtyUnitField variant="inset"
                        qty={r.qty ? String(roundQty(Number(r.qty) / perOf(r.unitIdx))) : ""}
                        onQty={v => update(r.key, { qty: v ? String(roundQty(Number(v) * perOf(r.unitIdx))) : "" })}
                        unit={String(r.unitIdx)}
                        onUnit={v => {
                          // Reinterpret the SAME base quantity in the newly
                          // chosen unit — switching units never silently
                          // rescales what was already typed.
                          update(r.key, { unitIdx: Number(v) });
                        }}
                        options={unitOpts.map((o, i) => ({ value: String(i), label: o.label }))}
                        unitPlaceholder={null} qtyLabel={`Lot ${idx + 1} quantity`} unitLabel={`Lot ${idx + 1} unit`} />
                    ) : (
                      <input type="number" className={`${controlInset} !h-8`} value={r.qty} onChange={e => update(r.key, { qty: e.target.value })} />
                    )}
                  </Field>
                  <Field label="Lot / batch no.">
                    {fpwip
                      ? <input className={`${controlInset} !h-8 opacity-60`} value="assigned automatically" disabled />
                      : <input className={`${controlInset} !h-8`} value={r.lotNo} onChange={e => update(r.key, { lotNo: e.target.value })} />}
                  </Field>
                  <Field label="Expiry"><input type="date" className={`${controlInset} !h-8`} value={r.expiryDate} onChange={e => update(r.key, { expiryDate: e.target.value })} /></Field>
                </div>
                {moreFor[r.key] ? (
                  <div className="grid grid-cols-3 gap-x-3 gap-y-3 mt-3 pt-3 border-t border-stone-800/60">
                    <Field label="Supplier batch no." hint="As printed — GS1 (10)"><input className={`${controlInset} !h-8`} value={r.supplierBatchNo} onChange={e => update(r.key, { supplierBatchNo: e.target.value })} /></Field>
                    <Field label="Production date"><input type="date" className={`${controlInset} !h-8`} value={r.productionDate} onChange={e => update(r.key, { productionDate: e.target.value })} /></Field>
                    <Field label="Best before"><input type="date" className={`${controlInset} !h-8`} value={r.bestBeforeDate} onChange={e => update(r.key, { bestBeforeDate: e.target.value })} /></Field>
                  </div>
                ) : (
                  <button onClick={() => setMoreFor(m => ({ ...m, [r.key]: true }))} className="mt-2 text-[11.5px] text-stone-500 hover:text-stone-300">+ Supplier batch, production &amp; best-before dates</button>
                )}
              </div>
            ))}
          </div>
          <div className={`mt-2 text-[11.5px] ${over ? "text-rose-400" : "text-stone-500"}`}>
            {fmt.qty(total)} of {fmt.qty(line.remainingQty)} {line.baseUom || ""} entered{over ? " — that's more than expected" : ""}
          </div>
        </div>
        {short && (
          <fieldset className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-4 py-3 space-y-2">
            <legend className="px-1.5 text-[12px] font-semibold text-amber-300">
              {fmt.qty(roundQty(line.remainingQty - total))} {line.baseUom || ""} did not arrive. What about the rest?
            </legend>
            <label className="flex items-center gap-2.5 min-h-[28px] text-[13px] text-stone-200 cursor-pointer">
              <input type="radio" name="rest" checked={shortAction === "keep"} onChange={() => setShortAction("keep")} className="w-4 h-4 accent-primary" />
              It is still coming: keep the order open
            </label>
            <label className="flex items-center gap-2.5 min-h-[28px] text-[13px] text-stone-200 cursor-pointer">
              <input type="radio" name="rest" checked={shortAction === "close"} onChange={() => setShortAction("close")} className="w-4 h-4 accent-primary" />
              It is not coming: stop expecting it
            </label>
            {shortAction === "close" && (
              <div className="pl-6">
                <Field label="Reason">
                  <SelectField value={closeCode} onChange={e => setCloseCode(e.target.value)}>
                    {CLOSE_REASONS.map(r => <option key={r.code} value={r.code}>{r.label}</option>)}
                  </SelectField>
                </Field>
              </div>
            )}
          </fieldset>
        )}
      </div>
      <div className="sticky bottom-0 z-10 bg-stone-900 border-t border-stone-800 px-5 py-3.5">
        <PillFooter saving={false} onClose={onBack} onSave={stage} saveLabel="Save item" err={err} />
      </div>
    </>
  );
}

/* ------------------------------- Ad hoc receiving ------------------------- */

function AdhocReceive({ suppliers: baseSuppliers, items: baseItems, locationId, setLocationId, locations, onBack, onPosted }: {
  suppliers: any[]; items: any[]; locationId: string; setLocationId: (id: string) => void; locations: any[];
  onBack: () => void; onPosted: (msg: string) => void;
}) {
  const { orgSettings } = useData();
  // Records added from this panel's own pickers, offered alongside the loaded lists.
  const [added, setAdded] = useState<{ suppliers: any[]; items: any[] }>({ suppliers: [], items: [] });
  const [creating, setCreating] = useState<{ kind: CreateKind; lineKey?: string } | null>(null);
  const suppliers = useMemo(() => [...baseSuppliers, ...added.suppliers], [baseSuppliers, added.suppliers]);
  const items = useMemo(() => [...baseItems, ...added.items], [baseItems, added.items]);
  const [supplierId, setSupplierId] = useState("");
  const [date, setDate] = useState(localToday());
  const [currency, setCurrency] = useState("");
  const [rate, setRate] = useState("1");
  const [lines, setLines] = useState<RLine[]>([newLine()]);
  const [saving, setSaving] = useState(false); const [err, setErr] = useState("");
  const [pendingMsg, setPendingMsg] = useState("");
  const supplier = suppliers.find(s => s.id === supplierId);
  // Unlike a PO-linked receipt (which inherits the PO's own currency), an
  // ad-hoc receipt has nothing to read a foreign currency off — so the
  // toggle is what reveals the field at all, gated on the org actually
  // having multi-currency enabled (postGoodsReceipt refuses otherwise).
  const [foreignCcy, setForeignCcy] = useState(false);
  const showCcy = foreignCcy || (!!currency && currency !== orgSettings.currency);

  function newLine(): RLine { return { key: newKey(), itemId: "", itemName: "", baseUom: null, skuId: null, poId: null, poLineId: null, qtyBase: "", unitCost: "", lotNo: "", expiryDate: "", supplierBatchNo: "", productionDate: "", bestBeforeDate: "" }; }
  function setLine(key: string, patch: Partial<RLine>) { setLines(ls => ls.map(l => l.key === key ? { ...l, ...patch } : l)); }
  async function onItem(key: string, itemId: string, created?: any) {
    if (itemId === CREATE_NEW) { setCreating({ kind: "stock-item", lineKey: key }); return; }
    const it = created ?? items.find(x => x.id === itemId);
    setLine(key, { itemId, itemName: it?.name ?? "", baseUom: it?.baseUom ?? null, unitCost: it?.unitCost != null ? String(it.unitCost) : "", lotNo: "" });
    if (it && !isFPWIP(it)) {
      const code = await suggestLot(lines.filter(l => l.key !== key).map(l => l.lotNo));
      if (code) setLine(key, { lotNo: code });
    }
  }

  const total = useMemo(() => lines.reduce((s, l) => s + (Number(l.qtyBase) || 0) * (Number(l.unitCost) || 0), 0), [lines]);

  async function save() {
    const payloadLines = lines.filter(l => l.itemId && Number(l.qtyBase) > 0).map(l => ({
      itemId: l.itemId, skuId: l.skuId, poId: null, poLineId: null, description: l.itemName,
      qtyBase: Number(l.qtyBase), unitCost: Number(l.unitCost) || 0, lotNo: l.lotNo || null, expiryDate: l.expiryDate || null,
      supplierBatchNo: l.supplierBatchNo || null, productionDate: l.productionDate || null, bestBeforeDate: l.bestBeforeDate || null,
    }));
    if (!payloadLines.length) { setErr("Add at least one line with an item and quantity."); return; }
    setSaving(true); setErr("");
    const r = await fetch(`/api/inventory/receiving`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ supplierId: supplierId || null, supplierLabel: supplier?.name ?? null, receiptDate: date, currency: currency || null, exchangeRate: Number(rate) || 1, locationId: locationId || null, lines: payloadLines }) });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) { setErr(d?.error || "Could not post receipt."); return; }
    if (d.pending) { setPendingMsg("This receipt exceeds your org's approval threshold and has been submitted for approval — nothing has posted yet. See Approvals."); return; }
    onPosted(`Receipt${d.receiptNo ? ` ${d.receiptNo}` : ""} posted.`);
  }

  return (
    <>
      {creating && (
        <CreateNewDrawer kind={creating.kind} onClose={() => setCreating(null)}
          onCreated={(row) => {
            if (creating.kind === "supplier") { setAdded(a => ({ ...a, suppliers: [...a.suppliers, row] })); setSupplierId(row.id); }
            else { setAdded(a => ({ ...a, items: [...a.items, row] })); if (creating.lineKey) onItem(creating.lineKey, row.id, row); }
          }} />
      )}
      <div className="sticky top-0 z-10 bg-stone-900 px-5 pt-4 pb-3 border-b border-stone-800">
        <button onClick={onBack} className="flex items-center gap-0.5 text-[13px] font-medium text-cyan-400 hover:text-cyan-300 mb-2 -ml-1"><ChevronLeft size={16} /> All open purchase orders</button>
        <div className="flex items-center gap-2.5">
          <div className="w-10 h-10 rounded-full bg-cyan-500/15 flex items-center justify-center shrink-0"><Boxes size={17} className="text-cyan-400" /></div>
          <div className="text-[15px] font-semibold text-stone-100">Receive without a PO</div>
        </div>
      </div>
      <div className="p-5 space-y-5">
        <Section title="Supplier & date">
          <div className="grid grid-cols-2 gap-x-4 gap-y-4">
            <Field label="Supplier">
              <SelectField inset value={supplierId} onChange={e => e.target.value === CREATE_NEW ? setCreating({ kind: "supplier" }) : setSupplierId(e.target.value)}>
                <option value="">— (optional)</option>
                {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                <option value={CREATE_NEW}>{createNewLabel("supplier")}</option>
              </SelectField>
            </Field>
            <Field label="Receipt date"><input type="date" className={controlInset} value={date} onChange={e => setDate(e.target.value)} /></Field>
            <LocationField label="Receive into" value={locationId} onChange={setLocationId} locations={locations} hint="Where the goods physically landed" />
          </div>
          {orgSettings.multicurrencyEnabled && !showCcy && (
            <button onClick={() => { setForeignCcy(true); setCurrency(orgSettings.currency); }} className="mt-3 text-[11.5px] text-stone-500 hover:text-stone-300">
              + Receiving in a foreign currency?
            </button>
          )}
        </Section>

        <Section title={`Lines to receive${currency ? ` · ${currency}` : ""}`}
          right={<button onClick={() => setLines(ls => [...ls, newLine()])} className="flex items-center gap-1 text-[12px] font-medium text-emerald-400 hover:text-emerald-300"><Plus size={13} /> Add line</button>}>
          <div className="space-y-2">
            {lines.map(l => (
              <div key={l.key} className="rounded-lg border border-stone-800 p-3">
                <div className="flex items-center gap-2 mb-3">
                  <SelectField inset className="!h-8" value={l.itemId} onChange={e => onItem(l.key, e.target.value)}><option value="">Select item…</option>{items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}<option value={CREATE_NEW}>{createNewLabel("stock-item")}</option></SelectField>
                  {lines.length > 1 && <button onClick={() => setLines(ls => ls.filter(x => x.key !== l.key))} className="ml-auto text-stone-600 hover:text-rose-400"><Trash2 size={13} /></button>}
                </div>
                <div className="grid grid-cols-4 gap-x-4 gap-y-4">
                  <Field label={`Qty (${l.baseUom || "base"})`}><input type="number" className={`${controlInset} !h-8`} value={l.qtyBase} onChange={e => setLine(l.key, { qtyBase: e.target.value })} /></Field>
                  <Field label="Unit cost"><input type="number" className={`${controlInset} !h-8`} value={l.unitCost} onChange={e => setLine(l.key, { unitCost: e.target.value })} /></Field>
                  <Field label="Lot / batch no.">
                    {isFPWIP(items.find(x => x.id === l.itemId)) ? (
                      <input className={`${controlInset} !h-8 opacity-60`} value="assigned automatically" disabled />
                    ) : (
                      <input className={`${controlInset} !h-8`} value={l.lotNo} onChange={e => setLine(l.key, { lotNo: e.target.value })} />
                    )}
                  </Field>
                  <Field label="Expiry"><input type="date" className={`${controlInset} !h-8`} value={l.expiryDate} onChange={e => setLine(l.key, { expiryDate: e.target.value })} /></Field>
                  <Field label="Supplier batch no." hint="As printed — GS1 (10)"><input className={`${controlInset} !h-8`} value={l.supplierBatchNo} onChange={e => setLine(l.key, { supplierBatchNo: e.target.value })} /></Field>
                  <Field label="Production date"><input type="date" className={`${controlInset} !h-8`} value={l.productionDate} onChange={e => setLine(l.key, { productionDate: e.target.value })} /></Field>
                  <Field label="Best before"><input type="date" className={`${controlInset} !h-8`} value={l.bestBeforeDate} onChange={e => setLine(l.key, { bestBeforeDate: e.target.value })} /></Field>
                </div>
              </div>
            ))}
          </div>
        </Section>

        {showCcy && (
          <Section title="Currency">
            <div className="grid grid-cols-2 gap-x-4 gap-y-4">
              <Field label="Currency"><input className={controlInset} value={currency} onChange={e => setCurrency(e.target.value)} /></Field>
              <Field label="Exchange rate → home"><input type="number" className={controlInset} value={rate} onChange={e => setRate(e.target.value)} /></Field>
            </div>
          </Section>
        )}

        <div className="rounded-lg bg-cyan-500/8 border border-cyan-800/40 px-4 py-2.5 text-[12px] text-stone-300">Receipt value → <span className="font-semibold text-cyan-300">{money(total)}</span> {currency || ""} · posts Dr Inventory / Cr GR/IR</div>
      </div>
      <div className="sticky bottom-0 z-10 bg-stone-900 border-t border-stone-800 px-5 py-3.5">
        <PillFooter saving={saving} onClose={onBack} onSave={save} saveLabel="Post receipt" err={err} pendingMsg={pendingMsg} />
      </div>
    </>
  );
}

/* -------------------------- Edit / correct a receipt ---------------------- */

/**
 * Opens an already-posted GRN for correction. The ledger has no in-place
 * edit (reversal-only, see CLAUDE.md) — saving here calls PATCH
 * /api/inventory/receiving/[id], which voids the original receipt and posts
 * the corrected lines as one user action, adjusting any linked PO's received
 * quantity automatically. Refused server-side (same as a manual void) if the
 * receipt has been billed or the received stock has since been consumed.
 */
function EditReceiptDrawer({ receiptId, items, onClose }: { receiptId: string; items: any[]; onClose: () => void }) {
  const { locations } = useStockLocations();
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState("");
  const [receipt, setReceipt] = useState<any>(null);
  const [lines, setLines] = useState<RLine[]>([]);
  const [date, setDate] = useState(localToday());
  const [locationId, setLocationId] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    fetch(`/api/inventory/receiving/${receiptId}`).then(r => r.json()).then(d => {
      if (!d?.receipt) { setLoadErr("Could not load this receipt."); setLoading(false); return; }
      setReceipt(d.receipt);
      setDate(d.receipt.receiptDate);
      setLocationId(d.receipt.locationId || "");
      setLines((d.lines || []).map((l: any): RLine => ({
        key: newKey(), itemId: l.itemId, itemName: l.item?.name || "", baseUom: l.item?.baseUom || null,
        skuId: l.skuId ?? null, poId: l.poId ?? null, poLineId: l.poLineId ?? null,
        qtyBase: String(l.qtyBase), unitCost: String(l.unitCost),
        lotNo: l.lotNo || "", expiryDate: l.expiryDate || "",
        supplierBatchNo: l.supplierBatchNo || "", productionDate: l.productionDate || "", bestBeforeDate: l.bestBeforeDate || "",
      })));
      setLoading(false);
    }).catch(() => { setLoadErr("Could not load this receipt."); setLoading(false); });
  }, [receiptId]);

  function setLine(key: string, patch: Partial<RLine>) { setLines(ls => ls.map(l => l.key === key ? { ...l, ...patch } : l)); }
  function removeLine(key: string) { setLines(ls => ls.filter(l => l.key !== key)); }
  function addLine() { setLines(ls => [...ls, { key: newKey(), itemId: "", itemName: "", baseUom: null, skuId: null, poId: null, poLineId: null, qtyBase: "", unitCost: "", lotNo: "", expiryDate: "", supplierBatchNo: "", productionDate: "", bestBeforeDate: "" }]); }
  function onItem(key: string, itemId: string) {
    const it = items.find(x => x.id === itemId);
    setLine(key, { itemId, itemName: it?.name ?? "", baseUom: it?.baseUom ?? null });
  }

  async function save() {
    const payloadLines = lines.filter(l => l.itemId && Number(l.qtyBase) > 0).map(l => ({
      itemId: l.itemId, skuId: l.skuId, poId: l.poId, poLineId: l.poLineId, description: l.itemName,
      qtyBase: Number(l.qtyBase), unitCost: Number(l.unitCost) || 0, lotNo: l.lotNo || null, expiryDate: l.expiryDate || null,
      supplierBatchNo: l.supplierBatchNo || null, productionDate: l.productionDate || null, bestBeforeDate: l.bestBeforeDate || null,
    }));
    if (!payloadLines.length) { setErr("Add at least one line with an item and quantity."); return; }
    setSaving(true); setErr("");
    const r = await fetch(`/api/inventory/receiving/${receiptId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
      supplierId: receipt.supplierId, supplierLabel: receipt.supplierLabel, receiptDate: date,
      currency: receipt.currency, exchangeRate: Number(receipt.exchangeRate) || 1, locationId: locationId || null, lines: payloadLines,
    }) });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) { setErr(d?.error || "Could not save the correction."); return; }
    onClose();
  }

  return (
    <Drawer title={`Edit receipt${receipt?.receiptNo ? ` ${receipt.receiptNo}` : ""}`} onClose={onClose} size="xl">
      {loading ? (
        <div className="p-6 text-center text-stone-500 text-[13px]">Loading…</div>
      ) : loadErr ? (
        <div className="p-6 text-center text-rose-400 text-[13px]">{loadErr}</div>
      ) : (
        <>
          <div className="p-5 space-y-5">
            <div className="text-[12px] text-stone-400 bg-stone-800/40 border border-stone-800 rounded-lg px-4 py-3">
              Saving voids the original receipt and posts the correction as a new one — any purchase order this
              receipt advanced is adjusted to match automatically.
            </div>
            <Section title="Supplier & date">
              <div className="grid grid-cols-2 gap-x-4 gap-y-4">
                <Field label="Supplier" hint="Fixed — void and re-receive under a different supplier instead">
                  <input className={`${controlInset} opacity-70`} value={receipt.supplierLabel || "—"} disabled />
                </Field>
                <Field label="Receipt date"><input type="date" className={controlInset} value={date} onChange={e => setDate(e.target.value)} /></Field>
                <LocationField label="Receive into" value={locationId} onChange={setLocationId} locations={locations} hint="Where the goods physically landed" />
              </div>
            </Section>

            <Section title="Lines"
              right={<button onClick={addLine} className="flex items-center gap-1 text-[12px] font-medium text-emerald-400 hover:text-emerald-300"><Plus size={13} /> Add line</button>}>
              <div className="space-y-2.5">
                {lines.map(l => (
                  <div key={l.key} className="rounded-lg border border-stone-800 bg-stone-900 p-3.5">
                    <div className="flex items-center gap-2.5 mb-3">
                      <div className="w-8 h-8 rounded-full bg-stone-800 flex items-center justify-center shrink-0"><Package size={14} className="text-stone-400" /></div>
                      {l.poId ? (
                        <div className="flex-1 min-w-0 text-[13px] font-medium text-stone-200 truncate">
                          {l.itemName}
                          <span className="block text-[10.5px] font-normal text-stone-600">linked to PO — item can't change here</span>
                        </div>
                      ) : (
                        <SelectField inset className="!h-8" value={l.itemId} onChange={e => onItem(l.key, e.target.value)}>
                          <option value="">Select item…</option>{items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                        </SelectField>
                      )}
                      {lines.length > 1 && <button onClick={() => removeLine(l.key)} className="ml-auto text-stone-600 hover:text-rose-400 shrink-0"><Trash2 size={13} /></button>}
                    </div>
                    <div className="grid grid-cols-4 gap-x-4 gap-y-4">
                      <Field label={`Qty (${l.baseUom || "base"})`}><input type="number" className={`${controlInset} !h-8`} value={l.qtyBase} onChange={e => setLine(l.key, { qtyBase: e.target.value })} /></Field>
                      <Field label="Unit cost"><input type="number" className={`${controlInset} !h-8`} value={l.unitCost} onChange={e => setLine(l.key, { unitCost: e.target.value })} /></Field>
                      <Field label="Lot / batch no.">
                        {isFPWIP(items.find(x => x.id === l.itemId)) ? (
                          <input className={`${controlInset} !h-8 opacity-60`} value="assigned automatically" disabled />
                        ) : (
                          <input className={`${controlInset} !h-8`} value={l.lotNo} onChange={e => setLine(l.key, { lotNo: e.target.value })} />
                        )}
                      </Field>
                      <Field label="Expiry"><input type="date" className={`${controlInset} !h-8`} value={l.expiryDate} onChange={e => setLine(l.key, { expiryDate: e.target.value })} /></Field>
                      <Field label="Supplier batch no." hint="As printed — GS1 (10)"><input className={`${controlInset} !h-8`} value={l.supplierBatchNo} onChange={e => setLine(l.key, { supplierBatchNo: e.target.value })} /></Field>
                      <Field label="Production date"><input type="date" className={`${controlInset} !h-8`} value={l.productionDate} onChange={e => setLine(l.key, { productionDate: e.target.value })} /></Field>
                      <Field label="Best before"><input type="date" className={`${controlInset} !h-8`} value={l.bestBeforeDate} onChange={e => setLine(l.key, { bestBeforeDate: e.target.value })} /></Field>
                    </div>
                  </div>
                ))}
              </div>
            </Section>
          </div>
          <div className="sticky bottom-0 z-10 bg-stone-900 border-t border-stone-800 px-5 py-3.5">
            <PillFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save correction" err={err} />
          </div>
        </>
      )}
    </Drawer>
  );
}

function BillDrawer({ receipts, taxes, onClose, onDone }: { receipts: any[]; taxes: any[]; onClose: () => void; onDone: () => void }) {
  const [date, setDate] = useState(localToday());
  const [dueDate, setDueDate] = useState("");
  const [reference, setReference] = useState("");
  const [taxRateId, setTaxRateId] = useState("");
  const [saving, setSaving] = useState(false); const [err, setErr] = useState("");
  const [lines, setLines] = useState<any[] | null>(null);
  const [price, setPrice] = useState<Record<string, string>>({});   // lineId -> invoice unit price
  useEffect(() => {
    fetch(`/api/inventory/receiving/bill?ids=${receipts.map(x => x.id).join(",")}`).then(r => r.json())
      .then(d => { const ls = Array.isArray(d) ? d : []; setLines(ls); setPrice(Object.fromEntries(ls.map((l: any) => [l.id, String(l.unitCost)]))); }).catch(() => setLines([]));
  }, [receipts]);
  // In the receipts' own currency, like the prices below (fall back to the list's figure while loading).
  const total = lines ? Math.round(lines.reduce((s, l) => s + l.open * l.unitCost, 0) * 100) / 100 : receipts.reduce((s, r) => s + Number(r.open || 0), 0);
  const invoiced = (lines ?? []).reduce((s, l) => s + l.open * (Number(price[l.id]) || 0), 0);
  const diff = Math.round((invoiced - total) * 100) / 100;

  async function save() {
    setSaving(true); setErr("");
    const prices = (lines ?? []).filter(l => price[l.id] !== "" && Math.abs((Number(price[l.id]) || 0) - l.unitCost) > 1e-9).map(l => ({ lineId: l.id, unitCost: Number(price[l.id]) || 0 }));
    const r = await fetch(`/api/inventory/receiving/bill`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ receiptIds: receipts.map(x => x.id), billDate: date, dueDate: dueDate || null, reference: reference || null, taxRateId: taxRateId || null, prices }) });
    setSaving(false);
    if (!r.ok) { setErr((await r.json().catch(() => ({})))?.error || "Could not create bill."); return; }
    onDone();
  }

  return (
    <Drawer title="Create bill from receipts" onClose={onClose} footer={<PillFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Create bill" err={err} />}>
      <p className="text-[12px] text-stone-400 mb-4">Billing {receipts.length} receipt{receipts.length > 1 ? "s" : ""} for <span className="text-stone-200">{receipts[0]?.supplierLabel || "supplier"}</span>. Posts Dr GR/IR clearing / Cr Accounts Payable.</p>
      <div className="space-y-5">
        <Section title="Bill details">
          <div className="grid grid-cols-2 gap-x-4 gap-y-4">
            <Field label="Bill date"><input type="date" className={controlInset} value={date} onChange={e => setDate(e.target.value)} /></Field>
            <Field label="Due date"><input type="date" className={controlInset} value={dueDate} onChange={e => setDueDate(e.target.value)} /></Field>
            <Field label="Supplier bill reference" className="col-span-2"><input className={controlInset} value={reference} onChange={e => setReference(e.target.value)} placeholder="Supplier invoice no." /></Field>
            <Field label="Tax" className="col-span-2">
              <SelectField inset value={taxRateId} onChange={e => setTaxRateId(e.target.value)}>
                <option value="">No tax</option>
                {taxes.map(t => <option key={t.id} value={t.id}>{t.name} ({Number(t.rate)}%)</option>)}
              </SelectField>
            </Field>
          </div>
        </Section>
        <Section title="Invoice prices" desc="Change a price only where the supplier's invoice differs from the receipt. The difference on stock still held goes into that lot's cost; on stock already used, to purchase price variance.">
          <div className="rounded-lg border border-stone-800 divide-y divide-stone-800/80 overflow-hidden bg-stone-900">
            {lines === null && <div className="px-4 py-4 text-center text-stone-500 text-[12.5px]">Loading…</div>}
            {(lines ?? []).map(l => (
              <div key={l.id} className="flex items-center gap-3 px-4 py-3">
                <div className="w-9 h-9 rounded-full bg-stone-800 flex items-center justify-center shrink-0"><Package size={15} className="text-stone-400" /></div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-stone-100 truncate">{l.itemName ?? "—"}</div>
                  <div className="text-[11.5px] text-stone-500 truncate mt-0.5">
                    {l.receiptNo} · {fmt.qty(l.open)} {l.baseUom || ""} to bill · receipt {fmt.num2(l.unitCost)}
                  </div>
                </div>
                <input type="number" min="0" step="any" className={`${controlInset} !h-9 !w-28 text-right tabular-nums shrink-0`} value={price[l.id] ?? ""} onChange={e => setPrice(p => ({ ...p, [l.id]: e.target.value }))} />
              </div>
            ))}
          </div>
        </Section>
        <div className="rounded-lg bg-stone-800/50 border border-stone-700 px-4 py-3 text-[12px] text-stone-300">
          Clears GR/IR → <span className="font-semibold text-stone-100">{money(total)}</span>
          {Math.abs(diff) >= 0.005 && <> · price difference <span className={diff > 0 ? "text-amber-300" : "text-emerald-300"}>{diff > 0 ? "+" : ""}{money(diff)}</span> · bill total <span className="font-semibold text-stone-100">{money(total + diff)}</span></>}
        </div>
      </div>
      </Drawer>
  );
}

/* ----------------------------- Drawer shell ----------------------------- */


