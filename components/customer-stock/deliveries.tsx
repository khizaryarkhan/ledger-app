"use client";

/**
 * Customer deliveries: goods a customer owns, handed back after processing, by quantity and lot number. Nothing here posts to the
 * books. Pick a customer, tick what to hand back (finished loads only; a load on hold or that failed a check is shown but cannot
 * go), and post. A delivery can be voided until it has been invoiced.
 */

import { useEffect, useMemo, useState } from "react";
import { Plus, RefreshCw, Printer, Undo2, ReceiptText, Tag } from "lucide-react";
import {
  useListView, ListPage, ListPageHeader, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, listNumCell, listCheckCell, listCheckbox, type ListColumn,
} from "@/components/list-view";
import { RowMenu, StatusTabs } from "@/components/row-actions";
import { matches } from "@/lib/dyeing/batch-list";
import { ListSearch, useRowSelection, ListSelectionBar } from "@/components/list-chrome";
import { InvoiceDeliveriesDrawer } from "@/components/customer-stock/invoice-drawer";
import { RatesDrawer } from "@/components/customer-stock/rates-drawer";
import { useJob } from "@/components/use-job";
import { Button, Toast } from "@/components/ui";
import { Drawer, DrawerFooter, Field, SelectField, controlInset, th, t } from "@/components/form-kit";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDate, localToday } from "@/lib/format";
import { greyPart, waste } from "@/lib/dyeing/challan";

type Row = {
  id: string; deliveryNo: string | null; deliveryDate: string; ref: string | null; status: string; partyId: string; partyName: string | null;
  lineCount: number; outTotal: number; invoiced: boolean; invoicedLines: number; billableLines: number; invoiceNo: string | null;
};
type Share = {
  batchId: string; batchNo: string | null; lotId: string; lotNo: string | null; sourceLotNo: string | null; itemName: string; uom: string | null;
  outQty: number; delivered: number; rerunTaken: number; remaining: number; available: number; blocked: string | null; blockedText: string | null; quality: string; label: string;
  challan?: { dyeLotNo: string | null; greyTotal: number | null; effectiveOut: number; deliveredBefore: number; greyBefore: number; rollsLeft: number | null };
};

