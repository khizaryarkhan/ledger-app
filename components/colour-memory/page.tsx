"use client";

/** Colour memory: look up any colour among those already dyed, by a reading, a number, or its plain colour and depth. */

import { useEffect, useState } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui";
import { Field, SelectField, control } from "@/components/form-kit";
import { ListPage, ListPageHeader } from "@/components/list-view";
import { ShadeDot } from "@/components/shade-name";
import { MemoryMatches } from "@/components/colour-memory/matches";
import { SwatchFile, type SwatchPick } from "@/components/colour-memory/swatch-file";
import { COLOURS, COLOUR_STANDARDS, DEPTHS, isNumbered } from "@/lib/dyeing/shades";

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const chip = (on: boolean) => `inline-flex items-center gap-1.5 h-8 rounded-md px-2.5 text-[12px] font-medium ring-1 ${on ? "ring-stone-500 bg-stone-700 text-stone-100" : "ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100"}`;

export function ColourMemoryPage() {
  const [fabrics, setFabrics] = useState<{ id: string; name: string }[]>([]);
  const [f, setF] = useState({ fabric: "", standard: "pantone", number: "", colour: "", depth: "" });
  const [pick, setPick] = useState<SwatchPick | null>(null);
  const [asked, setAsked] = useState<{ query: string; n: number } | null>(null);
  const [err, setErr] = useState("");
  const set = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }));
  useEffect(() => {
    fetch("/api/inventory/items?customerMaterial=only").then(r => (r.ok ? r.json() : Promise.reject())).then((d: any[]) => setFabrics(d.map(i => ({ id: i.id, name: i.name })).sort((a, b) => a.name.localeCompare(b.name)))).catch(() => setErr("Could not load the fabrics."));
  }, []);

  function look() {
    if (!pick && !f.number.trim() && !(f.colour && f.depth)) return setErr("Give a colour reading, a number, or a colour and its depth.");
    setErr("");
    const lab: Record<string, string> = pick ? { L: String(pick.swatch.lab.L), a: String(pick.swatch.lab.a), b: String(pick.swatch.lab.b), viewing: pick.swatch.viewing ?? "" } : {};
    setAsked(x => ({ query: new URLSearchParams(Object.entries({ ...f, ...lab }).filter(([, v]) => v)).toString(), n: (x?.n ?? 0) + 1 }));
  }
  return (
    <ListPage>
      <ListPageHeader title="Colour memory" subtitle="Every colour you have dyed, its formula, and how it turned out. Start the next one from what worked." />
      <div className="flex-1 overflow-y-auto px-6 py-4">
        <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
          <form className="space-y-4" onSubmit={e => { e.preventDefault(); look(); }}>
            <Field label="Fabric" hint="Only fabrics with the same fibres are offered as a start">
              <SelectField value={f.fabric} onChange={e => set({ fabric: e.target.value })}><option value="">Any fabric</option>{fabrics.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</SelectField>
            </Field>
            <SwatchFile onPick={setPick} hint="The surest way: it finds the nearest colours whatever they were called." />
            <div className="grid grid-cols-2 gap-3">
              <Field label="Matched to"><SelectField value={f.standard} onChange={e => set({ standard: e.target.value })}>{COLOUR_STANDARDS.filter(s => isNumbered(s.value)).map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</SelectField></Field>
              <Field label="Number"><input className={control} value={f.number} onChange={e => set({ number: e.target.value })} placeholder={f.standard === "pantone" ? "19-4024" : ""} /></Field>
            </div>
            <Field label="Basic colour"><div className="flex flex-wrap gap-1.5">{COLOURS.map(c => <button key={c} type="button" aria-pressed={f.colour === c} className={chip(f.colour === c)} onClick={() => set({ colour: f.colour === c ? "" : c })}><ShadeDot colour={c} depth={f.depth || "medium"} size={14} />{title(c)}</button>)}</div></Field>
            <Field label="Depth"><div className="flex gap-1.5">{DEPTHS.map(d => <button key={d} type="button" aria-pressed={f.depth === d} className={chip(f.depth === d)} onClick={() => set({ depth: f.depth === d ? "" : d })}>{title(d)}</button>)}</div></Field>
            <Button type="submit" icon={Search}>Find colours</Button>
            {err && <p role="alert" className="text-[12px] text-rose-400">{err}</p>}
          </form>
          <div aria-live="polite">
            {asked ? <MemoryMatches query={asked.query} stamp={asked.n} />
              : <p className="text-[13px] text-stone-400">Describe the colour on the left. You will see which colours were near it, their formulas, how many lab rounds they took and how the bulk came out.</p>}
          </div>
        </div>
      </div>
    </ListPage>
  );
}
