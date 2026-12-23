"use client";

/**
 * One exporter's shade records: add one, or paste rows from a spreadsheet and preview before saving. Also opened from
 * the receiving form to add a shade without leaving it. No colour list ships with the app: codes come from the user's book.
 */

import { useCallback, useEffect, useState } from "react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { askConfirm } from "@/lib/dialogs";
import { COLOUR_STANDARDS, SUFFIXES, colourRef } from "@/lib/dyeing/shades";

type Party = { id: string; name: string };
type Shade = { id: string; name: string; depth: string; pantoneCode: string | null; pantoneSuffix: string | null; matchAgainst: string | null; colorRef: string | null };
type Preview = { rows: { line: number; name: string; depth: string; pantoneCode: string | null; pantoneSuffix: string | null; status: string; similar: string[] }[]; problems: { line: number; message: string }[] };

const blank = { name: "", depth: "", pantoneCode: "", pantoneSuffix: "", matchAgainst: "", colorRef: "" };
const post = async (url: string, body: unknown) => {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Could not save");
  return data;
};

export function ShadesDrawer({ partyId: given, onClose, onCreated }: { partyId?: string; onClose: () => void; onCreated?: (id: string) => void }) {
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
      .catch(() => setErr("Could not load exporters."));
  }, [given]);

  const load = useCallback(async () => {
    if (!partyId) return setShades([]);
    const res = await fetch(`/api/customer-stock/shades?partyId=${partyId}`);
    const d = await res.json().catch(() => null);
    if (Array.isArray(d)) setShades(d); else setErr(d?.error || "Could not load the shades.");
  }, [partyId]);
  useEffect(() => { load(); }, [load]);

  async function add(confirmSimilar = false): Promise<void> {
    setSaving(true); setErr(null); setDone("");
    try {
      const d = await post("/api/customer-stock/shades", { partyId, ...form, confirmSimilar });
      if (!d.shade) {
        setSaving(false);
        if (await askConfirm(`Did you mean ${d.similar.join(" or ")}?\n\nSave "${form.name}" as a different shade anyway?`)) return add(true);
        return;
      }
      if (onCreated) return onCreated(d.shade.id);
      setForm(blank); setDone(`${d.shade.name} added.`); await load();
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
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
  const set = (patch: Partial<typeof blank>) => setForm(f => ({ ...f, ...patch }));

  return (
    <Drawer title={onCreated ? "New shade" : "Shades"} size="xl" onClose={onClose} subtitle="One record per exporter colour."
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={() => add()} saveLabel="Add shade" saveDisabled={!partyId || !form.name || !form.depth} err={err} />}>
      <div className="space-y-5">
        {!given && (
          <Field label="Exporter" required>
            <SelectField inset value={partyId} onChange={e => { setPartyId(e.target.value); setPreview(null); }}>
              <option value="">Choose…</option>
              {parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </SelectField>
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Colour name" required><input className={controlInset} value={form.name} onChange={e => set({ name: e.target.value })} /></Field>
          <Field label="Depth" required>
            <SelectField inset value={form.depth} onChange={e => set({ depth: e.target.value })}>
              <option value="">Choose…</option><option value="light">Light</option><option value="medium">Medium</option><option value="dark">Dark</option>
            </SelectField>
          </Field>
          <Field label="Pantone code" hint="From your own book, e.g. 19-4024"><input className={controlInset} value={form.pantoneCode} onChange={e => set({ pantoneCode: e.target.value })} /></Field>
          <Field label="Suffix">
            <SelectField inset value={form.pantoneSuffix} onChange={e => set({ pantoneSuffix: e.target.value })}>
              <option value="">—</option>{SUFFIXES.map(s => <option key={s} value={s}>{s}</option>)}
            </SelectField>
          </Field>
          <Field label="Colour standard" hint="What the shade is matched to">
            <SelectField inset value={form.matchAgainst} onChange={e => set({ matchAgainst: e.target.value })}>
              <option value="">—</option>{COLOUR_STANDARDS.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
            </SelectField>
          </Field>
          <Field label="Reference no." hint="The number in that standard, or the swatch or lab dip no."><input className={controlInset} value={form.colorRef} onChange={e => set({ colorRef: e.target.value })} /></Field>
        </div>
        {done && <p className="text-[13px] text-emerald-400">{done}</p>}

        {!onCreated && partyId && (
          <>
            <Field label="Import from Excel" hint="Paste rows: name, depth, Pantone code, suffix, standard, reference. Preview before saving.">
              <textarea className={`${controlInset} h-28 font-mono`} value={paste} onChange={e => { setPaste(e.target.value); setPreview(null); }} />
            </Field>
            <div className="flex gap-3 text-[13px]">
              <button type="button" disabled={!paste.trim() || saving} onClick={() => runImport(false)} className="text-sky-400 hover:underline disabled:opacity-40">Preview</button>
              {preview && <button type="button" disabled={!toAdd || saving} onClick={() => runImport(true)} className="text-emerald-400 hover:underline disabled:opacity-40">Add {toAdd} shade{toAdd === 1 ? "" : "s"}</button>}
            </div>
            {preview && (
              <ul className="text-[12px] space-y-0.5">
                {preview.rows.map(r => (
                  <li key={r.line} className={r.status === "new" ? "text-stone-300" : "text-stone-500"}>
                    {r.name} · {r.depth}{r.pantoneCode ? ` · ${r.pantoneCode} ${r.pantoneSuffix ?? ""}` : ""}
                    {r.status === "exists" ? " · already on file" : ""}
                    {r.similar.length ? <span className="text-amber-400"> · close to {r.similar.join(", ")}</span> : null}
                  </li>
                ))}
                {preview.problems.map(p => <li key={`p${p.line}`} className="text-rose-400">Line {p.line}: {p.message}</li>)}
              </ul>
            )}
            <ul className="divide-y divide-stone-800 text-[13px]">
              {shades.map(s => (
                <li key={s.id} className="flex gap-3 py-1.5 text-stone-300">
                  <span className="flex-1">{s.name}</span><span className="text-stone-500 capitalize">{s.depth}</span>
                  <span className="text-stone-500 w-56 text-right">{colourRef(s) ?? "—"}</span>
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