export function DeliveryRegister() {
  const { may } = useJob();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [open, setOpen] = useState(false);
  const [ratesOpen, setRatesOpen] = useState(false);
  const [invoicing, setInvoicing] = useState<string[] | null>(null);
  const [toast, setToast] = useState<any>(null);
  async function load() {
    const r = await fetch("/api/customer-stock/deliveries");
    const d = await r.json().catch(() => []);
    setRows(Array.isArray(d) ? d : []);
  }
  useEffect(() => { load(); }, []);

  async function voidIt(r: Row) {
    if (!await askConfirm(`Void ${r.deliveryNo ?? "this delivery"}? The quantity goes back onto the customer's lots.`)) return;
    const res = await fetch(`/api/customer-stock/deliveries/${r.id}`, { method: "DELETE" });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setToast({ message: d?.error || "Could not void it.", type: "error" }); return; }
    setToast({ message: `${r.deliveryNo} voided`, type: "success" });
    load();
  }

  const list = useMemo(() => rows ?? [], [rows]);
  const canVoid = (r: Row) => r.status === "Posted" && !r.invoiced;
  const toBill = (r: Row) => canVoid(r) && r.billableLines > 0;   // returned goods reworked at our cost carry nothing to bill
  const [view, setView] = useState<"all" | "bill" | "billed" | "void">("all");
  const [q, setQ] = useState("");
  const found = useMemo(() => list.filter(r => matches(q, [r.deliveryNo, r.partyName, r.ref, r.invoiceNo])), [list, q]);
  const inView = (r: Row, v: typeof view) => (v === "all" ? true : v === "bill" ? toBill(r) : v === "billed" ? r.invoiced : r.status === "Void");
  const shown = useMemo(() => found.filter(r => inView(r, view)), [found, view]);
  const tabs = ([["all", "All"], ["bill", "To invoice"], ["billed", "Invoiced"], ["void", "Void"]] as [typeof view, string][])
    .map(([key, label]): { key: typeof view; label: string; count: number } => ({ key, label, count: found.filter(r => inView(r, key)).length }));
  const COLS = useMemo<ListColumn<Row>[]>(() => [
    { key: "no", label: "Delivery", sort: r => r.deliveryNo, filter: { kind: "text", value: r => r.deliveryNo ?? "" } },
    { key: "date", label: "Date", sort: r => r.deliveryDate, descFirst: true },
    { key: "customer", label: "Customer", sort: r => r.partyName ?? "", filter: { kind: "multi", value: r => r.partyName ?? "" } },
    { key: "ref", label: "Reference", sort: r => r.ref ?? "", filter: { kind: "text", value: r => r.ref ?? "" } },
    { key: "lines", label: "Lots", align: "right", sort: r => r.lineCount },
    { key: "out", label: "Delivered", align: "right", sort: r => r.outTotal, sum: r => (r.status === "Void" ? 0 : r.outTotal) },
    { key: "inv", label: "Invoiced", sort: r => (r.invoiced ? 1 : 0), filter: { kind: "multi", value: r => (r.invoiced ? "Invoiced" : "Not invoiced") } },
    { key: "status", label: "Status", sort: r => r.status, filter: { kind: "multi", value: r => r.status } },
  ], []);
  const lv = useListView(shown, COLS, { storageKey: "customer-deliveries", defaultSort: "date", defaultDir: "desc" });
  const sel = useRowSelection(lv.rows);
  // Only posted, not-yet-invoiced deliveries of ONE customer can go on an invoice.
  const picked = lv.rows.filter(r => sel.isSelected(r.id));
  const billable = picked.filter(toBill);
  const oneCustomer = new Set(billable.map(r => r.partyId)).size <= 1;

  return (
    <ListPage>
      <ListPageHeader title="Customer deliveries" subtitle="Goods handed back to the customer who owns them, by quantity and lot number. Nothing here posts to your books or changes your own stock.">
        <button onClick={load} className="p-2 rounded-lg hover:bg-stone-800 text-stone-500" title="Refresh"><RefreshCw size={15} className={rows === null ? "animate-spin" : ""} /></button>
        {may("bill") && <Button variant="ghost" icon={Tag} onClick={() => setRatesOpen(true)}>Prices</Button>}
        {may("deliver") && <Button icon={Plus} onClick={() => setOpen(true)}>New delivery</Button>}
      </ListPageHeader>
      {rows === null ? <p className="px-4 py-8 text-center text-[13px] text-stone-500">Loading…</p> : (
        <>
          <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-stone-800 bg-stone-950 shrink-0 flex-wrap">
            <StatusTabs label="Deliveries to show" tabs={tabs} value={view} onChange={setView} />
            <ListSearch value={q} onChange={setQ} placeholder="Search delivery, customer…" />
          </div>
          <ListToolbar lv={lv} noun="delivery" plural="deliveries" filtered={!!q.trim()} />
          <ListChips lv={lv} />
          {sel.count > 0 && may("bill") && (
            <ListSelectionBar onClear={sel.clear} summary={<>{sel.count} deliver{sel.count === 1 ? "y" : "ies"} selected</>}>
              {billable.length > 0 && oneCustomer
                ? <Button icon={ReceiptText} onClick={() => setInvoicing(billable.map(r => r.id))}>Invoice the work done ({billable.length})</Button>
                : <span className="text-[12px] text-stone-400">{!oneCustomer ? "Choose deliveries of one customer to invoice them." : "Only posted deliveries with work not yet invoiced can be invoiced."}</span>}
            </ListSelectionBar>
          )}
          <ListScroll lv={lv} empty={list.length === 0 ? "No deliveries yet. Finish a batch for a customer's goods, then hand them back here." : "No deliveries here. Try another tab, or clear the search and filters."}>
            <table className={listTable}>
              <ListHead lv={lv} selection={sel.selection} trailing={1} />
              <tbody>
                {lv.rows.map(r => (
                  <tr key={r.id} className={listRow(sel.isSelected(r.id))}>
                    <td className={listCheckCell}>
                      <input type="checkbox" checked={sel.isSelected(r.id)} onChange={() => sel.toggleOne(r.id)} className={listCheckbox} aria-label={`Select ${r.deliveryNo ?? "delivery"}`} />
                    </td>
                    <td className="px-2 py-2"><a href={`/print/customer-delivery/${r.id}`} target="_blank" rel="noopener noreferrer" title="Open the delivery note" className="font-mono text-[12px] text-sky-400 hover:underline">{r.deliveryNo}</a></td>
                    <td className="px-2 py-2 text-stone-300">{formatDate(r.deliveryDate)}</td>
                    <td className="px-2 py-2 text-stone-300">{r.partyName}</td>
                    <td className="px-2 py-2 text-stone-400">{r.ref ?? "—"}</td>
                    <td className={`${listNumCell} text-stone-300`}>{r.lineCount}</td>
                    <td className={`${listNumCell} text-stone-200`}>{fmt.qty(r.outTotal)}</td>
                    <td className={`px-2 py-2 text-[12px] ${r.invoiced ? "text-emerald-400" : "text-stone-500"}`}>{r.invoiced ? (r.invoiceNo ?? "Invoiced") : "—"}</td>
                    <td className={`px-2 py-2 ${r.status === "Void" ? "text-stone-600 line-through" : "text-stone-300"}`}>{r.status}</td>
                    <td className="px-2 py-2">
                      <div className="flex justify-end items-center gap-1.5 whitespace-nowrap">
                        {toBill(r) && may("bill") && <Button size="sm" variant="secondary" onClick={() => setInvoicing([r.id])}>Invoice</Button>}
                        <RowMenu label={r.deliveryNo ?? "this delivery"} items={[
                          { label: "Open delivery note", icon: Printer, href: `/print/customer-delivery/${r.id}` },
                          canVoid(r) && may("deliver") && { label: "Void delivery", icon: Undo2, danger: true, onClick: () => voidIt(r) },
                        ]} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
              {lv.rows.length > 0 && <ListFoot lv={lv} noun="delivery" plural="deliveries" selectable trailing={1} />}
            </table>
          </ListScroll>
        </>
      )}
      {ratesOpen && <RatesDrawer onClose={() => setRatesOpen(false)} />}
      {invoicing && <InvoiceDeliveriesDrawer deliveryIds={invoicing} onClose={() => setInvoicing(null)} onDone={msg => { setInvoicing(null); sel.clear(); setToast({ message: msg, type: "success" }); load(); }} />}
      {open && <NewDeliveryDrawer onClose={() => setOpen(false)} onDone={msg => { setOpen(false); setToast({ message: msg, type: "success" }); load(); }} />}
      <Toast toast={toast} onClose={() => setToast(null)} />
    </ListPage>
  );
}

/** `partyId` and `dyeLotNo` open it for one job, with everything of that lot already ticked. */
export function NewDeliveryDrawer({ partyId: forParty = "", dyeLotNo, onClose, onDone }: { partyId?: string; dyeLotNo?: string; onClose: () => void; onDone: (message: string) => void }) {
  const [posted, setPosted] = useState<{ id: string; message: string } | null>(null);
  const [parties, setParties] = useState<{ id: string; name: string }[]>([]);
  const [partyId, setPartyId] = useState(forParty);
  const [date, setDate] = useState(localToday());
  const [ref, setRef] = useState("");
  const [note, setNote] = useState("");
  const [shares, setShares] = useState<Share[] | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [rolls, setRolls] = useState<Record<string, string>>({});
  const [vehicle, setVehicle] = useState("");
  const [driver, setDriver] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const key = (s: Share) => `${s.batchId}|${s.lotId}`;

  useEffect(() => {
    fetch("/api/customers").then(r => r.json()).then(d => setParties(Array.isArray(d) ? d.map((p: any) => ({ id: p.id, name: p.name })).sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)) : [])).catch(() => {});
  }, []);
  useEffect(() => {
    setShares(null); setQty({}); setRolls({});
    if (!partyId) return;
    fetch(`/api/customer-stock/deliveries/available?partyId=${partyId}`).then(r => r.json()).then(d => {
      const list: Share[] = Array.isArray(d) ? d : [];
      setShares(list);
      if (dyeLotNo && partyId === forParty) tick(list.filter(s => s.challan?.dyeLotNo === dyeLotNo), true);
    }).catch(() => setShares([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [partyId]);

  // A line already handed back in full is history, not something to send.
  // The job this was opened for comes first.
  const own = (s: Share) => (dyeLotNo && s.challan?.dyeLotNo === dyeLotNo ? 0 : 1);
  const ready = (shares ?? []).filter(x => x.remaining > 0).sort((a, b) => own(a) - own(b));
  const chosen = (shares ?? []).filter(s => qty[key(s)] !== undefined);
  const problem = (s: Share) => { const q = Number(qty[key(s)]); return !(q > 0) ? "Enter a quantity." : q > s.available + 1e-9 ? `Only ${fmt.qty(s.available)} is left.` : null; };
  const canPost = !!partyId && chosen.length > 0 && chosen.every(s => !problem(s));
  const total = chosen.reduce((sum, s) => sum + (Number(qty[key(s)]) || 0), 0);

  // Ticking a lot or a line fills in all that is left of it.
  function tick(list: Share[], on: boolean) {
    const open = list.filter(s => !s.blocked && s.available > 0);
    setQty(q => { const n = { ...q }; for (const s of open) { if (on) n[key(s)] = String(s.available); else delete n[key(s)]; } return n; });
    setRolls(r => { const n = { ...r }; for (const s of open) { if (on && s.challan?.rollsLeft != null) n[key(s)] = String(s.challan.rollsLeft); else delete n[key(s)]; } return n; });
  }
  const lotsOf = [...new Set((shares ?? []).map(s => s.challan?.dyeLotNo).filter(Boolean))] as string[];
  const lineWaste = (s: Share) => {
    const q = Number(qty[key(s)]), c = s.challan;
    return c && q > 0 ? waste(greyPart(c.greyTotal, c.effectiveOut, c.deliveredBefore, q, c.greyBefore), q) : null;
  };
  const gained = chosen.filter(s => (lineWaste(s)?.kg ?? 0) < 0);

  // A part quantity is a part of the rolls too, which only the person loading knows: clear it to be typed.
  function changeQty(s: Share, v: string) {
    setQty(q => ({ ...q, [key(s)]: v }));
    if (Number(v) < s.available) setRolls(r => ({ ...r, [key(s)]: "" }));
  }

  async function post() {
    setSaving(true); setErr(null);
    const r = await fetch("/api/customer-stock/deliveries", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ partyId, date, ref, note, vehicle, driver, lines: chosen.map(s => ({ batchId: s.batchId, lotId: s.lotId, qty: Number(qty[key(s)]), rolls: rolls[key(s)] ?? null })) }) });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) { setErr(d?.error || "Could not post the delivery."); return; }
    setPosted({ id: d.id, message: `${d.deliveryNo} posted · ${fmt.weight(d.outTotal)} delivered to ${d.partyName}` });
  }

  // The goods cannot leave without their paper, so it is offered at the moment the delivery exists.
  if (posted) return (
    <Drawer title="Delivery posted" onClose={() => onDone(posted.message)}
      footer={<div className="flex justify-end gap-2 px-5 py-3"><Button variant="ghost" onClick={() => onDone(posted.message)}>Done</Button>
        <a href={`/print/customer-delivery/${posted.id}`} target="_blank" rel="noopener noreferrer" className="inline-flex h-9 items-center rounded-md bg-emerald-600 px-4 text-[13px] font-medium text-white hover:bg-emerald-500">Print the challan</a></div>}>
      <p className="text-[13px] text-stone-200">{posted.message}.</p>
      <p className="mt-2 text-[13px] text-stone-400">Print the challan now to send with the goods. It can be printed again from Customer Deliveries.</p>
    </Drawer>
  );

  return (
    <Drawer title={dyeLotNo ? `Deliver dye lot ${dyeLotNo}` : "New delivery"} subtitle="Hand finished goods back to the customer who owns them." size="2xl" onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={post} saveLabel={chosen.length ? `Post delivery · ${fmt.qty(total)}` : "Post delivery"} err={err} saveDisabled={!canPost} />}>
      <div className="space-y-5">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          <Field label="Customer" required>
            <SelectField inset value={partyId} onChange={e => setPartyId(e.target.value)}><option value="">Choose…</option>{parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField>
          </Field>
          <Field label="Date" required><input type="date" className={controlInset} value={date} onChange={e => setDate(e.target.value)} /></Field>
          <Field label="Reference" hint="Gate pass or the customer's own delivery number."><input className={controlInset} value={ref} maxLength={64} onChange={e => setRef(e.target.value)} /></Field>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
          <Field label="Vehicle"><input className={controlInset} value={vehicle} maxLength={40} onChange={e => setVehicle(e.target.value)} /></Field>
          <Field label="Driver"><input className={controlInset} value={driver} maxLength={80} onChange={e => setDriver(e.target.value)} /></Field>
        </div>
        {lotsOf.length > 0 && (
          <div className="flex flex-wrap items-center gap-3 text-[13px] text-stone-300">
            <span className="text-stone-500">Send a whole dye lot</span>
            {lotsOf.map(no => {
              const mine = (shares ?? []).filter(s => s.challan?.dyeLotNo === no && !s.blocked && s.available > 0);
              return (
                <label key={no} className="flex items-center gap-1.5">
                  <input type="checkbox" disabled={!mine.length} checked={mine.length > 0 && mine.every(s => qty[key(s)] !== undefined)} onChange={e => tick(mine, e.target.checked)} />{no}
                </label>
              );
            })}
          </div>
        )}
        {gained.length > 0 && <p className="text-[12px] text-amber-400">Finished weight is above grey weight on {gained.map(s => s.challan?.dyeLotNo ?? s.lotNo).join(", ")}. It will print as negative wastage.</p>}
        {partyId && (
          <div>
            <p className="text-[13px] font-medium text-stone-200 mb-2">Goods ready to hand back</p>
            {shares === null ? <p className="text-[13px] text-stone-500">Loading…</p> : ready.length === 0 ? (
              <p className={t.secondary}>Nothing is ready for this customer. Goods are ready once the batch they were in is finished.</p>
            ) : (
              <div className="rounded-lg border border-stone-800 overflow-hidden">
                <table className="w-full text-[12px]">
                  <thead><tr className="border-b border-stone-800"><th className="w-8" /><th className={th}>Lot</th><th className={th}>Batch</th><th className={th}>Item</th><th className={`${th} text-right`}>Came out</th><th className={`${th} text-right`}>Left to deliver</th><th className={`${th} text-right w-28`}>Deliver</th><th className={`${th} text-right w-20`}>Rolls</th><th className={`${th} text-right`}>Wast.</th></tr></thead>
                  <tbody>
                    {ready.map(s => {
                      const on = qty[key(s)] !== undefined, bad = on ? problem(s) : null;
                      return (
                        <tr key={key(s)} className={`h-11 border-b border-stone-800/60 last:border-0 ${s.blocked ? "opacity-60" : ""}`}>
                          <td className="px-2"><input type="checkbox" disabled={!!s.blocked || s.available <= 0} checked={on} aria-label={`Deliver ${s.label}`}
                            onChange={e => tick([s], e.target.checked)} /></td>
                          <td className="px-2.5 py-1.5"><span className="font-mono text-stone-200">{s.lotNo}</span>{s.sourceLotNo ? <span className="text-stone-500"> ({s.sourceLotNo})</span> : null}</td>
                          <td className="px-2.5 py-1.5 font-mono text-stone-400">{s.batchNo}{s.challan?.dyeLotNo && <div className="text-stone-500">lot {s.challan.dyeLotNo}</div>}</td>
                          <td className="px-2.5 py-1.5 text-stone-300">{s.itemName}</td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{fmt.qty(s.outQty)} {s.uom ?? ""}</td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-200">{s.blocked ? <span className="text-amber-400">{s.blockedText}</span> : fmt.qty(s.available)}</td>
                          <td className="px-2 py-1">{on ? <input inputMode="decimal" className={`${controlInset} text-right tabular-nums ${bad ? "border-rose-700" : ""}`} value={qty[key(s)]} onChange={e => changeQty(s, e.target.value)} title={bad ?? undefined} /> : null}</td>
                          <td className="px-2 py-1">{on ? <input inputMode="numeric" aria-label={`Rolls of ${s.label}`} className={`${controlInset} text-right tabular-nums`} value={rolls[key(s)] ?? ""} onChange={e => setRolls(r => ({ ...r, [key(s)]: e.target.value }))} /> : null}</td>
                          <td className="px-2.5 py-1.5 text-right tabular-nums">{on && lineWaste(s) ? <span className={lineWaste(s)!.kg < 0 ? "text-amber-400" : "text-stone-400"}>{fmt.qty(lineWaste(s)!.kg)} ({fmt.qty(lineWaste(s)!.pct)}%)</span> : null}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
        <Field label="Note"><input className={controlInset} value={note} maxLength={255} onChange={e => setNote(e.target.value)} /></Field>
        <p className={t.hint}>The customer's lot gives up what went out plus its share of the process loss, so a lot handed back in full is emptied. Nothing is posted to the books.</p>
      </div>
    </Drawer>
  );
}
