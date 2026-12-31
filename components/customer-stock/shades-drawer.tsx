"use client";

/**
 * One exporter's shade records: add one, or paste rows from a spreadsheet and preview before saving. Also opened from
 * the receiving form to add a shade without leaving it. No colour list ships with the app: codes come from the user's book.
 */

import { useCallback, useEffect, useState } from "react";
import { useJob } from "@/components/use-job";
import { CellSelect, Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { askConfirm } from "@/lib/dialogs";
import { ShadeDot } from "@/components/shade-name";
import { COLOURS, COLOUR_STANDARDS, DEPTHS, LIGHT_SOURCES, SUFFIXES, SUFFIX_TEXT, colourRef, isNumbered, shadeFromForm } from "@/lib/dyeing/shades";

type Party = { id: string; name: string };
type Shade = { id: string; name: string; colour: string | null; depth: string; pantoneCode: string | null; pantoneSuffix: string | null; matchAgainst: string | null; colorRef: string | null; lightSource: string | null };
type Preview = { rows: { line: number; name: string; colour: string | null; depth: string; pantoneCode: string | null; pantoneSuffix: string | null; status: string; similar: string[] }[]; problems: { line: number; message: string }[] };

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const blank = { name: "", colour: "", depth: "", standard: "pantone", number: "", suffix: "", lightSource: "" };
const chip = (on: boolean) => `inline-flex items-center gap-1.5 h-8 rounded-md px-2.5 text-[12px] font-medium ring-1 ${on ? "ring-stone-500 bg-stone-700 text-stone-100" : "ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100"}`;
const post = async (url: string, body: unknown, method = "POST") => {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Could not save");
  return data;
};

export function ShadesDrawer({ partyId: given, onClose, onCreated }: { partyId?: string; onClose: () => void; onCreated?: (id: string) => void }) {
  const { may } = useJob();
  const [parties, setParties] = useState<Party[]>([]);
  const [partyId, setPartyId] = useState(given ?? "");
  const [shades, setShades] = useState<Shade[]>([]);
  const [form, setForm] = useState(blank);
  const [paste, setPaste] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState("");

  useEffect(() => {
    if (given) return;
    fetch("/api/customers").then(r => r.json()).then(d => setParties(Array.isArray(d) ? d.map((p: Party) => ({ id: p.id, name: p.name })).sort((a: Party, b: Party) => a.name.localeCompare(b.name)) : []))
      .catch(() => setErr("Could not load customers."));
  }, [given]);

  const load = useCallback(async () => {
    if (!partyId) return setShades([]);
    const res = await fetch(`/api/customer-stock/shades?partyId=${partyId}`);
    const d = await res.json().catch(() => null);
    if (Array.isArray(d)) setShades(d); else setErr(d?.error || "Could not load the shades.");
  }, [partyId]);
  useEffect(() => { load(); }, [load]);

  async function add(confirmSimilar = false): Promise<void> {
    const read = shadeFromForm(form);
    if ("error" in read) return setErr(read.error);
    setSaving(true); setErr(null); setDone("");
    try {
      const d = await post("/api/customer-stock/shades", { partyId, ...read.shade, confirmSimilar });
      if (!d.shade) {
        setSaving(false);
        if (await askConfirm(`Did you mean ${d.similar.join(" or ")}?\n\nSave "${form.name}" as a different shade anyway?`)) return add(true);
        return;
      }
      if (onCreated) return onCreated(d.shade.id);
      setForm(blank); setDone(`${d.shade.name} added.`); await load();
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  async function correct(s: Shade, patch: { colour?: string; depth?: string; lightSource?: string }) {
    setErr(null); setDone("");
    try { await post(`/api/customer-stock/shades/${s.id}`, patch, "PATCH"); setShades(all => all.map(x => (x.id === s.id ? { ...x, ...patch } : x))); }
    catch (e: any) { setErr(e.message); }
  }

  async function runImport(commit: boolean) {
    setSaving(true); setErr(null); setDone("");
    try {
      const d = await post("/api/customer-stock/shades/import", { partyId, text: paste, commit });
      if (commit) { setDone(`${d.added} shade${d.added === 1 ? "" : "s"} added.`); setPaste(""); setPreview(null); await load(); }
      else setPreview(d);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  const toAdd = preview?.rows.filter(r => r.status === "new").length ?? 0;
  const pantone = form.standard === "pantone", numbered = isNumbered(form.standard), standardLabel = COLOUR_STANDARDS.find(m => m.value === form.standard)?.label ?? "";
  const set = (patch: Partial<typeof blank>) => setForm(f => ({ ...f, ...patch }));

  return (
    <Drawer title={onCreated ? "New shade" : "Shades"} size="xl" onClose={onClose} subtitle="The colour a customer wants: what it is matched to, its number and its name."
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={() => add()} saveLabel="Add shade" saveDisabled={!partyId} err={err} />}>
      <div className="space-y-5">
        {!given && (
          <Field label="Customer" required>
            <SelectField inset value={partyId} onChange={e => { setPartyId(e.target.value); setPreview(null); }}>
              <option value="">Choose…</option>
              {parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </SelectField>
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Matched to" required className="col-span-2">
            <div role="group" aria-label="Matched to" className="flex flex-wrap gap-1.5">
              {COLOUR_STANDARDS.map(m => <button key={m.value} type="button" aria-pressed={form.standard === m.value} className={chip(form.standard === m.value)} onClick={() => set({ standard: m.value, number: "" })}>{m.label}</button>)}
            </div>
          </Field>
          <Field label={pantone ? "Pantone number" : numbered ? `${standardLabel} number` : "Number written on it"} required={numbered} hint={pantone ? "From the Pantone card or the customer's order" : numbered ? undefined : "Leave it empty if it has none"}>
            <input className={controlInset} placeholder={pantone ? "19-4024" : ""} value={form.number} onChange={e => set({ number: e.target.value })} />
          </Field>
          {pantone ? (
            <Field label="Pantone card" hint="The letters after the number">
              <SelectField inset value={form.suffix} onChange={e => set({ suffix: e.target.value })}>
                <option value="">No letters given</option>{SUFFIXES.map(s => <option key={s} value={s}>{s} ({SUFFIX_TEXT[s]})</option>)}
              </SelectField>
            </Field>
          ) : <span />}
          <Field label="Shade name" required hint={pantone ? "The name printed on the Pantone card, e.g. Dress Blues" : "The name on the order or swatch, e.g. Midnight Navy"}><input className={controlInset} value={form.name} onChange={e => set({ name: e.target.value })} /></Field>
          <Field label="Judge under" hint="The light the buyer asks for">
            <SelectField inset value={form.lightSource} onChange={e => set({ lightSource: e.target.value })}>
              <option value="">Not stated</option>{LIGHT_SOURCES.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
            </SelectField>
          </Field>
          <Field label="Colour" required className="col-span-2" hint="The nearest plain colour. Prices and reports are grouped by it">
            <div role="group" aria-label="Colour" className="flex flex-wrap gap-1.5">
              {COLOURS.map(c => <button key={c} type="button" aria-pressed={form.colour === c} className={chip(form.colour === c)} onClick={() => set({ colour: c })}><ShadeDot colour={c} depth={form.depth || "medium"} size={14} />{title(c)}</button>)}
            </div>
          </Field>
          <Field label="Depth" required className="col-span-2" hint="How much dye it takes. It decides the order on the machines and the price">
            <div role="group" aria-label="Depth" className="flex gap-1.5">
              {DEPTHS.map(d => <button key={d} type="button" aria-pressed={form.depth === d} className={chip(form.depth === d)} onClick={() => set({ depth: d })}><ShadeDot colour={form.colour || "blue"} depth={d} size={14} />{title(d)}</button>)}
            </div>
          </Field>
        </div>
        {done && <p className="text-[13px] text-emerald-400">{done}</p>}

        {!onCreated && partyId && (
          <>
            {may("shade_edit") && <><Field label="Import from Excel" hint="One row per shade, in this order: shade name, depth, Pantone number, Pantone letters, other standard, its number, colour. Preview before saving.">
              <textarea className={`${controlInset} h-28 font-mono`} value={paste} onChange={e => { setPaste(e.target.value); setPreview(null); }} />
            </Field>
            <div className="flex gap-3 text-[13px]">
              <button type="button" disabled={!paste.trim() || saving} onClick={() => runImport(false)} className="text-sky-400 hover:underline disabled:opacity-40">Preview</button>
              {preview && <button type="button" disabled={!toAdd || saving} onClick={() => runImport(true)} className="text-emerald-400 hover:underline disabled:opacity-40">Add {toAdd} shade{toAdd === 1 ? "" : "s"}</button>}
            </div></>}
            {preview && (
              <ul className="text-[12px] space-y-0.5">
                {preview.rows.map(r => (
                  <li key={r.line} className={r.status === "new" ? "text-stone-300" : "text-stone-500"}>
                    {r.name} · {r.depth}{r.colour ? ` ${r.colour}` : ""}{r.pantoneCode ? ` · ${r.pantoneCode} ${r.pantoneSuffix ?? ""}` : ""}
                    {r.status === "exists" ? " · already on file" : ""}
                    {r.similar.length ? <span className="text-amber-400"> · close to {r.similar.join(", ")}</span> : null}
                  </li>
                ))}
                {preview.problems.map(p => <li key={`p${p.line}`} className="text-rose-400">Line {p.line}: {p.message}</li>)}
              </ul>
            )}
            <ul className="divide-y divide-stone-800 text-[13px]">
              {shades.map(s => (
                <li key={s.id} className="flex flex-wrap items-center gap-3 py-1.5 text-stone-300">
                  <ShadeDot colour={s.colour} depth={s.depth} />
                  <span className="min-w-[9rem] flex-1">{s.name}<span className="block text-[12px] text-stone-500">{colourRef(s) ?? "No number"}</span></span>
                  <span className="w-28"><CellSelect aria-label={`Colour of ${s.name}`} value={s.colour ?? ""} disabled={!may("shade_edit")} onChange={e => correct(s, { colour: e.target.value })}>
                    <option value="">Not set</option>{COLOURS.map(c => <option key={c} value={c}>{title(c)}</option>)}
                  </CellSelect></span>
                  <span className="w-24"><CellSelect aria-label={`Depth of ${s.name}`} value={s.depth} disabled={!may("shade_edit")} onChange={e => correct(s, { depth: e.target.value })}>
                    {DEPTHS.map(d => <option key={d} value={d}>{title(d)}</option>)}
                  </CellSelect></span>
                  <span className="w-36"><CellSelect aria-label={`Light to judge ${s.name} under`} value={s.lightSource ?? ""} disabled={!may("shade_edit")} onChange={e => correct(s, { lightSource: e.target.value })}>
                    <option value="">Light not stated</option>{LIGHT_SOURCES.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
                  </CellSelect></span>
                </li>
              ))}
              {!shades.length && <li className="py-2 text-stone-500">No shades yet.</li>}
            </ul>
          </>
        )}
      </div>
    </Drawer>
  );
}
