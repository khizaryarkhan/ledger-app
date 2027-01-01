"use client";

/**
 * Receive an exporter's gate pass. Opens as a side drawer; the action is pinned in the footer. Nothing here posts
 * money: the goods are the exporter's, held at no cost, tracked by lot. Gate pass and received figures are both kept.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { MaterialDrawer } from "@/components/customer-stock/material-drawer";
import { CREATE_NEW } from "@/components/create-new";
import { CustomerField, withCustomer } from "@/components/customer-field";
import { ShadesDrawer } from "@/components/customer-stock/shades-drawer";
import { uploadGatePassPhoto } from "@/components/customer-stock/gate-pass-photo";
import { fmt, localToday } from "@/lib/format";
import { tell } from "@/lib/dialogs";
import { kindOf } from "@/lib/inventory/item-kinds";
import { gsmLooksOff } from "@/lib/dyeing/approval-gate";
import type { ApprovedFabric, FoundCard } from "@/lib/dyeing/approval-card-server";
import { reachCheck, type ProcessLimit, type WidthForm } from "@/lib/dyeing/reach";
import {
  DEFAULT_WEIGHT_LIMIT_PCT, DIFF_REASONS, FINISHES, lineFigures, receivingError, weightDifference,
} from "@/lib/dyeing/receiving";
import { receivingAgainst } from "@/lib/dyeing/orders";
import type { OpenOrderLine } from "@/lib/dyeing/orders-server";
import { usualProcesses, type MaterialSpec } from "@/lib/dyeing/material-spec";
import { ProcessPicker } from "@/components/dye-lots/process-picker";

type Party = { id: string; name: string };
type Item = { id: string; name: string; code?: string | null; baseUom: string | null; productType: string; status?: string | null; materialSpec?: MaterialSpec | null };
type Options = {
  weightLimitPct: number; processes: Record<string, ProcessLimit>;
  shades: { id: string; name: string }[]; dyeLots: { no: string; shadeId: string }[]; orderLines: OpenOrderLine[];
  approved: ApprovedFabric[]; gsmTolerancePct: number | null;
};
const NO_OPTIONS: Options = { weightLimitPct: DEFAULT_WEIGHT_LIMIT_PCT, processes: {}, shades: [], dyeLots: [], orderLines: [], approved: [], gsmTolerancePct: null };

type Line = {
  orderLineId: string; itemId: string; shadeId: string; processes: string[]; finishes: string[]; pdoNo: string; styleNo: string;
  sourceLotNo: string; dyeLotNo: string; expectedDate: string;
  reqGsm: string; reqWidth: string; reqWidthForm: WidthForm; greyGsm: string; greyWidth: string; greyWidthForm: WidthForm;
  rollsGate: string; weightGate: string; method: "total" | "rolls"; rollsReceived: string; weightReceived: string; rolls: string;
  diffReason: string; diffNote: string; fabricCheck: string; fabricCheckNote: string;
  /** Everything about the line is shown. An order already says most of it, so its lines open with only what is counted. */
  more: boolean; /** The optional part of the line is open. */ extra: boolean;
};
const blankLine: Line = {
  orderLineId: "", itemId: "", shadeId: "", processes: [], finishes: [], pdoNo: "", styleNo: "", sourceLotNo: "", dyeLotNo: "", expectedDate: "",
  reqGsm: "", reqWidth: "", reqWidthForm: "open", greyGsm: "", greyWidth: "", greyWidthForm: "open",
  rollsGate: "", weightGate: "", method: "total", rollsReceived: "", weightReceived: "", rolls: "",
  diffReason: "", diffNote: "", fabricCheck: "", fabricCheckNote: "", more: true, extra: false,
};
/** An order line nothing was entered for did not come on this truck: it stays on the order and is left off the receipt. */
const notHere = (l: Line) => !!l.orderLineId && ![l.rollsGate, l.weightGate, l.rollsReceived, l.weightReceived, l.rolls, l.sourceLotNo, l.dyeLotNo].some(v => v.trim());
/** A new line copies what describes the one above; what is counted and weighed is always entered. */
const copyLine = (l: Line): Line => ({ ...l, rollsGate: "", weightGate: "", rollsReceived: "", weightReceived: "", rolls: "", diffReason: "", diffNote: "", fabricCheck: "", fabricCheckNote: "" });

