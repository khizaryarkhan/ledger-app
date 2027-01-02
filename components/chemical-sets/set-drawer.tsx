"use client";

/** One standard chemical set: chemicals down the side, total dye across the top. Filled in once; every lab dip then starts from it. */

import { useEffect, useState } from "react";
import { Plus, Trash2, X } from "lucide-react";
import { CREATE_NEW } from "@/components/create-new";
import { CellSelect, Drawer, DrawerFooter, Field, Section, SelectField, cell, controlInset } from "@/components/form-kit";
import { IngredientsDrawer } from "@/components/dyeing-setup/ingredients-drawer";
import { askConfirm } from "@/lib/dialogs";
import { MAX_LIMITS, SET_UNITS, bandLabel, readSet, type ChemicalSet } from "@/lib/dyeing/chemical-sets";
import { dipGroup, rowChoices } from "@/lib/dyeing/lab-dips";
import { PROCESSES } from "@/lib/dyeing/receiving";
import { kindOf } from "@/lib/inventory/item-kinds";

type Item = { id: string; name: string; category: string | null };
type Row = { key: string; itemId: string; unit: string; amounts: string[] };
const newKey = () => Math.random().toString(36).slice(2);
const str = (n: number | null) => (n === null ? "" : String(n));
const box = `${cell} !border-stone-700 !bg-stone-950 text-right tabular-nums`;

