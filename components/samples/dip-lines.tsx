"use client";

/** One list of a lab dip: its dyes, or what goes into the water. The dose is typed; what to measure for this piece is worked out. */

import { Plus, Trash2 } from "lucide-react";
import { CellSelect, cell } from "@/components/form-kit";
import { DYE_OWN, LAB_STRENGTHS, labAmount, labFigure, rowChoices, type DipGroup } from "@/lib/dyeing/lab-dips";

export type Item = { id: string; name: string; baseUom: string | null; category: string | null; labStrength?: number | null };
export type Line = { key: string; group: DipGroup | null; itemId: string; basis: string; amount: string; unit: string; step: string; stockPct: string };
const newKey = () => Math.random().toString(36).slice(2);
/** Dyes are pipetted from a weak solution, each from its own bottle; salt and soda, given per litre, are weighed. */
export const strengthFor = (basis: string) => (basis === "pct_weight" ? DYE_OWN : "");
export const blankLine = (group: DipGroup): Line => ({ key: newKey(), group, itemId: "", basis: group === "dye" ? "pct_weight" : "per_litre", amount: "", unit: group === "dye" ? "" : "g", step: "", stockPct: group === "dye" ? DYE_OWN : "" });
export const lineOf = (l: { itemId: string; basis: string; amount: number; unit?: string | null; step?: string | null }, stockPct: string): Line => ({ key: newKey(), group: null, itemId: l.itemId, basis: l.basis, amount: String(l.amount), unit: l.unit ?? "", step: l.step ?? "", stockPct });
export const num = (v: string) => (v.trim() === "" ? null : Number(v));

const box = `${cell} !border-stone-700 !bg-stone-950`;