const orderDate = (o: OpenOrderLine | undefined, receivedDate: string) => (o?.expectedDate && o.expectedDate >= receivedDate ? o.expectedDate : "");
/** A receiving line that already says what the order says. What is counted and weighed is still entered. A date already past is left for a new one. */
const fromOrder = (o: OpenOrderLine, receivedDate: string): Line => ({
  ...blankLine, more: false, orderLineId: o.id, itemId: o.itemId, shadeId: o.shadeId, processes: o.processes ?? [], finishes: o.finishes ?? [], pdoNo: o.customerRef ?? "", styleNo: o.styleNo ?? "",
  reqGsm: o.reqGsm == null ? "" : String(o.reqGsm), reqWidth: o.reqWidth == null ? "" : String(o.reqWidth), reqWidthForm: o.reqWidthForm === "tube" ? "tube" : "open",
  expectedDate: orderDate(o, receivedDate),
});
const orderName = (o: OpenOrderLine) => (o.customerRef ? `${o.customerRef} (${o.orderNo})` : o.orderNo);

const nowTime = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; };
const num = (v: string) => (v.trim() === "" ? null : Number(v));
const link = "text-[12px] text-sky-400 hover:underline";

export function ReceiveDrawer({ against, card, top, onClose, onDone }: {
  /** Shown above the form (the choice between a sample and bulk). */
  top?: ReactNode;
  /** Opened from an order: its fabric still to come fills the lines (one colour of it when named). */
  /** The approval card that opened the form: its address, code or number. */
  card?: string | null;
  against?: { orderId: string; partyId: string; colourId?: string };
  onClose: () => void; onDone: (summary: string) => void }) {
  const [parties, setParties] = useState<Party[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [opts, setOpts] = useState<Options>(NO_OPTIONS);
  const [head, setHead] = useState({ partyId: against?.partyId ?? "", gatePassNo: "", gatePassDate: localToday(), receivedDate: localToday(), receivedTime: nowTime(), expectedDate: "", vehicle: "", driver: "", note: "" });
  const [photo, setPhoto] = useState<File | null>(null);
  const [history, setHistory] = useState<{ itemId: string; reqGsm: number; form: string | null; gsm: number; width: number | null; reportNo: string }[]>([]);
  useEffect(() => { fetch("/api/customer-stock/testing-reports?history=1").then(r => r.json()).then(d => { if (Array.isArray(d)) setHistory(d); }).catch(() => {}); }, []);
  const [lines, setLines] = useState<Line[]>([blankLine]);
  const [newMaterialFor, setNewMaterialFor] = useState<number | null>(null);
  const [newShadeFor, setNewShadeFor] = useState<number | null>(null);
  const [scan, setScan] = useState("");
  const [scanned, setScanned] = useState<{ ok: boolean; text: string } | null>(null);
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const loadItems = useCallback(async () => {
    const res = await fetch("/api/inventory/items?customerMaterial=only");
    const data = await res.json();
    setItems(Array.isArray(data) ? data.filter((x: Item) => kindOf(x.productType).tracked && x.status !== "Inactive") : []);
  }, []);
  const loadOptions = useCallback(async (partyId: string) => {
    const res = await fetch(`/api/customer-stock/receiving-options?partyId=${partyId}`);
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.shades) { setErr(data?.error || "Could not load colours and limits."); return null; }
    setOpts({ ...data, orderLines: data.orderLines ?? [], approved: data.approved ?? [] });
    return (data.orderLines ?? []) as OpenOrderLine[];
  }, []);

  useEffect(() => {
    fetch("/api/customers").then(r => r.json())
      .then(c => setParties(Array.isArray(c) ? c.map((p: any) => ({ id: p.id, name: p.name })).sort((a: Party, b: Party) => a.name.localeCompare(b.name)) : []))
      .catch(() => setErr("Could not load customers."));
    loadItems().catch(() => setErr("Could not load materials."));
  }, [loadItems]);
  const filled = useRef(false);
  useEffect(() => {
    loadOptions(head.partyId).then(all => {
      if (!against || filled.current || !all) return;
      filled.current = true;
      const mine = all.filter(o => o.orderId === against.orderId && (!against.colourId || o.colourId === against.colourId) && o.toCome > 0);
      if (mine.length) setLines(mine.map(o => fromOrder(o, localToday()))); else setErr("All the fabric of this order has already arrived.");
    }).catch(() => setErr("Could not load colours and limits."));
  }, [head.partyId, loadOptions, against]);

  const set = (idx: number, patch: Partial<Line>) => setLines(ls => ls.map((l, i) => i === idx ? { ...l, ...patch } : l));
  const setH = (patch: Partial<typeof head>) => setHead(h => ({ ...h, ...patch }));
  const itemById = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);
  const chooseExporter = (partyId: string) => { setH({ partyId }); setLines(ls => ls.map(l => ({ ...l, orderLineId: "", shadeId: "", dyeLotNo: "" }))); };
  /** Order lines for this material and shade. A line keeps its order while it still fits, and takes the only one that still expects some. */
  const fits = (l: Pick<Line, "itemId" | "shadeId">) => opts.orderLines.filter(o => o.itemId === l.itemId && o.shadeId === l.shadeId);
  const choose = (idx: number, patch: Partial<Line>) => setLines(ls => ls.map((l, i) => {
    if (i !== idx) return l;
    const next = { ...l, ...patch }, all = fits(next), due = all.filter(o => o.toCome > 0);
    return { ...next, orderLineId: all.some(o => o.id === next.orderLineId) ? next.orderLineId : due.length === 1 ? due[0].id : "" };
  }));
  const orders = useMemo(() => [...new Map(opts.orderLines.filter(o => o.toCome > 0).map(o => [o.orderId, o])).values()], [opts.orderLines]);
  /** The lines of an order still to come replace an untouched form, and are added to one already started. */
  const fillFrom = (orderId: string) => {
    const mine = opts.orderLines.filter(o => o.orderId === orderId && o.toCome > 0 && !lines.some(l => l.orderLineId === o.id)).map(o => fromOrder(o, head.receivedDate));
    if (mine.length) setLines(ls => [...ls.filter(l => l.itemId), ...mine]);
  };

  /** A scanned card adds the line it speaks for: from the customer's order when one is waiting for this fabric, else from the approval. */
  async function addCard(text: string) {
    if (!text.trim() || scanning) return;
    setScanning(true); setScanned(null);
    try {
      const res = await fetch(`/api/customer-stock/approval-card?card=${encodeURIComponent(text)}`);
      const c: (FoundCard & { error?: string }) | null = await res.json().catch(() => null);
      if (!res.ok || !c?.approvalId) return setScanned({ ok: false, text: c?.error || "Could not read this card." });
      const started = lines.some(l => l.itemId);
      if (head.partyId && head.partyId !== c.partyId && started) return setScanned({ ok: false, text: `${c.approvalNo} belongs to ${c.partyName}. One gate pass is one customer.` });
      if (lines.some(l => l.itemId === c.itemId && l.shadeId === c.shadeId)) return setScanned({ ok: false, text: `${c.shade} on ${c.fabric} is already on this receipt.` });
      const due = ((await loadOptions(c.partyId)) ?? []).filter(o => o.itemId === c.itemId && o.shadeId === c.shadeId && o.toCome > 0);
      const line = due.length === 1 ? fromOrder(due[0], head.receivedDate) : { ...blankLine, itemId: c.itemId, shadeId: c.shadeId };
      setH({ partyId: c.partyId });
      setLines(ls => [...ls.filter(l => l.itemId), line]);
      setScanned({ ok: true, text: `${c.approvalNo}: ${c.shade} on ${c.fabric} for ${c.partyName}. ${due.length === 1 ? `Filled from order ${orderName(due[0])}.` : due.length ? "Several orders are waiting for it: choose one on the line." : "No order is waiting for it."}` });
    } catch { setScanned({ ok: false, text: "Could not read this card." }); } finally { setScanning(false); setScan(""); }
  }
  const opening = useRef(false);
  useEffect(() => { if (card && !opening.current) { opening.current = true; void addCard(card); } });

  async function save() {
    const here = lines.map((l, i) => ({ l, no: i + 1 })).filter(x => !notHere(x.l));
    if (!here.length) return setErr("Enter the rolls and kg of what arrived. Lines left empty stay on the order.");
    const payload = {
      ...head,
      lines: here.map(({ l: { more: _more, extra: _extra, ...l } }) => ({
        ...l, expectedDate: l.expectedDate || head.expectedDate || orderDate(opts.orderLines.find(o => o.id === l.orderLineId), head.receivedDate),
        reqGsm: num(l.reqGsm), reqWidth: num(l.reqWidth), greyGsm: num(l.greyGsm), greyWidth: num(l.greyWidth),
        rollsGate: num(l.rollsGate), weightGate: num(l.weightGate), rollsReceived: num(l.rollsReceived), weightReceived: num(l.weightReceived),
      })),
    };
    const why = receivingError(payload, opts.weightLimitPct);
    // The message counts the lines sent; the person counts the lines on the screen.
    if (why) {
      // What is wrong may be in the folded part of that line: open it.
      const at = here[Number(why.match(/^Line (\d+)/)?.[1]) - 1];
      if (at && !/rolls|weight|fabric or trim|shade/i.test(why)) set(at.no - 1, { extra: true });
      return setErr(why.replace(/^Line (\d+)/, (m, n) => (here[Number(n) - 1] ? `Line ${here[Number(n) - 1].no}` : m)));
    }
    setSaving(true); setErr(null);
    try {
      const res = await fetch("/api/customer-stock", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not record the receipt");
      // The receipt is committed: a photo that fails is said, never a reason to enter the gate pass again.
      if (photo) await uploadGatePassPhoto(data.id, photo).catch(e => tell(`${data.receiptNo} was recorded, but the photo was not saved: ${e.message}. Add it from Recent receipts.`));
      onDone(`${data.receiptNo} recorded. Lot${(data.lots ?? []).length === 1 ? "" : "s"}: ${(data.lots ?? []).map((x: any) => x.lotNo).join(", ")}.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  const widthField = (label: string, value: string, form: WidthForm, onValue: (v: string) => void, onForm: (f: WidthForm) => void) => (
    <Field label={label}>
      <div className="flex gap-1.5">
        <input inputMode="decimal" className={`${controlInset} min-w-0 flex-1`} value={value} onChange={e => onValue(e.target.value)} />
        <div className="w-24 shrink-0">
          <SelectField inset aria-label={`${label}: tube or open`} value={form} onChange={e => onForm(e.target.value as WidthForm)}>
            <option value="open">Open</option><option value="tube">Tube</option>
          </SelectField>
        </div>
      </div>
    </Field>
  );

  return (
    <>
      <Drawer
        title="Receive goods" size="2xl"
        subtitle="The customer's goods against their gate pass. Held at no cost and not on your books."
        onClose={onClose}
        footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Record receipt" err={err} />}
      >
        <div className="space-y-5">
          {top}
          <Field label="Approval card" hint={scanned ? <span role="status" className={scanned.ok ? "text-emerald-400" : "text-amber-400"}>{scanned.text}</span> : "Scan the QR code, or type the number on the card and press Enter. Each card adds a line. Not needed to receive."}>
            <input className={controlInset} value={scan} disabled={scanning} placeholder="CA-…" onChange={e => setScan(e.target.value)} onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void addCard(scan); } }} />
          </Field>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <CustomerField required parties={parties} value={head.partyId} onChange={chooseExporter} onAdded={p => setParties(ps => withCustomer(ps, p))} />
            <Field label="Customer order" hint={!head.partyId || orders.length ? "Fills the lines below" : "No order of this customer is waiting for fabric"}>
              <SelectField inset value="" disabled={!orders.length} onChange={e => { if (e.target.value) fillFrom(e.target.value); }}>
                <option value="">{orders.length ? "Fill from an order…" : "None open"}</option>
                {orders.map(o => <option key={o.orderId} value={o.orderId}>{orderName(o)}</option>)}
              </SelectField>
            </Field>
            <Field label="Customer's gate pass no." required><input className={controlInset} value={head.gatePassNo} onChange={e => setH({ gatePassNo: e.target.value })} /></Field>
            <Field label="Gate pass date" required><input type="date" className={controlInset} value={head.gatePassDate} onChange={e => setH({ gatePassDate: e.target.value })} /></Field>
            <Field label="Received on" required className="col-span-2 sm:col-span-1">
              <div className="flex gap-1.5">
                <input type="date" aria-label="Received date" className={controlInset} value={head.receivedDate} onChange={e => setH({ receivedDate: e.target.value })} />
                <input type="time" aria-label="Received time" className={controlInset} value={head.receivedTime} onChange={e => setH({ receivedTime: e.target.value })} />
              </div>
            </Field>
            <Field label="Expected Completion Date"><input type="date" className={controlInset} value={head.expectedDate} onChange={e => setH({ expectedDate: e.target.value })} /></Field>
          </div>
          <details className="group">
            <summary className={`${link} cursor-pointer`}>Vehicle, driver, gate pass photo and remarks</summary>
            <div className="mt-3 grid grid-cols-2 gap-3">
            <Field label="Vehicle"><input className={controlInset} value={head.vehicle} onChange={e => setH({ vehicle: e.target.value })} /></Field>
            <Field label="Driver"><input className={controlInset} value={head.driver} onChange={e => setH({ driver: e.target.value })} /></Field>
            <Field label="Gate pass photo"><input type="file" accept="image/*,application/pdf" className="text-[12px] text-stone-400" onChange={e => setPhoto(e.target.files?.[0] ?? null)} /></Field>
            <Field label="Remarks"><input className={controlInset} value={head.note} onChange={e => setH({ note: e.target.value })} /></Field>
            </div>
          </details>

          <div className="space-y-3">
            {lines.map((l, idx) => {
              const trim = itemById.get(l.itemId)?.materialSpec?.type === "trim";
              const f = lineFigures(l);
              const diff = weightDifference(l, opts.weightLimitPct);
              const limit = opts.processes[l.processes.find(p => opts.processes[p]) ?? ""];
              const reach = trim ? null : reachCheck({
                greyGsm: num(l.greyGsm), greyWidth: num(l.greyWidth), greyForm: l.greyWidthForm,
                requiredGsm: num(l.reqGsm), requiredWidth: num(l.reqWidth), requiredForm: l.reqWidthForm,
              }, limit);
              return (
                <div key={idx} className="rounded-lg border border-stone-800 p-3 space-y-3">
                  {!l.more && (
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-[13px] font-medium text-stone-100">{itemById.get(l.itemId)?.name ?? "Fabric"} <span className="text-stone-300">· {opts.shades.find(s => s.id === l.shadeId)?.name ?? "colour"}</span></p>
                        <p className="text-[12px] text-stone-400">{[...l.processes, ...l.finishes, l.reqGsm && `${l.reqGsm} gsm`, l.reqWidth && `${l.reqWidth}" ${l.reqWidthForm}`, l.styleNo && `style ${l.styleNo}`].filter(Boolean).join(" · ")}</p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        {notHere(l) && <span className="text-[12px] text-stone-500">Not on this truck: left on the order</span>}
                        <button type="button" className={link} onClick={() => set(idx, { more: true, extra: true })}>More details</button>
                      </div>
                    </div>
                  )}
                  {l.more && notHere(l) && <p className="text-[12px] text-stone-500">Not on this truck: left on the order. Enter what arrived to receive it.</p>}
                  {l.more && <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <Field label={`Line ${idx + 1}: fabric or trim`} required className="col-span-2">
                      <SelectField inset value={l.itemId} onChange={e => (e.target.value === CREATE_NEW ? setNewMaterialFor(idx) : choose(idx, { itemId: e.target.value }))}>
                        <option value="">Choose…</option>
                        {items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                        <option value={CREATE_NEW}>+ Add new fabric or trim…</option>
                      </SelectField>
                    </Field>
                    <Field label="Colour" required hint={head.partyId ? undefined : "Choose the customer first"}>
                      <SelectField inset value={l.shadeId} onChange={e => (e.target.value === CREATE_NEW ? setNewShadeFor(idx) : choose(idx, { shadeId: e.target.value, dyeLotNo: "" }))}>
                        <option value="">Choose…</option>
                        {opts.shades.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                        {head.partyId && <option value={CREATE_NEW}>+ Add new colour…</option>}
                      </SelectField>
                    </Field>
                    <Field label="Customer's lot no." hint="Written on their rolls"><input className={controlInset} value={l.sourceLotNo} onChange={e => set(idx, { sourceLotNo: e.target.value })} /></Field>
                  </div>}
                  {(() => {
                    const all = l.itemId && l.shadeId ? fits(l) : [];
                    if (!all.length) return null;
                    const o = all.find(x => x.id === l.orderLineId);
                    // Another line of this same receipt may take from the same order line.
                    const others = o ? lines.reduce((s, x, i) => s + (i !== idx && x.orderLineId === o.id ? lineFigures(x).weightReceived || 0 : 0), 0) : 0;
                    const says = o ? receivingAgainst(o.ordered, o.received + others, f.weightReceived || 0) : null;
                    return (
                      <div className="flex flex-wrap items-center gap-3">
                        <div className={l.more ? "w-80" : "hidden"}>
                          <SelectField inset aria-label={`Line ${idx + 1} customer order`} value={l.orderLineId} onChange={e => set(idx, { orderLineId: e.target.value })}>
                            <option value="">Not against an order</option>
                            {all.map(x => <option key={x.id} value={x.id}>Order {orderName(x)} · {fmt.weight(x.toCome)} kg to come</option>)}
                          </SelectField>
                        </div>
                        {says && <p className={`text-[12px] ${says.over ? "text-amber-400" : "text-stone-400"}`}>{says.text}{o!.expectedDate && o!.expectedDate < head.receivedDate ? " The order's completion date has passed: agree a new one." : ""}</p>}
                      </div>
                    );
                  })()}
                  {(() => {
                    const a = opts.approved.find(x => x.itemId === l.itemId && x.shadeId === l.shadeId);
                    if (!a || notHere(l)) return null;
                    const off = gsmLooksOff(num(l.greyGsm), a.gsm, opts.gsmTolerancePct);
                    return (
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 items-end">
                        <Field label="Does it look like the approved fabric?" className="col-span-2" hint={off ? <span className="text-amber-400">The grey GSM is far from the {fmt.qty(a.gsm!)} the lab tested. Look again.</span> : `${a.approvalNo}${a.gsm ? `, tested at ${fmt.qty(a.gsm)} gsm` : ""}`}>
                          <SelectField inset value={l.fabricCheck} onChange={e => set(idx, { fabricCheck: e.target.value })}><option value="">Not checked</option><option value="yes">Yes</option><option value="no">No</option></SelectField>
                        </Field>
                        {l.fabricCheck === "no" && <Field label="How does it differ?" required className="col-span-2" hint="The lab is told to test it"><input className={controlInset} value={l.fabricCheckNote} onChange={e => set(idx, { fabricCheckNote: e.target.value })} /></Field>}
                      </div>
                    );
                  })()}
                  {!trim && (() => {
                    const last = history.find(h => h.itemId === l.itemId && h.reqGsm === num(l.reqGsm) && (!h.form || h.form === l.reqWidthForm));
                    return last ? <p className="text-[12px] text-stone-400">Last passed test for this fabric and GSM: {fmt.qty(last.gsm)} gsm{last.width ? ` at ${fmt.qty(last.width)}"` : ""} ({last.reportNo}).</p> : null;
                  })()}
                  {!l.more && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      <Field label="Customer's lot no."><input className={controlInset} value={l.sourceLotNo} onChange={e => set(idx, { sourceLotNo: e.target.value })} /></Field>
                      <Field label="Dye lot" hint="Pick or type a new one; can wait">
                        <input className={controlInset} list={`dye-lots-${idx}`} value={l.dyeLotNo} onChange={e => set(idx, { dyeLotNo: e.target.value })} />
                        <datalist id={`dye-lots-${idx}`}>{opts.dyeLots.filter(d => d.shadeId === l.shadeId).map(d => <option key={d.no} value={d.no} />)}</datalist>
                      </Field>
                      <Field label="Expected Completion Date"><input type="date" className={controlInset} value={l.expectedDate || head.expectedDate || orderDate(opts.orderLines.find(o => o.id === l.orderLineId), head.receivedDate)} onChange={e => set(idx, { expectedDate: e.target.value })} /></Field>
                    </div>
                  )}
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    <Field label="Rolls on gate pass" required><input inputMode="numeric" className={controlInset} value={l.rollsGate} onChange={e => set(idx, { rollsGate: e.target.value })} /></Field>
                    <Field label="Weight on gate pass (kg)" required><input inputMode="decimal" className={controlInset} value={l.weightGate} onChange={e => set(idx, { weightGate: e.target.value })} /></Field>
                    <Field label="How it was weighed">
                      <SelectField inset value={l.method} onChange={e => set(idx, { method: e.target.value as Line["method"] })}>
                        <option value="total">All together</option><option value="rolls">Roll by roll</option>
                      </SelectField>
                    </Field>
                    <Field label="Rolls received" required>
                      <input inputMode="numeric" className={controlInset} readOnly={l.method === "rolls"} value={l.method === "rolls" ? String(f.rollsReceived) : l.rollsReceived} onChange={e => set(idx, { rollsReceived: e.target.value })} />
                    </Field>
                    <Field label="Weight received (kg)" required>
                      <input inputMode="decimal" className={controlInset} readOnly={l.method === "rolls"} value={l.method === "rolls" ? String(f.weightReceived) : l.weightReceived} onChange={e => set(idx, { weightReceived: e.target.value })} />
                    </Field>
                  </div>
                  {l.method === "rolls" && (
                    <Field label="Roll weights (kg)" error={f.rollError ?? undefined} hint="Type a weight, press Enter, type the next roll.">
                      <textarea className={`${controlInset} h-24 font-mono`} value={l.rolls} onChange={e => set(idx, { rolls: e.target.value })} />
                    </Field>
                  )}
                  {diff && (
                    <p className={`text-[12px] tabular-nums ${diff.flagged ? "text-amber-400" : "text-stone-500"}`}>
                      Difference {diff.kg > 0 ? "+" : ""}{fmt.qty(diff.kg)} kg ({diff.pct > 0 ? "+" : ""}{fmt.qty(Math.round(diff.pct * 100) / 100)}%)
                      {diff.rollFlag ? ` · ${f.rollsReceived} rolls against ${f.rollsGate} on the gate pass` : ""}
                    </p>
                  )}
                  {diff?.flagged && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <Field label="Reason" required>
                        <SelectField inset value={l.diffReason} onChange={e => set(idx, { diffReason: e.target.value })}>
                          <option value="">Choose…</option>{DIFF_REASONS.map(r => <option key={r.value} value={r.value}>{r.label}</option>)}
                        </SelectField>
                      </Field>
                      <Field label="Note" required={l.diffReason === "other"} className="col-span-2 sm:col-span-3"><input className={controlInset} value={l.diffNote} onChange={e => set(idx, { diffNote: e.target.value })} /></Field>
                    </div>
                  )}
                  {l.more && <button type="button" aria-expanded={l.extra} className={link} onClick={() => set(idx, { extra: !l.extra })}>{l.extra ? "Hide the rest of the gate pass" : "More on the gate pass: GSM, width, dye method, PDO, style, dye lot, date"}</button>}
                  {l.more && l.extra && <>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Dye lot" hint="Pick or type a new one; can wait">
                      <input className={controlInset} list={`dye-lots-${idx}`} value={l.dyeLotNo} onChange={e => set(idx, { dyeLotNo: e.target.value })} />
                      <datalist id={`dye-lots-${idx}`}>{opts.dyeLots.filter(d => d.shadeId === l.shadeId).map(d => <option key={d.no} value={d.no} />)}</datalist>
                    </Field>
                    <Field label="Expected Completion Date" hint="If this line has its own">
                      <input type="date" className={controlInset} value={l.expectedDate || head.expectedDate || orderDate(opts.orderLines.find(o => o.id === l.orderLineId), head.receivedDate)} onChange={e => set(idx, { expectedDate: e.target.value })} />
                    </Field>
                  </div>
                  <div className="flex flex-wrap items-center gap-4 text-[12px]">
                    <span className="text-stone-500">Dye method, if the gate pass says it</span>
                    <ProcessPicker usual={usualProcesses(items.find(x => x.id === l.itemId)?.materialSpec?.fibres)} value={l.processes} onChange={v => set(idx, { processes: v })} />
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="PDO number" hint="As printed on the gate pass"><input className={controlInset} value={l.pdoNo} onChange={e => set(idx, { pdoNo: e.target.value })} /></Field>
                    <Field label="Style number" hint="As printed on the gate pass"><input className={controlInset} value={l.styleNo} onChange={e => set(idx, { styleNo: e.target.value })} /></Field>
                  </div>
                  <div className="flex flex-wrap gap-4 text-[12px] text-stone-300">
                    <span className="text-stone-500">Finishes, if the gate pass says them</span>
                    {FINISHES.map(x => (
                      <label key={x} className="flex items-center gap-1.5">
                        <input type="checkbox" checked={l.finishes.includes(x)} onChange={e => set(idx, { finishes: e.target.checked ? [...l.finishes, x] : l.finishes.filter(y => y !== x) })} />{x}
                      </label>
                    ))}
                  </div>
                  </>}
                  {!trim && l.more && l.extra && (
                    <>
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <Field label="Finished GSM wanted"><input inputMode="decimal" className={controlInset} value={l.reqGsm} onChange={e => set(idx, { reqGsm: e.target.value })} /></Field>
                        {widthField("Finished width wanted (in)", l.reqWidth, l.reqWidthForm, v => set(idx, { reqWidth: v }), v => set(idx, { reqWidthForm: v }))}
                        <Field label="Grey GSM now"><input inputMode="decimal" className={controlInset} value={l.greyGsm} onChange={e => set(idx, { greyGsm: e.target.value })} /></Field>
                        {widthField("Grey width now (in)", l.greyWidth, l.greyWidthForm, v => set(idx, { greyWidth: v }), v => set(idx, { greyWidthForm: v }))}
                      </div>
                      {reach && (
                        <p className={`text-[12px] ${reach.verdict === "Unlikely" ? "text-rose-400" : reach.verdict === "Borderline" ? "text-amber-400" : "text-stone-400"}`}>
                          {reach.verdict ? `${reach.verdict}. ` : ""}
                          {Math.abs(reach.changePct) < 0.05 ? "No length change needed" : `Length must ${reach.changePct < 0 ? "shorten" : "lengthen"} ${fmt.qty(Math.round(Math.abs(reach.changePct) * 10) / 10)}%`}
                          {reach.lossAssumedZero ? " (weight loss taken as 0: no limits set for this process)." : "."}
                          {reach.gsmRange ? ` GSM reachable at this width: ${Math.round(reach.gsmRange[0])} to ${Math.round(reach.gsmRange[1])}.` : ""}
                        </p>
                      )}
                    </>
                  )}
                  {lines.length > 1 && (
                    <button type="button" onClick={() => setLines(ls => ls.filter((_, i) => i !== idx))}
                      className="flex items-center gap-1 text-[12px] text-stone-500 hover:text-rose-400"><Trash2 size={13} /> Remove this line</button>
                  )}
                </div>
              );
            })}
            <button type="button" onClick={() => setLines(ls => [...ls, copyLine(ls[ls.length - 1])])}
              className="flex items-center gap-1.5 text-[13px] text-stone-300 hover:text-white"><Plus size={14} /> Add another line</button>
          </div>
        </div>
      </Drawer>
      {/* After the drawer in the DOM, so they open on top of it and confirmations still open above both. */}
      {newMaterialFor != null && (
        <MaterialDrawer picking onClose={() => setNewMaterialFor(null)}
          onSaved={async id => { const at = newMaterialFor; setNewMaterialFor(null); await loadItems(); if (id) choose(at, { itemId: id }); }} />
      )}
      {newShadeFor != null && head.partyId && (
        <ShadesDrawer partyId={head.partyId} onClose={() => setNewShadeFor(null)}
          onCreated={async id => { const at = newShadeFor; setNewShadeFor(null); await loadOptions(head.partyId); set(at, { shadeId: id, dyeLotNo: "" }); }} />
      )}
    </>
  );
}
