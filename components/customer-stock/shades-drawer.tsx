"use client";

/**
 * One exporter's shade records: add one, or paste rows from a spreadsheet and preview before saving. Also opened from
 * the receiving form to add a shade without leaving it. No colour list ships with the app: codes come from the user's book.
 */

import { useCallback, useEffect, useState } from "react";
import { CustomerField, withCustomer } from "@/components/customer-field";
import { useJob } from "@/components/use-job";
import { Drawer, DrawerFooter, Field, controlInset } from "@/components/form-kit";
import { ChangeColour, ColourFields, blankColour, noFile, saveColourPhoto, type ColourRow } from "@/components/customer-stock/colour-card";
import { askConfirm } from "@/lib/dialogs";
import { ShadeDot } from "@/components/shade-name";
import { lightsText } from "@/lib/dyeing/sample-request";
import { colourRef, sameNumber, shadeFromForm } from "@/lib/dyeing/shades";

type Party = { id: string; name: string };
type Preview = { rows: { line: number; name: string; colour: string | null; depth: string; pantoneCode: string | null; pantoneSuffix: string | null; status: string; similar: string[] }[]; problems: { line: number; message: string }[] };

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const link = "text-[12px] text-sky-400 hover:underline";
const post = async (url: string, body: unknown, method = "POST") => {
  const res = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || "Could not save");
  return data;
};

export function ShadesDrawer({ partyId: given, onClose, onCreated }: { partyId?: string; onClose: () => void; onCreated?: (id: string, colour: ColourRow) => void }) {
  const { may } = useJob();
  const [parties, setParties] = useState<Party[]>([]);
  const [partyId, setPartyId] = useState(given ?? "");
  const [shades, setShades] = useState<ColourRow[]>([]);
  const [form, setForm] = useState(blankColour);
  const [file, setFile] = useState(noFile), [round, setRound] = useState(0);
  const [editing, setEditing] = useState<ColourRow | null>(null);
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
    if (Array.isArray(d)) setShades(d); else setErr(d?.error || "Could not load the colours.");
  }, [partyId]);
  useEffect(() => { load(); }, [load]);

  async function add(confirmSimilar = false): Promise<void> {
    const read = shadeFromForm(form);
    if ("error" in read) return setErr(read.error);
    setSaving(true); setErr(null); setDone("");
    try {
      const d = await post("/api/customer-stock/shades", { partyId, ...read.shade, confirmSimilar, ...(file.pick ? { qtx: { text: file.pick.text, reading: file.pick.at, fileName: file.pick.fileName } } : {}) });
      if (!d.shade) {
        setSaving(false);
        const why = d.same?.length ? `This customer already has that number as ${d.same.join(" and ")}.` : `Did you mean ${d.similar.join(" or ")}?`;
        if (await askConfirm(`${why}\n\nSave "${form.name}" as a different colour anyway?`)) return add(true);
        return;
      }
      await saveColourPhoto(d.shade, file.photo);
      if (onCreated) return onCreated(d.shade.id, d.shade);
      setForm(blankColour); setFile(noFile); setRound(n => n + 1); setDone(`${d.shade.name} added.`); await load();
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  async function runImport(commit: boolean) {
    setSaving(true); setErr(null); setDone("");
    try {
      const d = await post("/api/customer-stock/shades/import", { partyId, text: paste, commit });
      if (commit) { setDone(`${d.added} colour${d.added === 1 ? "" : "s"} added.`); setPaste(""); setPreview(null); await load(); }
      else setPreview(d);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  const toAdd = preview?.rows.filter(r => r.status === "new").length ?? 0;
  const read = form.number.trim() ? shadeFromForm({ ...form, name: form.name || "x", colour: form.colour || "navy", depth: form.depth || "dark" }) : null;
  const known = read && "shade" in read ? sameNumber(read.shade, shades)[0] ?? null : null;
  const set = (patch: Partial<typeof blankColour>) => setForm(f => ({ ...f, ...patch }));

  return (
    <Drawer title={onCreated ? "New colour" : "Colours"} size="xl" onClose={onClose} subtitle="The colour a customer wants: what it is matched to, its number and its name."
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={() => add()} saveLabel="Add colour" saveDisabled={!partyId} err={err} />}>
      <div className="space-y-5">
        {!given && (
          <CustomerField required parties={parties} value={partyId} onChange={id => { setPartyId(id); setPreview(null); }} onAdded={p => setParties(ps => withCustomer(ps, p))} />
        )}
        <ColourFields key={round} form={form} set={set} file={file} onFile={setFile} known={known} onUse={onCreated && (() => onCreated(known!.id, known!))} />
        {done && <p className="text-[13px] text-emerald-400">{done}</p>}

        {!onCreated && partyId && (
          <>
            {may("shade_edit") && <><Field label="Import from Excel" hint="One row per colour, in this order: colour name, depth, Pantone number, Pantone letters, other standard, its number, basic colour. Preview before saving.">
              <textarea className={`${controlInset} h-28 font-mono`} value={paste} onChange={e => { setPaste(e.target.value); setPreview(null); }} />
            </Field>
            <div className="flex gap-3 text-[13px]">
              <button type="button" disabled={!paste.trim() || saving} onClick={() => runImport(false)} className="text-sky-400 hover:underline disabled:opacity-40">Preview</button>
              {preview && <button type="button" disabled={!toAdd || saving} onClick={() => runImport(true)} className="text-emerald-400 hover:underline disabled:opacity-40">Add {toAdd} colour{toAdd === 1 ? "" : "s"}</button>}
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
                <li key={s.id} className="flex items-center gap-3 py-1.5 text-stone-300">
                  <ShadeDot colour={s.colour} depth={s.depth} size={16} />
                  <span className="min-w-0 flex-1">{s.name}<span className="block text-[12px] text-stone-500">{[colourRef(s) ?? "No number", title([s.depth, s.colour ?? "basic colour not set"].join(" ")), lightsText(s.lightSource, s.lightSource2)].filter(Boolean).join(" · ")}</span></span>
                  {s.photoName && <a href={`/api/customer-stock/shades/${s.id}/photo`} target="_blank" rel="noopener noreferrer" className={link}>Photo</a>}
                  {may("shade_edit") && <button type="button" className={link} aria-label={`Change ${s.name}`} onClick={() => setEditing(s)}>Change</button>}
                </li>
              ))}
              {!shades.length && <li className="py-2 text-stone-500">No colours yet.</li>}
            </ul>
          </>
        )}
        {editing && <ChangeColour row={editing} onClose={() => setEditing(null)} onSaved={() => { setDone(`${editing.name} saved.`); setEditing(null); void load(); }} />}
      </div>
    </Drawer>
  );
}