export function DipLines({ group, lines, items, bath, steps, pickStrength, onChange, onAdd, onRemove }: {
  group: DipGroup; lines: Line[]; items: Item[]; /** null = a recipe, with no piece to measure for. */ bath: { grams: number; ratio: number | null } | null; /** Each line says at which step it goes in, so one item may come twice. */ steps?: boolean; /** Lets this lab dip use another solution than the dye's usual one. */ pickStrength?: boolean; onChange: (key: string, p: Partial<Line>) => void; onAdd: () => void; onRemove: (key: string) => void;
}) {
  const dye = group === "dye", noun = dye ? "dye" : "chemical";
  // The other list's items are left out, unless nobody has said what they are.
  const choices = items.filter(i => i.category !== (dye ? "Chemicals" : "Dyes"));
  const choicesFor = (id: string) => rowChoices(id && !choices.some(i => i.id === id) ? [...items.filter(i => i.id === id), ...choices] : choices, steps ? [] : lines, id);
  // A row that could choose nothing is not offered.
  const allUsed = choices.length > 0 && choicesFor("").length === 0;

  function measure(l: Line) {
    if (!bath) return null;
    const amount = num(l.amount), item = items.find(i => i.id === l.itemId);
    if (!amount || !(amount > 0) || !item || !(bath.grams > 0)) return null;
    if (l.basis === "per_litre" && !bath.ratio) return "Type the water first";
    const x = labAmount({ itemId: l.itemId, itemName: item.name, uom: item.baseUom, basis: l.basis, amount, unit: l.unit || null, step: null, stockPct: num(l.stockPct) }, bath);
    return x.other ?? ([x.ml != null ? `${labFigure(x.ml)} ml` : "", x.grams != null ? `${labFigure(x.grams)} g` : ""].filter(Boolean)[0] ?? null);
  }
  const dry = (l: Line) => { const a = num(l.amount); return a && a > 0 && bath && bath.grams > 0 ? `${labFigure((a / 100) * bath.grams)} g of dye` : null; };

  // One row on a computer; on a phone the name takes its own line.
  const row = `grid grid-cols-[minmax(0,1fr)_2rem] gap-x-3 gap-y-1 px-2.5 py-2 ${!bath ? (dye ? "sm:grid-cols-[minmax(0,1fr)_7rem_2rem]" : "sm:grid-cols-[minmax(0,1fr)_13rem_2rem]") : dye ? "sm:grid-cols-[minmax(0,1fr)_7rem_15rem_2rem]" : "sm:grid-cols-[minmax(0,1fr)_13rem_9rem_2rem]"}`;
  return (
    <div className="rounded-lg border border-stone-800 text-[13px]">
      {lines.length > 0 && (
        <div className={`${row} hidden sm:grid border-b border-stone-800 text-[12px] font-medium text-stone-400`}>
          <span>{dye ? "Dye" : "Chemical"}</span><span>{dye ? "% of fabric" : "How much"}</span>{bath && <span>Measure for this piece</span>}
        </div>
      )}
      <ul>
        {lines.map(l => {
          const out = measure(l), share = l.basis === "pct_weight", solution = share && (dye || l.stockPct !== "");
          return (
            <li key={l.key} className={`${row} items-start border-b border-stone-800`}>
              <div className="min-w-0 space-y-1.5"><CellSelect aria-label={dye ? "Dye" : "Chemical"} className="!border-stone-700 !bg-stone-950" value={l.itemId} onChange={e => onChange(l.key, { itemId: e.target.value })}><option value="">Choose…</option>{choicesFor(l.itemId).map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</CellSelect>
                {steps && <input aria-label="Step" placeholder="Step, such as Bleach" className={box} value={l.step} onChange={e => onChange(l.key, { step: e.target.value })} />}</div>
              <div className="flex items-center gap-1.5 max-sm:row-start-2 max-sm:col-span-2">
                <input inputMode="decimal" aria-label={dye ? "% of fabric" : "How much"} className={`${box} !w-[4.5rem] shrink-0 text-right tabular-nums`} value={l.amount} onChange={e => onChange(l.key, { amount: e.target.value })} />
                {dye && share ? <span className="text-stone-400">% <span className="sm:hidden">of fabric</span></span> : <div className="min-w-0 flex-1 max-sm:max-w-[9rem]"><GivenAs line={l} uom={items.find(i => i.id === l.itemId)?.baseUom ?? null} onChange={p => onChange(l.key, p)} /></div>}
              </div>
              {bath && <div className="max-sm:row-start-3 max-sm:col-span-2">
                <div className="flex min-h-8 items-center gap-1 tabular-nums">
                  <span className="whitespace-nowrap font-semibold text-stone-100">{out ?? "—"}</span>
                  {solution && out && !pickStrength && <span className="whitespace-nowrap text-stone-300">{l.stockPct ? `of ${l.stockPct}% solution` : "weighed dry"}</span>}
                  {solution && out && pickStrength && <div className="w-40"><CellSelect aria-label="Solution" value={l.stockPct} onChange={e => onChange(l.key, { stockPct: e.target.value })}>
                    {[...new Set([...LAB_STRENGTHS, ...(l.stockPct ? [l.stockPct] : [])])].map(s => <option key={s} value={s}>of {s}% solution</option>)}
                    <option value="">weighed dry</option>
                  </CellSelect></div>}
                </div>
                {solution && l.stockPct !== "" && dry(l) && <p className="text-[12px] text-stone-400">holds {dry(l)}</p>}
              </div>}
              <button type="button" aria-label={`Remove this ${noun}`} onClick={() => onRemove(l.key)} className="flex h-8 items-center justify-center text-stone-500 hover:text-rose-400 max-sm:row-start-1 max-sm:col-start-2"><Trash2 size={13} /></button>
            </li>
          );
        })}
      </ul>
      {allUsed ? <p className="px-3 py-2.5 text-stone-400">Every {noun} you have set up is on the list.</p> : <button type="button" onClick={onAdd} className="flex w-full items-center gap-1.5 px-3 py-2.5 font-medium text-emerald-400 hover:text-emerald-300"><Plus size={13} /> Add a {noun}</button>}
    </div>
  );
}

/** What the figure of a chemical means. A unit already on a copied recipe stays on the list, so copying never changes it. */
function GivenAs({ line, uom, onChange }: { line: Line; uom: string | null; onChange: (p: Partial<Line>) => void }) {
  const value = line.basis === "pct_weight" ? "%" : line.unit;
  return (
    <CellSelect aria-label="Given in" value={value} onChange={e => onChange(e.target.value === "%" ? { basis: "pct_weight", unit: "", stockPct: "" } : { basis: "per_litre", unit: e.target.value, stockPct: "" })}>
      <option value="g">g per litre</option><option value="ml">ml per litre</option><option value="%">% of fabric</option>
      {!["g", "ml", "%"].includes(value) && <option value={value}>{value || uom || "g"} per litre</option>}
    </CellSelect>
  );
}
