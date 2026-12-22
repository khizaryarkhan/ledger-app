"use client";

/**
 * Receive goods a customer owns. Opens as a side drawer (the app's rule for any form); the action is pinned
 * in the footer. Nothing here posts money: the goods are the customer's, held at no cost, tracked by lot.
 */

import { useEffect, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { fmt, localToday } from "@/lib/format";
import { parseRolls, rollTotal } from "@/lib/dyeing/rolls";
import { kindOf } from "@/lib/inventory/item-kinds";
import { clientReceiptError } from "@/lib/dyeing/ownership";

type Party = { id: string; name: string };
type Item = { id: string; name: string; baseUom: string | null; productType: string; status?: string | null };
type Line = { itemId: string; sourceLotNo: string; qty: string; packageCount: string; grossQty: string; altQty: string; altUom: string; descriptor: string; shade: string; wash: string; promisedDate: string; rolls: string };

const blankLine = (itemId = "", promisedDate = ""): Line => ({ itemId, sourceLotNo: "", qty: "", packageCount: "", grossQty: "", altQty: "", altUom: "", descriptor: "", shade: "", wash: "", promisedDate, rolls: "" });

/** The quantity a line will record: the roll total when rolls are listed, else what was typed. */
const lineQty = (l: Line): number | null => {
  const { rolls } = parseRolls(l.rolls);
  return rolls.length ? rollTotal(rolls) : l.qty === "" ? null : Number(l.qty);
};

export function ReceiveDrawer({ onClose, onDone }: { onClose: () => void; onDone: (summary: string) => void }) {
  const [parties, setParties] = useState<Party[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [partyId, setPartyId] = useState("");
  const [date, setDate] = useState(localToday());
  const [clientRef, setClientRef] = useState("");
  const [note, setNote] = useState("");
  const [lines, setLines] = useState<Line[]>([blankLine()]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [c, i] = await Promise.all([fetch("/api/customers"), fetch("/api/inventory/items?customerMaterial=only")]);
        const cj = await c.json(); const ij = await i.json();
        if (!live) return;
        setParties(Array.isArray(cj) ? cj.map((p: any) => ({ id: p.id, name: p.name })).sort((a: Party, b: Party) => a.name.localeCompare(b.name)) : []);
        setItems(Array.isArray(ij) ? ij.filter((x: Item) => kindOf(x.productType).tracked && x.status !== "Inactive") : []);
      } catch { if (live) setErr("Could not load customers and items."); }
    })();
    return () => { live = false; };
  }, []);

  const set = (idx: number, patch: Partial<Line>) => setLines(ls => ls.map((l, i) => i === idx ? { ...l, ...patch } : l));
  const itemById = useMemo(() => new Map(items.map(i => [i.id, i])), [items]);

  async function save() {
    const payload = {
      partyId, receivedDate: date, clientRef, note,
      lines: lines.map(l => ({
        itemId: l.itemId, sourceLotNo: l.sourceLotNo, qty: lineQty(l), rolls: l.rolls,
        packageCount: l.packageCount === "" ? null : Number(l.packageCount),
        grossQty: l.grossQty === "" ? null : Number(l.grossQty),
        altQty: l.altQty === "" ? null : Number(l.altQty), altUom: l.altUom, descriptor: l.descriptor,
        shade: l.shade, wash: l.wash, promisedDate: l.promisedDate,
      })),
    };
    const badRolls = lines.map(l => parseRolls(l.rolls).error).findIndex(Boolean);
    if (badRolls >= 0) { setErr(`Lot ${badRolls + 1}: ${parseRolls(lines[badRolls].rolls).error}`); return; }
    const why = clientReceiptError(payload);
    if (why) { setErr(why); return; }
    setSaving(true); setErr(null);
    try {
      const res = await fetch("/api/customer-stock", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not record the receipt");
      const mine = (data.lots ?? []).map((x: any) => `${x.lotNo} (${x.sourceLotNo})`).join(", ");
      onDone(`${data.receiptNo} recorded. Internal lot${(data.lots ?? []).length === 1 ? "" : "s"}: ${mine}.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Drawer
      title="Receive customer goods" size="2xl"
      subtitle="Goods the customer owns. Held at no cost and not on your books; each lot gets an internal lot number, and the customer's own lot number is kept beside it."
      onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Record receipt" err={err} />}
    >
      <div className="space-y-5">
        <div className="grid grid-cols-3 gap-3">
          <Field label="Customer" required>
            <SelectField inset value={partyId} onChange={e => setPartyId(e.target.value)}>
              <option value="">Choose…</option>
              {parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </SelectField>
          </Field>
          <Field label="Received on" required>
            <input type="date" className={controlInset} value={date} onChange={e => setDate(e.target.value)} />
          </Field>
          <Field label="Customer's delivery ref" hint="Their delivery note or gate pass">
            <input className={controlInset} value={clientRef} onChange={e => setClientRef(e.target.value)} />
          </Field>
        </div>

        <div className="space-y-3">
          {lines.map((l, idx) => {
            const it = itemById.get(l.itemId);
            const uom = it?.baseUom ?? "";
            return (
              <div key={idx} className="rounded-lg border border-stone-800 p-3 space-y-3">
                <div className="grid grid-cols-6 gap-3">
                  <Field label={`Lot ${idx + 1} item`} required className="col-span-3">
                    <SelectField inset value={l.itemId} onChange={e => set(idx, { itemId: e.target.value })}>
                      <option value="">Choose…</option>
                      {items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                    </SelectField>
                  </Field>
                  <Field label="Customer's lot no." required className="col-span-2">
                    <input className={controlInset} value={l.sourceLotNo} onChange={e => set(idx, { sourceLotNo: e.target.value })} />
                  </Field>
                  <Field label={uom ? `Quantity (${uom})` : "Quantity"} required>
                    <input inputMode="decimal" className={controlInset} value={parseRolls(l.rolls).rolls.length ? String(lineQty(l)) : l.qty}
                      readOnly={!!parseRolls(l.rolls).rolls.length} onChange={e => set(idx, { qty: e.target.value })} />
                  </Field>
                </div>
                <div className="grid grid-cols-6 gap-3">
                  <Field label="Packages" hint="Rolls, bags, pallets">
                    <input inputMode="numeric" className={controlInset} value={l.packageCount} onChange={e => set(idx, { packageCount: e.target.value })} />
                  </Field>
                  <Field label="Gross">
                    <input inputMode="decimal" className={controlInset} value={l.grossQty} onChange={e => set(idx, { grossQty: e.target.value })} />
                  </Field>
                  <Field label="Second measure">
                    <input inputMode="decimal" className={controlInset} value={l.altQty} onChange={e => set(idx, { altQty: e.target.value })} />
                  </Field>
                  <Field label="Its unit" hint="e.g. m">
                    <input className={controlInset} value={l.altUom} onChange={e => set(idx, { altUom: e.target.value })} />
                  </Field>
                  <Field label="Description" className="col-span-2" hint="Quality or grade as the customer names it">
                    <input className={controlInset} value={l.descriptor} onChange={e => set(idx, { descriptor: e.target.value })} />
                  </Field>
                </div>
                <div className="grid grid-cols-6 gap-3">
                  <Field label="Shade" className="col-span-2" hint="Job card: the colour asked for">
                    <input className={controlInset} value={l.shade} onChange={e => set(idx, { shade: e.target.value })} />
                  </Field>
                  <Field label="Wash" className="col-span-2">
                    <input className={controlInset} value={l.wash} onChange={e => set(idx, { wash: e.target.value })} />
                  </Field>
                  <Field label="Promised date" className="col-span-2" hint="When they expect it back">
                    <input type="date" className={controlInset} value={l.promisedDate} onChange={e => set(idx, { promisedDate: e.target.value })} />
                  </Field>
                </div>
                <Field label="Roll weights (optional)" hint={parseRolls(l.rolls).error ?? (parseRolls(l.rolls).rolls.length
                  ? `${parseRolls(l.rolls).rolls.length} rolls · ${fmt.qty(lineQty(l) ?? 0)} ${uom}. The quantity above is their total.`
                  : "Weigh each roll: one per line or separated by spaces. Batches then take whole rolls.")}>
                  <textarea className={`${controlInset} h-20 font-mono`} value={l.rolls} onChange={e => set(idx, { rolls: e.target.value })} />
                </Field>
                {lines.length > 1 && (
                  <button type="button" onClick={() => setLines(ls => ls.filter((_, i) => i !== idx))}
                    className="flex items-center gap-1 text-[12px] text-stone-500 hover:text-rose-400"><Trash2 size={13} /> Remove this lot</button>
                )}
              </div>
            );
          })}
          <button type="button" onClick={() => setLines(ls => [...ls, blankLine(ls[ls.length - 1]?.itemId, ls[ls.length - 1]?.promisedDate)])}
            className="flex items-center gap-1.5 text-[13px] text-stone-300 hover:text-white"><Plus size={14} /> Add another lot</button>
        </div>

        <Field label="Note">
          <input className={controlInset} value={note} onChange={e => setNote(e.target.value)} />
        </Field>
      </div>
    </Drawer>
  );
}