export function SetDrawer({ set, process, onClose, onSaved }: { set: ChemicalSet | null; /** The dye method a new one is most likely for. */ process?: string | null; onClose: () => void; onSaved: (saved: ChemicalSet | null, message: string) => void }) {
  const [f, setF] = useState({ name: set?.name ?? process ?? "", process: set?.process ?? process ?? "", ratio: str(set?.ratio ?? null) });
  const [limits, setLimits] = useState<string[]>(set ? set.limits.map(String) : ["1", "3"]);
  const [rows, setRows] = useState<Row[]>(set ? set.lines.map(l => ({ key: newKey(), itemId: l.itemId, unit: l.unit, amounts: l.amounts.map(str) })) : []);
  const [items, setItems] = useState<Item[]>([]);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const row = (itemId = ""): Row => ({ key: newKey(), itemId, unit: "g", amounts: [...limits, ""].map(() => "") });
  const edit = (k: string, p: Partial<Row>) => { setErr(null); setRows(rs => rs.map(r => (r.key === k ? { ...r, ...p } : r))); };

  const loadItems = (first = false) => fetch("/api/inventory/items").then(r => (r.ok ? r.json() : Promise.reject())).then((d: any[]) => {
    const all: Item[] = d.filter(i => kindOf(i.productType).tracked && i.status !== "Inactive").map(i => ({ id: i.id, name: i.name, category: i.category ?? null }));
    setItems(all);
    // A new set starts with the salt and soda already on file, so only the amounts are left to type.
    if (first && !set) setRows(rs => { if (rs.length) return rs; const named = [/salt/i, /soda ash/i].flatMap(re => all.find(i => i.category !== "Dyes" && re.test(i.name)) ?? []); return named.length ? named.map(i => row(i.id)) : [row()]; });
  }).catch(() => setErr("Could not load the chemicals."));
  useEffect(() => { void loadItems(true); }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const choices = items.filter(i => dipGroup(i.category, "per_litre") === "chemical"), nameOf = (id: string) => items.find(i => i.id === id)?.name;
  const shown = limits.map(l => (l.trim() ? l.trim() : "…")) as unknown as number[];
  // A new column takes its amounts from the one it is split off.
  const addBand = () => { setErr(null); const last = Number(limits[limits.length - 1]) || 0; setLimits(l => [...l, last ? String(last + 1) : "1"]); setRows(rs => rs.map(r => ({ ...r, amounts: [...r.amounts, r.amounts[r.amounts.length - 1]] }))); };
  const dropBand = (i: number) => { setErr(null); setLimits(l => l.filter((_, x) => x !== i)); setRows(rs => rs.map(r => ({ ...r, amounts: r.amounts.filter((_, x) => x !== i) }))); };

  async function call(method: string, body?: object) {
    setSaving(true); setErr(null);
    const res = await fetch(`/api/customer-stock/chemical-sets${set ? `/${set.id}` : ""}`, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) }).catch(() => null), d = await res?.json().catch(() => null);
    setSaving(false);
    if (!res?.ok || !d) { setErr(d?.error || "That did not work. Nothing was saved."); return null; }
    return d;
  }
  async function save() {
    const read = readSet({ ...f, limits, lines: rows }, nameOf);
    if ("error" in read) return setErr(read.error);
    const d = await call(set ? "PUT" : "POST", read.set);
    if (d) onSaved(d, `${d.name} saved.`);
  }
  async function remove() {
    if (!await askConfirm(`Delete the set ${set!.name}? Lab dips and formulas made from it keep their amounts.`)) return;
    if (await call("DELETE")) onSaved(null, `${set!.name} deleted.`);
  }

  return (
    <>
      <Drawer title={set ? set.name : "New standard chemical set"} size="2xl" onClose={onClose} subtitle="Type it once. After that the lab types only the dyes, and these fill in."
        footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save set" err={err} extra={set ? <button type="button" disabled={saving} onClick={remove} className="text-[12px] text-stone-400 hover:text-rose-400">Delete</button> : undefined} />}>
        <div className="space-y-7">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="Dye method" hint="A lab dip asking for this method starts with this set">
              <SelectField inset value={f.process} onChange={e => { setErr(null); setF(x => ({ ...x, process: e.target.value, name: !x.name || x.name === x.process ? e.target.value : x.name })); }}>
                <option value="">Not set</option>{PROCESSES.map(p => <option key={p} value={p}>{p}</option>)}
              </SelectField>
            </Field>
            <Field label="Name" required hint="Such as Reactive on cotton"><input className={controlInset} maxLength={60} value={f.name} onChange={e => { setErr(null); setF(x => ({ ...x, name: e.target.value })); }} /></Field>
            <Field label="Water in the lab, 1 to" hint="20 means 200 ml for a 10 g piece"><input inputMode="decimal" className={controlInset} value={f.ratio} onChange={e => { setErr(null); setF(x => ({ ...x, ratio: e.target.value })); }} /></Field>
          </div>

          <Section title="Chemicals, by how much dye" desc="More dye needs more salt and soda. Take the amounts from your dye supplier's data sheet or your dye master."
            right={limits.length < MAX_LIMITS && <button type="button" onClick={addBand} className="inline-flex items-center gap-1 text-[12px] font-medium text-emerald-400 hover:text-emerald-300"><Plus size={13} /> Add a column</button>}>
            <div className="overflow-x-auto rounded-lg border border-stone-800">
              <table className="w-full text-[13px]">
                <thead>
                  <tr className="border-b border-stone-800 text-left text-[12px] text-stone-400">
                    <th className="min-w-[12rem] px-2.5 py-2 font-medium">Chemical</th><th className="min-w-[8rem] px-2.5 py-2 font-medium">Given in</th>
                    {limits.map((l, i) => (
                      <th key={i} className="min-w-[8.5rem] px-2.5 py-2 font-medium">
                        <span className="flex items-center justify-end gap-1 whitespace-nowrap">Up to <input inputMode="decimal" aria-label={`Column ${i + 1}: up to this % of dye`} className={`${box} !w-14`} value={l} onChange={e => { setErr(null); setLimits(x => x.map((v, n) => (n === i ? e.target.value : v))); }} /> %
                          <button type="button" aria-label={`Remove the column up to ${l}%`} onClick={() => dropBand(i)} className="text-stone-500 hover:text-rose-400"><X size={12} /></button></span>
                      </th>
                    ))}
                    <th className="min-w-[6.5rem] px-2.5 py-2 text-right font-medium">{bandLabel(shown, limits.length)}</th><th className="w-8"><span className="sr-only">Remove</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(r => (
                    <tr key={r.key} className="border-b border-stone-800">
                      <td className="px-2.5 py-2">
                        <CellSelect aria-label="Chemical" className="!border-stone-700 !bg-stone-950" value={r.itemId} onChange={e => (e.target.value === CREATE_NEW ? setAdding(true) : edit(r.key, { itemId: e.target.value }))}>
                          <option value="">Choose…</option>{rowChoices(choices, rows, r.itemId).map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                          <option value={CREATE_NEW}>+ Add new chemical…</option>
                        </CellSelect>
                      </td>
                      <td className="px-2.5 py-2"><CellSelect aria-label="Given in" className="!border-stone-700 !bg-stone-950" value={r.unit} onChange={e => edit(r.key, { unit: e.target.value })}>{SET_UNITS.map(u => <option key={u.key} value={u.key}>{u.label}</option>)}</CellSelect></td>
                      {r.amounts.map((a, i) => <td key={i} className="px-2.5 py-2"><input inputMode="decimal" aria-label={`${nameOf(r.itemId) ?? "Amount"}, ${bandLabel(shown, i)}`} className={box} value={a} onChange={e => edit(r.key, { amounts: r.amounts.map((v, n) => (n === i ? e.target.value : v)) })} /></td>)}
                      <td className="text-center"><button type="button" aria-label="Remove this chemical" onClick={() => { setErr(null); setRows(rs => rs.filter(x => x.key !== r.key)); }} className="p-1 text-stone-500 hover:text-rose-400"><Trash2 size={13} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button type="button" onClick={() => setRows(rs => [...rs, row()])} className="flex w-full items-center gap-1.5 px-3 py-2.5 text-[13px] font-medium text-emerald-400 hover:text-emerald-300"><Plus size={13} /> Add a chemical</button>
            </div>
            <p className="text-[12px] text-stone-400">The % at the top is all the dyes of a recipe added together. Leave a box empty when that chemical is not used.</p>
          </Section>
        </div>
      </Drawer>
      {adding && <IngredientsDrawer onClose={() => setAdding(false)} onDone={() => { setAdding(false); void loadItems(); }} />}
    </>
  );
}
