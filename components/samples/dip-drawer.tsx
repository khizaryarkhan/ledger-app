"use client";

/** Record a lab dip as it was dyed. The weights are worked out while it is typed, and its amounts are kept for good. */

import { useEffect, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui";
import { CellSelect, Drawer, DrawerFooter, Field, Section, SelectField, cell, controlInset, t, th } from "@/components/form-kit";
import { uploadDipPhoto } from "@/components/customer-stock/gate-pass-photo";
import { TellCustomer, mailNote } from "@/components/customer-window/tell-customer";
import { tell } from "@/lib/dialogs";
import { localToday } from "@/lib/format";
import { kindOf } from "@/lib/inventory/item-kinds";
import { BASIS_LABEL } from "@/lib/formulas/formula";
import { LAB_GRAMS, LAB_STOCK_PCT, bathMl, dipName, labAmount, labFigure, readDip } from "@/lib/dyeing/lab-dips";
import type { DipRow } from "@/lib/dyeing/lab-dips-server";

type Item = { id: string; name: string; baseUom: string | null };
type Formula = { id: string; code: string; version: number; name: string; status: string; partyId: string | null };
type Line = { key: string; itemId: string; basis: string; amount: string; unit: string; step: string; stockPct: string };
const key = () => Math.random().toString(36).slice(2);
const blank = (): Line => ({ key: key(), itemId: "", basis: "pct_weight", amount: "", unit: "", step: "", stockPct: String(LAB_STOCK_PCT) });
/** Dyes are pipetted from a weak solution; salt and soda, given per litre, are weighed. */
const strengthFor = (basis: string) => (basis === "pct_weight" ? String(LAB_STOCK_PCT) : "");
const num = (v: string) => (v.trim() === "" ? null : Number(v));

export function DipDrawer({ sample, dips, from: memory, onClose, onDone }: { sample: { id: string; sampleNo: string; partyId: string }; dips: DipRow[]; /** A formula chosen from the colour memory to start from. */ from?: { id: string; name: string } | null; onClose: () => void; onDone: (message: string) => void }) {
  // Continue from what the customer wanted adjusted, else from the last one dyed.
  const from = dips.find(d => d.decision === "Adjust") ?? dips[0], waiting = dips.some(d => d.decision === "Pending");
  const fromDip = (d: DipRow): Line[] => d.recipe.lines.map(l => ({ key: key(), itemId: l.itemId, basis: l.basis, amount: String(l.amount), unit: l.unit ?? "", step: l.step ?? "", stockPct: l.stockPct == null ? "" : String(l.stockPct) }));
  const [start, setStart] = useState(from ? `dip:${from.id}` : "");
  const [startId, setStartId] = useState<string | null>(from?.recipe.startId ?? null);
  const [lines, setLines] = useState<Line[]>(from ? fromDip(from) : [blank()]);
  const [f, setF] = useState({ grams: String(from?.recipe.grams ?? LAB_GRAMS), ratio: from?.recipe.ratio == null ? "" : String(from.recipe.ratio), swatchPlace: from?.swatchPlace ?? "", note: "", sentDate: "", newRound: dips.length > 0 && !waiting });
  const [items, setItems] = useState<Item[]>([]);
  const [formulas, setFormulas] = useState<Formula[]>([]);
  const [photo, setPhoto] = useState<File | null>(null);
  const [mailTo, setMailTo] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const asked = useRef(0);   // only the last thing chosen may fill the lines
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }));
  const setLine = (k: string, p: Partial<Line>) => setLines(ls => ls.map(l => (l.key === k ? { ...l, ...p } : l)));

  useEffect(() => {
    fetch("/api/inventory/items").then(r => (r.ok ? r.json() : Promise.reject())).then((d: any[]) => setItems(d.filter(i => kindOf(i.productType).tracked).map(i => ({ id: i.id, name: i.name, baseUom: i.baseUom ?? null })))).catch(() => setErr("Could not load the dyes and chemicals."));
    fetch("/api/production/formulas?status=Approved").then(r => (r.ok ? r.json() : Promise.reject())).then((d: Formula[]) => setFormulas(d.filter(x => !x.partyId || x.partyId === sample.partyId))).catch(() => {});   // starting from blank still works
  }, [sample.partyId]);
  // The colour chosen in the memory opens with its own amounts, not with those of the last dip.
  useEffect(() => { if (memory) void startFrom(memory.id); }, [memory?.id]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function startFrom(v: string) {
    const mine = ++asked.current, was = start;
    setErr(null); setStart(v); setOpening(false);
    const dip = dips.find(d => `dip:${d.id}` === v);
    if (dip) { setStartId(dip.recipe.startId); setLines(fromDip(dip)); set({ grams: String(dip.recipe.grams), ratio: dip.recipe.ratio == null ? "" : String(dip.recipe.ratio) }); return; }
    if (!v) { setStartId(null); setLines([blank()]); return; }
    setOpening(true);
    const res = await fetch(`/api/production/formulas/${v}`).catch(() => null), d = await res?.json().catch(() => null);
    if (mine !== asked.current) return;
    setOpening(false);
    // The lines still belong to what was chosen before, so that is what the form says again.
    if (!res?.ok || !d?.lines) { setStart(was); return setErr(d?.error || "Could not open that formula. The amounts below are the earlier ones."); }
    setStartId(v);
    setLines(d.lines.map((l: any) => ({ key: key(), itemId: l.itemId, basis: l.basis, amount: String(l.amount), unit: l.unit ?? "", step: l.step ?? "", stockPct: strengthFor(l.basis) })));
    if (d.mediumRatio != null) set({ ratio: String(d.mediumRatio) });
  }

  const bath = { grams: num(f.grams) ?? LAB_GRAMS, ratio: num(f.ratio) };
  function weigh(l: Line): string {
    const amount = num(l.amount), item = items.find(i => i.id === l.itemId);
    if (!amount || !item || !(bath.grams > 0)) return "";
    if (l.basis === "per_litre" && !bath.ratio) return "needs the liquor ratio";
    const x = labAmount({ itemId: l.itemId, itemName: item.name, uom: item.baseUom, basis: l.basis, amount, unit: l.unit || null, step: null, stockPct: num(l.stockPct) }, bath);
    return x.other ?? [x.grams != null ? `${labFigure(x.grams)} g` : "", x.ml != null ? `${labFigure(x.ml)} ml` : ""].filter(Boolean).join(" = ");
  }

  async function save() {
    const body = { ...f, startId, lines: lines.filter(l => l.itemId || l.amount).map(({ key: _k, ...l }) => l) };
    const read = readDip(body);
    if ("error" in read) return setErr(read.error);
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/customer-stock/samples/${sample.id}/dips`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, email: f.sentDate ? mailTo : null }) });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.id) throw new Error(d?.error || "Could not save the lab dip");
      if (photo) await uploadDipPhoto(d.id, photo).catch(e => tell(`${d.name} was saved, but the photo was not: ${e.message}. Add it from the sample.`));
      onDone(`${d.name} saved.${mailNote(d)}`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  const water = bathMl(bath);
  return (
    <Drawer title={`Lab dip for ${sample.sampleNo}`} size="2xl" onClose={onClose} subtitle="What was dyed on the small piece. These amounts stay with this lab dip for good."
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={opening ? "Opening the formula…" : "Save lab dip"} saveDisabled={opening} err={err} />}>
      <div className="space-y-6">
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <Field label="Start from">
            <SelectField inset value={start} onChange={e => startFrom(e.target.value)}>
              <option value="">Blank</option>
              {memory && !formulas.some(x => x.id === memory.id) && <option value={memory.id}>{memory.name}</option>}
              {dips.length > 0 && <optgroup label="Earlier lab dips">{dips.map(d => <option key={d.id} value={`dip:${d.id}`}>{dipName(d)}</option>)}</optgroup>}
              {formulas.length > 0 && <optgroup label="Approved formulas">{formulas.map(x => <option key={x.id} value={x.id}>{x.code} v{x.version} · {x.name}</option>)}</optgroup>}
            </SelectField>
          </Field>
          <Field label="Piece weight (grams)" required><input inputMode="decimal" className={controlInset} value={f.grams} onChange={e => set({ grams: e.target.value })} /></Field>
          <Field label="Liquor ratio, 1 to" hint={water && water > 0 ? `${labFigure(water)} ml of water` : "For example 20"}><input inputMode="decimal" className={controlInset} value={f.ratio} onChange={e => set({ ratio: e.target.value })} /></Field>
        </div>
        {dips.length > 0 && (
          <label className="flex items-center gap-2 text-[13px] text-stone-300"><input type="checkbox" checked={f.newRound} onChange={e => set({ newRound: e.target.checked })} /> Start a new round. Leave it off to add another option to round {dips[0].round}</label>
        )}

        <Section title="Dyes and chemicals" desc="Weigh is for this piece. The solution strength turns a weight too small for the scale into millilitres."
          right={<Button variant="ghost" size="sm" icon={Plus} onClick={() => setLines(ls => [...ls, blank()])}>Add line</Button>}>
          <div className="rounded-lg border border-stone-800 overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead><tr className="border-b border-stone-800">
                <th className={th}>Item</th><th className={th}>Given as</th><th className={`${th} text-right`}>Amount</th><th className={th}>Unit</th><th className={`${th} text-right`}>Solution %</th><th className={`${th} text-right`}>Weigh</th><th className="w-8" />
              </tr></thead>
              <tbody>
                {lines.map(l => (
                  <tr key={l.key} className="border-b border-stone-800 last:border-0">
                    <td className="px-1.5 py-1.5 min-w-[180px]"><CellSelect aria-label="Item" value={l.itemId} onChange={e => setLine(l.key, { itemId: e.target.value })}><option value="">Choose…</option>{items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</CellSelect></td>
                    <td className="px-1.5 py-1.5 w-40"><CellSelect aria-label="Given as" value={l.basis} onChange={e => setLine(l.key, { basis: e.target.value, stockPct: strengthFor(e.target.value) })}><option value="pct_weight">% of fabric weight</option><option value="per_litre">{BASIS_LABEL.per_litre}</option></CellSelect></td>
                    <td className="px-1.5 py-1.5 w-24"><input inputMode="decimal" aria-label="Amount" className={`${cell} text-right tabular-nums`} value={l.amount} onChange={e => setLine(l.key, { amount: e.target.value })} /></td>
                    <td className="px-1.5 py-1.5 w-16">{l.basis === "per_litre" ? <input aria-label="Unit" className={cell} value={l.unit} onChange={e => setLine(l.key, { unit: e.target.value })} placeholder={items.find(i => i.id === l.itemId)?.baseUom ?? "g"} /> : <span className="px-1 text-stone-400">%</span>}</td>
                    <td className="px-1.5 py-1.5 w-20"><input inputMode="decimal" aria-label="Solution strength" className={`${cell} text-right tabular-nums`} value={l.stockPct} onChange={e => setLine(l.key, { stockPct: e.target.value })} /></td>
                    <td className="px-2 py-1.5 text-right tabular-nums whitespace-nowrap text-stone-100">{weigh(l)}</td>
                    <td className="px-1"><button type="button" aria-label="Remove line" onClick={() => setLines(ls => (ls.length > 1 ? ls.filter(x => x.key !== l.key) : ls))} className="p-1 text-stone-500 hover:text-rose-400"><Trash2 size={13} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className={`${t.secondary} mt-2`}>Lab dyes are not taken out of stock.</p>
        </Section>

        <div className="grid grid-cols-2 gap-3">
          <Field label="Where our half of the lab dip is kept"><input className={controlInset} value={f.swatchPlace} onChange={e => set({ swatchPlace: e.target.value })} /></Field>
          <Field label="Sent to the customer on" hint="Leave it empty if it has not gone yet"><input type="date" max={localToday()} className={controlInset} value={f.sentDate} onChange={e => set({ sentDate: e.target.value })} /></Field>
          <Field label="Note"><input className={controlInset} value={f.note} onChange={e => set({ note: e.target.value })} /></Field>
          <Field label="Photo"><input type="file" accept="image/*,application/pdf" className="text-[12px] text-stone-400" onChange={e => setPhoto(e.target.files?.[0] ?? null)} /></Field>
        </div>
        {f.sentDate && <div className="max-w-md"><TellCustomer partyId={sample.partyId} value={mailTo} onChange={setMailTo} label="Email the customer that the lab dip waits for their approval" /></div>}
      </div>
    </Drawer>
  );
}
