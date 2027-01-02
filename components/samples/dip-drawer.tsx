"use client";

/** What goes into the small piece. What to measure is worked out while it is typed, and the recipe is kept for good: an approved one becomes the bulk formula. */

import { useEffect, useRef, useState } from "react";
import { Drawer, DrawerFooter, Field, Section, SelectField, controlInset } from "@/components/form-kit";
import { DipLines, blankLine, lineOf, num, strengthFor, type Item, type Line } from "@/components/samples/dip-lines";
import { StrengthsDrawer } from "@/components/chemical-sets/strengths-drawer";
import { SetDrawer } from "@/components/chemical-sets/set-drawer";
import { CREATE_NEW } from "@/components/create-new";
import { DipGoal } from "@/components/samples/dip-goal";
import { bandLabel, bandOf, linesFor, setFor, type ChemicalSet } from "@/lib/dyeing/chemical-sets";
import { kindOf } from "@/lib/inventory/item-kinds";
import { DYE_OWN, LAB_GRAMS, USUAL_DYE_PCT, USUAL_PIECE_G, bathMl, dipGroup, dipName, dipProblem, dyeTotal, labFigure, nextPlace, readDip, strengthOf, type DipGroup } from "@/lib/dyeing/lab-dips";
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
  // The standard set the chemicals come from. null = typed by hand or copied; changing one figure makes them the lab's own.
  const [sets, setSets] = useState<ChemicalSet[] | null>(null);
  const [setId, setSetId] = useState<string | null>(null);
  const [pickStrength, setPickStrength] = useState(false);
  const [strengths, setStrengths] = useState(false);
  const [editing, setEditing] = useState<"new" | "edit" | null>(null);
  const [formulas, setFormulas] = useState<Formula[]>([]);
  const [more, setMore] = useState(false);
  const [opening, setOpening] = useState(false);
  const asked = useRef(0);   // only the last thing chosen may fill the lines
  const typed = useRef(false);   // chemicals typed before the sets arrived are kept
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => { setErr(null); setF(x => ({ ...x, ...p })); };

  const loadItems = () => fetch("/api/inventory/items").then(r => (r.ok ? r.json() : Promise.reject())).then((d: any[]) => setItems(d.filter(i => kindOf(i.productType).tracked).map(i => ({ id: i.id, name: i.name, baseUom: i.baseUom ?? null, category: i.category ?? null, labStrength: i.labStrength ?? null })))).catch(() => setErr("Could not load the dyes and chemicals."));
  useEffect(() => {
    void loadItems();
    // An empty lab dip starts from the one set for its dye method. A copied recipe keeps what it had.
    fetch("/api/customer-stock/chemical-sets").then(r => (r.ok ? r.json() : Promise.reject())).then((d: ChemicalSet[]) => { setSets(d); if (!from && !memory && !asked.current && !typed.current) use(setFor(d, sample.processes)); }).catch(() => {});   // typing them still works
    fetch("/api/production/formulas?status=Approved").then(r => (r.ok ? r.json() : Promise.reject())).then((d: Formula[]) => setFormulas(d.filter(x => !x.partyId || x.partyId === sample.partyId))).catch(() => {});   // starting from blank still works
  }, [sample.partyId]);
  // The colour chosen in the memory opens with its own amounts, not with those of the last dip.
  useEffect(() => { if (memory) void startFrom(memory.id); }, [memory?.id]);   // eslint-disable-line react-hooks/exhaustive-deps

  /** Takes the chemicals from a set, and its water where none was typed or the lab chose the set itself. */
  function use(s: ChemicalSet | null, chosen = false) {
    setErr(null); setSetId(s?.id ?? null);
    if (s) setLines(ls => ls.filter(l => groupOf(l) !== "chemical"));
    if (s?.ratio != null) setF(x => (chosen || !x.ratio.trim() ? { ...x, ratio: String(s.ratio) } : x));
  }

  async function startFrom(v: string) {
    const mine = ++asked.current, was = start;
    setErr(null); setStart(v); setOpening(false);
    const dip = dips.find(d => `dip:${d.id}` === v);
    if (dip) { setSetId(null); setStartId(dip.recipe.startId); setLines(fromDip(dip)); set({ grams: String(dip.recipe.grams), ratio: dip.recipe.ratio == null ? "" : String(dip.recipe.ratio) }); return; }
    if (!v) { setStartId(null); setLines([blankLine("dye")]); use(setFor(sets ?? [], sample.processes)); return; }
    setOpening(true);
    const res = await fetch(`/api/production/formulas/${v}`).catch(() => null), d = await res?.json().catch(() => null);
    if (mine !== asked.current) return;
    setOpening(false);
    // The lines still belong to what was chosen before, so that is what the form says again.
    if (!res?.ok || !d?.lines) { setStart(was); return setErr(d?.error || "Could not open that formula. The amounts below are the earlier ones."); }
    setSetId(null); setStartId(v);
    setLines(d.lines.map((l: any) => lineOf(l, strengthFor(l.basis))));
    if (d.mediumRatio != null) set({ ratio: String(d.mediumRatio) });
  }

  const bath = { grams: num(f.grams) ?? LAB_GRAMS, ratio: num(f.ratio) };
  const groupOf = (l: Line): DipGroup => l.group ?? dipGroup(items.find(i => i.id === l.itemId)?.category, l.basis);
  const own = (group: DipGroup) => lines.filter(l => groupOf(l) === group), total = dyeTotal(own("dye")), std = sets?.find(s => s.id === setId) ?? null;
  const filled: Line[] = std ? linesFor(std, total).map(l => ({ ...lineOf(l, ""), key: `set:${l.itemId}`, group: "chemical" })) : [];
  const list = (group: DipGroup) => (std && group === "chemical" ? filled : own(group)).map(l => (l.stockPct === DYE_OWN ? { ...l, stockPct: strengthOf(items.find(i => i.id === l.itemId)) } : l)), shown = [...list("dye"), ...list("chemical")];
  /** A change to a chemical that came from a set: from now on they are this lab dip's own. */
  const change = (group: DipGroup, to: (rows: Line[]) => Line[]) => { setErr(null); if (group === "chemical") typed.current = true; if (std && group === "chemical") { setLines([...own("dye"), ...to(filled)]); setSetId(null); } else setLines(to); };
  const rows = (group: DipGroup) => (
    <DipLines group={group} lines={list(group)} items={items} bath={bath} pickStrength={pickStrength} onChange={(k, p) => change(group, ls => ls.map(l => (l.key === k ? { ...l, ...p } : l)))} onAdd={() => change(group, ls => [...ls, blankLine(group)])} onRemove={k => change(group, ls => ls.filter(x => x.key !== k))} />
  );

  async function save() {
    const problem = dipProblem(shown, f.ratio, id => items.find(i => i.id === id)?.name);
    if (problem) return setErr(problem);
    // Dyes first, as shown; a recipe written in steps keeps the order its steps are done in.
    const ordered = !std && lines.some(l => l.step) ? lines.map(l => shown.find(x => x.key === l.key) ?? l) : shown;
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

  const water = bathMl(bath), places = dips.length ? [false, true].map(n => ({ newRound: n, place: nextPlace(dips, n) })) : [];
  const canCopy = dips.length > 0 || formulas.length > 0 || !!memory;
  return (
    <>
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
          {total > 0 && <p className="flex flex-wrap gap-x-4 gap-y-1 text-[12px]">
            <button type="button" className="text-sky-400 hover:underline" onClick={() => setPickStrength(x => !x)}>{pickStrength ? "Done with the solutions" : "Use another solution this time"}</button>
            <button type="button" className="text-sky-400 hover:underline" onClick={() => setStrengths(true)}>Set each dye's usual solution</button></p>}
        </Section>

        <Section title="2. Salt, soda and other chemicals" desc="What goes into the water. The bulk formula copies it."
          right={<label className="flex items-center gap-2 text-[13px] text-stone-300">Water, 1 to <input inputMode="decimal" aria-label="Liquor ratio, 1 to" placeholder="20" className={`${controlInset} !w-20 text-right`} value={f.ratio} onChange={e => set({ ratio: e.target.value })} />{water && water > 0 ? <span className="tabular-nums">= {labFigure(water)} ml</span> : null}</label>}>
          {sets && !sets.length && <p className="text-[13px] text-stone-300">These are nearly the same every time. <button type="button" className="text-sky-400 hover:underline" onClick={() => setEditing("new")}>Set them up once</button> and they fill in by themselves.</p>}
          {!!sets?.length && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13px]">
              <div className="w-full sm:w-72"><SelectField inset aria-label="Take these from" value={setId ?? ""} onChange={e => (e.target.value === CREATE_NEW ? setEditing("new") : e.target.value ? use(sets.find(s => s.id === e.target.value)!, true) : change("chemical", ls => ls))}>
                <option value="">Typed for this lab dip</option>{sets.map(s => <option key={s.id} value={s.id}>Standard: {s.name}</option>)}<option value={CREATE_NEW}>+ Add new standard set…</option>
              </SelectField></div>
              {std && <p className="text-stone-400">{total > 0 ? <>For <b className="font-semibold text-stone-100">{labFigure(total)}%</b> dye in total ({bandLabel(std.limits, bandOf(std.limits, total)).toLowerCase()}).</> : "Fills in when you type the dyes."} <button type="button" className="text-sky-400 hover:underline" onClick={() => setEditing("edit")}>Change the set</button></p>}
            </div>
          )}
          {(!std || total > 0) && rows("chemical")}
        </Section>

        {more || f.note ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Field label="Note"><input className={controlInset} value={f.note} onChange={e => set({ note: e.target.value })} /></Field>
            <Field label="Where you keep your half"><input className={controlInset} value={f.swatchPlace} onChange={e => set({ swatchPlace: e.target.value })} /></Field>
          </div>
        ) : <button type="button" className="text-[12px] text-sky-400 hover:underline" onClick={() => setMore(true)}>Add a note{f.swatchPlace ? `. Your half is kept in ${f.swatchPlace}` : ", or where you keep your half"} (optional)</button>}
      </div>
    </Drawer>
    {strengths && <StrengthsDrawer onClose={() => setStrengths(false)} onSaved={(id, pct) => setItems(x => x.map(i => (i.id === id ? { ...i, labStrength: pct } : i)))} />}
    {editing && <SetDrawer set={editing === "edit" ? std : null} process={sample.processes?.length === 1 ? sample.processes[0] : null} onClose={() => setEditing(null)}
      onSaved={s => { setSets(x => [...(x ?? []).filter(y => y.id !== (s?.id ?? std?.id)), ...(s ? [s] : [])].sort((a, b) => a.name.localeCompare(b.name))); setEditing(null); use(s, true); void loadItems(); }} />}
    </>
  );
}
