"use client";

/** What goes into the small piece. What to measure is worked out while it is typed, and the recipe is kept for good: an approved one becomes the bulk formula. */

import { useEffect, useRef, useState } from "react";
import { Drawer, DrawerFooter, Field, Section, SelectField, controlInset } from "@/components/form-kit";
import { DipLines, blankLine, lineOf, num, strengthFor, type Item, type Line } from "@/components/samples/dip-lines";
import { DipGoal } from "@/components/samples/dip-goal";
import { kindOf } from "@/lib/inventory/item-kinds";
import { LAB_GRAMS, USUAL_DYE_PCT, USUAL_PIECE_G, bathMl, dipGroup, dipName, dipProblem, dyeTotal, labFigure, nextPlace, readDip, type DipGroup } from "@/lib/dyeing/lab-dips";
import type { DipRow } from "@/lib/dyeing/lab-dips-server";
import type { SampleRow } from "@/lib/dyeing/samples-server";

type Formula = { id: string; code: string; version: number; name: string; status: string; partyId: string | null };

export function DipDrawer({ sample, dips, from: memory, onClose, onDone }: { sample: SampleRow; dips: DipRow[]; /** A formula chosen from the colour memory to start from. */ from?: { id: string; name: string } | null; onClose: () => void; onDone: (message: string) => void }) {
  // Continue from what the customer wanted adjusted, else from the last one dyed.
  const from = dips.find(d => d.decision === "Adjust") ?? dips[0], waiting = dips.some(d => d.decision === "Pending");
  const fromDip = (d: DipRow): Line[] => d.recipe.lines.map(l => lineOf(l, l.stockPct == null ? "" : String(l.stockPct)));
  const [start, setStart] = useState(from ? `dip:${from.id}` : "");
  const [startId, setStartId] = useState<string | null>(from?.recipe.startId ?? null);
  const [lines, setLines] = useState<Line[]>(from ? fromDip(from) : [blankLine("dye")]);
  const [f, setF] = useState({ grams: String(from?.recipe.grams ?? LAB_GRAMS), ratio: from?.recipe.ratio == null ? "" : String(from.recipe.ratio), swatchPlace: from?.swatchPlace ?? "", note: "", newRound: dips.length > 0 && !waiting });
  const [items, setItems] = useState<Item[]>([]);
  const [formulas, setFormulas] = useState<Formula[]>([]);
  const [more, setMore] = useState(false);
  const [opening, setOpening] = useState(false);
  const asked = useRef(0);   // only the last thing chosen may fill the lines
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => { setErr(null); setF(x => ({ ...x, ...p })); };
  const setLine = (k: string, p: Partial<Line>) => { setErr(null); setLines(ls => ls.map(l => (l.key === k ? { ...l, ...p } : l))); };

  useEffect(() => {
    fetch("/api/inventory/items").then(r => (r.ok ? r.json() : Promise.reject())).then((d: any[]) => setItems(d.filter(i => kindOf(i.productType).tracked).map(i => ({ id: i.id, name: i.name, baseUom: i.baseUom ?? null, category: i.category ?? null })))).catch(() => setErr("Could not load the dyes and chemicals."));
    fetch("/api/production/formulas?status=Approved").then(r => (r.ok ? r.json() : Promise.reject())).then((d: Formula[]) => setFormulas(d.filter(x => !x.partyId || x.partyId === sample.partyId))).catch(() => {});   // starting from blank still works
  }, [sample.partyId]);
  // The colour chosen in the memory opens with its own amounts, not with those of the last dip.
  useEffect(() => { if (memory) void startFrom(memory.id); }, [memory?.id]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function startFrom(v: string) {
    const mine = ++asked.current, was = start;
    setErr(null); setStart(v); setOpening(false);
    const dip = dips.find(d => `dip:${d.id}` === v);
    if (dip) { setStartId(dip.recipe.startId); setLines(fromDip(dip)); set({ grams: String(dip.recipe.grams), ratio: dip.recipe.ratio == null ? "" : String(dip.recipe.ratio) }); return; }
    if (!v) { setStartId(null); setLines([blankLine("dye")]); return; }
    setOpening(true);
    const res = await fetch(`/api/production/formulas/${v}`).catch(() => null), d = await res?.json().catch(() => null);
    if (mine !== asked.current) return;
    setOpening(false);
    // The lines still belong to what was chosen before, so that is what the form says again.
    if (!res?.ok || !d?.lines) { setStart(was); return setErr(d?.error || "Could not open that formula. The amounts below are the earlier ones."); }
    setStartId(v);
    setLines(d.lines.map((l: any) => lineOf(l, strengthFor(l.basis))));
    if (d.mediumRatio != null) set({ ratio: String(d.mediumRatio) });
  }

  const bath = { grams: num(f.grams) ?? LAB_GRAMS, ratio: num(f.ratio) };
  const groupOf = (l: Line): DipGroup => l.group ?? dipGroup(items.find(i => i.id === l.itemId)?.category, l.basis);
  const list = (group: DipGroup) => lines.filter(l => groupOf(l) === group);
  const rows = (group: DipGroup) => (
    <DipLines group={group} lines={list(group)} items={items} bath={bath} onChange={setLine} onAdd={() => setLines(ls => [...ls, blankLine(group)])} onRemove={k => { setErr(null); setLines(ls => ls.filter(x => x.key !== k)); }} />
  );

  async function save() {
    const problem = dipProblem(lines, f.ratio, id => items.find(i => i.id === id)?.name);
    if (problem) return setErr(problem);
    // Dyes first, as shown; a recipe written in steps keeps the order its steps are done in.
    const ordered = lines.some(l => l.step) ? lines : [...list("dye"), ...list("chemical")];
    const body = { ...f, startId, lines: ordered.filter(l => l.itemId).map(({ key: _k, group: _g, ...l }) => l) };
    const read = readDip(body);
    if ("error" in read) return setErr(read.error);
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/customer-stock/samples/${sample.id}/dips`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.id) throw new Error(d?.error || "Could not save the lab dip");
      onDone(`${d.name} saved. Print its weighing sheet from the sample.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  const water = bathMl(bath), total = dyeTotal(list("dye")), places = dips.length ? [false, true].map(n => ({ newRound: n, place: nextPlace(dips, n) })) : [];
  const canCopy = dips.length > 0 || formulas.length > 0 || !!memory;
  return (
    <Drawer title={`Lab dip for ${sample.sampleNo}`} size="2xl" onClose={onClose} subtitle="What goes into the small piece. When the customer approves it, this becomes the bulk formula."
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={opening ? "Opening the formula…" : "Save lab dip"} saveDisabled={opening} err={err} />}>
      <div className="space-y-7">
        <DipGoal s={sample} dips={dips} />
        {(canCopy || places.length > 0) && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {canCopy && <Field label="Copy from">
              <SelectField inset value={start} onChange={e => startFrom(e.target.value)}>
                <option value="">Nothing, start empty</option>
                {memory && !formulas.some(x => x.id === memory.id) && <option value={memory.id}>{memory.name}</option>}
                {dips.length > 0 && <optgroup label="Earlier lab dips">{dips.map(d => <option key={d.id} value={`dip:${d.id}`}>{dipName(d)}</option>)}</optgroup>}
                {formulas.length > 0 && <optgroup label="Approved formulas">{formulas.map(x => <option key={x.id} value={x.id}>{x.code} v{x.version} · {x.name}</option>)}</optgroup>}
              </SelectField>
            </Field>}
            {places.length > 0 && <Field label="Save it as" hint="A new round is for after the customer has answered">
              <SelectField inset value={f.newRound ? "new" : "option"} onChange={e => set({ newRound: e.target.value === "new" })}>
                {places.filter(p => p.place).map(p => <option key={String(p.newRound)} value={p.newRound ? "new" : "option"}>{dipName(p.place!)}{p.newRound ? " (new round)" : " (another choice)"}</option>)}
              </SelectField>
            </Field>}
          </div>
        )}

        <Section title="1. Dyes" desc="2% means 2 g of dye for every 100 g of fabric."
          right={<label className="flex items-center gap-2 text-[13px] text-stone-300">Piece of fabric <input inputMode="decimal" aria-label="Piece weight in grams" className={`${controlInset} !w-20 text-right`} value={f.grams} onChange={e => set({ grams: e.target.value })} /> g</label>}>
          {bath.grams > USUAL_PIECE_G && <p className="text-[12px] text-amber-400">{labFigure(bath.grams)} g is large for a lab piece. Most are 5 to 20 g.</p>}
          {rows("dye")}
          {total > 0 && <p className="text-[12px] text-stone-400">Total dye {labFigure(total)}%{total > USUAL_DYE_PCT && <span className="text-amber-400"> · That is very heavy. Check the figures.</span>}</p>}
        </Section>

        <Section title="2. Salt, soda and other chemicals" desc="What goes into the water. The bulk formula copies it."
          right={<label className="flex items-center gap-2 text-[13px] text-stone-300">Water, 1 to <input inputMode="decimal" aria-label="Liquor ratio, 1 to" placeholder="20" className={`${controlInset} !w-20 text-right`} value={f.ratio} onChange={e => set({ ratio: e.target.value })} />{water && water > 0 ? <span className="tabular-nums">= {labFigure(water)} ml</span> : null}</label>}>
          {rows("chemical")}
        </Section>

        {more || f.note ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Note"><input className={controlInset} value={f.note} onChange={e => set({ note: e.target.value })} /></Field>
            <Field label="Where you keep your half"><input className={controlInset} value={f.swatchPlace} onChange={e => set({ swatchPlace: e.target.value })} /></Field>
          </div>
        ) : <button type="button" className="text-[12px] text-sky-400 hover:underline" onClick={() => setMore(true)}>Add a note{f.swatchPlace ? `. Your half is kept in ${f.swatchPlace}` : ", or where you keep your half"} (optional)</button>}
      </div>
    </Drawer>
  );
}
