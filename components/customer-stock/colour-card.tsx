"use client";

/**
 * The colour card: what a customer's colour is matched to, its number and name, the lights it is judged under, and the swatch itself as a
 * file or a photo. The same fields add a colour and change one; a colour's number and name are its identity and never change.
 */

import { useMemo, useState } from "react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";
import { ShadeDot, ShadeName } from "@/components/shade-name";
import { Tick } from "@/components/samples/sample-fields";
import { uploadColourPhoto } from "@/components/customer-stock/gate-pass-photo";
import type { SwatchPick } from "@/components/colour-memory/swatch-file";
import { tell } from "@/lib/dialogs";
import { textOf } from "@/lib/dyeing/qtx-file";
import { FileDetails } from "@/components/colour-memory/file-details";
import { QTX_MAX, likelySwatch, readQtx, suggestFrom, swatchOf } from "@/lib/dyeing/colour-reading";
import { COLOURS, COLOUR_STANDARDS, DEPTHS, LIGHT_SOURCES, SUFFIXES, SUFFIX_TEXT, colourRef, isNumbered, pantoneTyped, type Shade } from "@/lib/dyeing/shades";

export type ColourRow = Shade & { id: string; photoName?: string | null; readingName?: string | null; /** Name of the QTX file kept with it. */ colourFile?: string | null };
export const blankColour = { name: "", colour: "", depth: "", standard: "pantone", number: "", suffix: "", lightSource: "", lightSource2: "", fluorescent: false };
export type ColourForm = typeof blankColour;
export type ColourFile = { pick: SwatchPick | null; photo: File | null };
export const noFile: ColourFile = { pick: null, photo: null };

const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const chip = (on: boolean) => `inline-flex items-center gap-1.5 h-8 rounded-md px-2.5 text-[12px] font-medium ring-1 ${on ? "ring-2 ring-emerald-500 bg-stone-800 text-stone-100" : "ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100"}`;

/** The colour is saved already, so a photo that fails is said, never a reason to enter it again. */
export const saveColourPhoto = async (s: { id: string; name: string }, photo: File | null) => {
  if (photo) await uploadColourPhoto(s.id, photo).catch(e => tell(`${s.name} was saved, but the photo was not: ${e.message} Add it under Colours, Change.`));
};

/** One box for both: a reading from the instrument (QTX) and a photo of the swatch. */
function SwatchBox({ file, onFile, has, kept }: { file: ColourFile; onFile: (f: ColourFile) => void; has?: string | null; kept?: { href: string; name: string } }) {
  const [text, setText] = useState(""), [at, setAt] = useState(-1), [err, setErr] = useState("");
  const readings = useMemo(() => readQtx(text).readings, [text]);
  const pickAt = (all: string, i: number, fileName: string): SwatchPick | null => { const swatch = swatchOf(readQtx(all).readings, i); return swatch ? { text: all, at: i, swatch, fileName } : null; };
  async function open(list: FileList | null) {
    setErr(""); setText(""); setAt(-1);
    const got: ColourFile = { pick: null, photo: null };
    for (const f of [...(list ?? [])]) {
      if (/^image\/|pdf$/.test(f.type)) { got.photo = f; continue; }
      if (f.size > QTX_MAX) { setErr("This file is too big. Export only the reading you need."); continue; }
      const all = textOf(await f.arrayBuffer()), found = readQtx(all).readings;
      if (!found.length) { setErr(`There is no colour reading in ${f.name}. Choose a QTX file or a photo.`); continue; }
      const i = likelySwatch(found);
      setText(all); setAt(i); got.pick = pickAt(all, i, f.name);
    }
    onFile(got);
  }
  return (
    <div className="col-span-2 rounded-lg border border-stone-700 bg-stone-950/40 p-3 space-y-3">
      <Field label="Swatch file or photo" hint={has || "Optional. A QTX file from the spectrophotometer fills in the basic colour and depth"} error={err || undefined}>
        <input type="file" multiple accept=".qtx,.txt,text/plain,image/*,application/pdf" className="text-[12px] text-stone-400" onChange={e => void open(e.target.files)} />
      </Field>
      {readings.length > 1 && (
        <Field label="Which reading is this colour?" required>
          <SelectField inset value={String(at)} onChange={e => { const i = Number(e.target.value); setAt(i); onFile({ ...file, pick: pickAt(text, i, file.pick?.fileName ?? "") }); }}>{readings.map((r, i) => <option key={i} value={i}>{r.name}{r.kind === "standard" ? " (standard)" : ""}</option>)}</SelectField>
        </Field>
      )}
      {(file.pick || kept) && <FileDetails key={file.pick?.fileName ?? "kept"} text={file.pick?.text} kept={file.pick ? undefined : kept} />}
    </div>
  );
}

export function ColourFields({ form, set, file, onFile, known, onUse, saved }: {
  form: ColourForm; set: (p: Partial<ColourForm>) => void; file: ColourFile; onFile: (f: ColourFile) => void;
  /** A colour of this customer that already has the number typed, and what to do to use that one. */
  known?: ColourRow | null; onUse?: () => void;
  /** Changing one that is on file. */
  saved?: ColourRow;
}) {
  const [from, setFrom] = useState("");
  const pantone = form.standard === "pantone", numbered = isNumbered(form.standard), standard = COLOUR_STANDARDS.find(m => m.value === form.standard)?.label ?? "";
  const letters = pantone ? pantoneTyped(form.number).letters ?? form.suffix : "";
  function take(got: ColourFile) {
    onFile(got);
    if (!got.pick) return setFrom("");
    const s = suggestFrom(got.pick.swatch);
    // What a person chose stays: a file only fills in what is still open.
    set({ colour: form.colour || s.colour, depth: form.depth || s.depth, fluorescent: form.fluorescent || s.fluorescent });
    setFrom(`The file reads as ${s.fluorescent ? "fluorescent " : ""}${s.depth} ${s.colour}. Change it if the swatch says otherwise.`);
  }
  return (
    <div className="grid grid-cols-2 gap-x-3 gap-y-4">
      {saved ? <p className="col-span-2 flex flex-wrap items-center gap-x-2 text-[13px] text-stone-200"><ShadeName name={saved.name} colour={form.colour} depth={form.depth} size={16} /> <span className="text-stone-400">{colourRef({ ...saved, pantoneSuffix: form.suffix, fluorescent: false }) ?? "No number"}</span></p> : (
        <Field label="Matched to" required className="col-span-2">
          <div role="group" aria-label="Matched to" className="flex flex-wrap gap-1.5">
            {COLOUR_STANDARDS.map(m => <button key={m.value} type="button" aria-pressed={form.standard === m.value} className={chip(form.standard === m.value)} onClick={() => set({ standard: m.value, number: "" })}>{m.label}</button>)}
          </div>
        </Field>
      )}
      {!saved && (
        <Field label={pantone ? "Pantone number" : numbered ? `${standard} number` : "Number written on it"} required={numbered} hint={pantone ? "From the Pantone card or the customer's order" : numbered ? undefined : "Leave it empty if it has none"}>
          <input className={controlInset} placeholder={pantone ? "19-4024" : ""} value={form.number} onChange={e => set({ number: e.target.value })} />
        </Field>
      )}
      {pantone ? (
        <Field label="Pantone card" hint={letters || !form.number ? "The letters after the number" : <span className="text-amber-400">Ask the buyer which card. TCX is the cotton one, and paper can look different.</span>}>
          <SelectField inset value={letters} onChange={e => set({ suffix: e.target.value, number: pantoneTyped(form.number).code })}>
            <option value="">No letters given</option>{SUFFIXES.map(s => <option key={s} value={s}>{s} ({SUFFIX_TEXT[s]})</option>)}
          </SelectField>
        </Field>
      ) : !saved && <span />}
      {known && (
        <p role="status" className="col-span-2 flex flex-wrap items-center gap-x-2 rounded-md border border-amber-500/40 px-3 py-2 text-[13px] text-stone-200">
          Already on this customer's list: <ShadeName name={known.name} colour={known.colour} depth={known.depth} /> ({colourRef(known)}).
          {onUse && <button type="button" className="text-sky-400 hover:underline" onClick={onUse}>Use this one</button>}
        </p>
      )}
      {!saved && <Field label="Colour name" required className="col-span-2" hint={pantone ? "The name printed on the Pantone card, e.g. Dress Blues" : "The name on the order or swatch, e.g. Midnight Navy"}><input className={controlInset} value={form.name} onChange={e => set({ name: e.target.value })} /></Field>}
      <SwatchBox file={file} onFile={take} kept={saved?.colourFile ? { href: `/api/customer-stock/colour-files?shade=${saved.id}`, name: saved.colourFile } : undefined} has={saved && [saved.readingName && `Reading on file: ${saved.readingName}`, saved.photoName && "a photo is on file"].filter(Boolean).join(", ")} />
      <Field label="Judge under" hint="The main light the buyer checks it in">
        <SelectField inset value={form.lightSource} onChange={e => set({ lightSource: e.target.value, ...(e.target.value && e.target.value !== form.lightSource2 ? {} : { lightSource2: "" }) })}>
          <option value="">Not stated</option>{LIGHT_SOURCES.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
        </SelectField>
      </Field>
      <Field label="Then under" hint="A match can hold in one light and fail in another">
        <SelectField inset value={form.lightSource2} disabled={!form.lightSource} onChange={e => set({ lightSource2: e.target.value })}>
          <option value="">No second light</option>{LIGHT_SOURCES.filter(l => l.value !== form.lightSource).map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
        </SelectField>
      </Field>
      <Field label="Basic colour" required className="col-span-2" hint={from || "The nearest one. Prices and reports are grouped by it"}>
        <div role="group" aria-label="Basic colour" className="flex flex-wrap gap-1.5">
          {COLOURS.map(c => <button key={c} type="button" aria-pressed={form.colour === c} className={chip(form.colour === c)} onClick={() => set({ colour: c, ...(c === "white" && !form.depth ? { depth: "light" } : {}) })}><ShadeDot colour={c} depth="medium" size={14} />{title(c)}</button>)}
        </div>
      </Field>
      <Field label="Depth" required className="col-span-2" hint="How much dye it takes. It decides the order on the machines and the price. Extra dark is for blacks and the deepest navies">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div role="group" aria-label="Depth" className="flex flex-wrap gap-1.5">
            {DEPTHS.map(d => <button key={d} type="button" aria-pressed={form.depth === d} className={chip(form.depth === d)} onClick={() => set({ depth: d })}><ShadeDot colour={form.colour || "blue"} depth={d} size={14} />{title(d)}</button>)}
          </div>
          <Tick checked={form.fluorescent} onChange={fluorescent => set({ fluorescent })}>Fluorescent</Tick>
        </div>
      </Field>
    </div>
  );
}

export function ChangeColour({ row, onClose, onSaved }: { row: ColourRow; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<ColourForm>({ ...blankColour, name: row.name, colour: row.colour ?? "", depth: row.depth, standard: row.pantoneCode ? "pantone" : row.matchAgainst ?? "other", number: row.pantoneCode ?? "", suffix: row.pantoneSuffix ?? "", lightSource: row.lightSource ?? "", lightSource2: row.lightSource2 ?? "", fluorescent: row.fluorescent });
  const [file, setFile] = useState(noFile), [saving, setSaving] = useState(false), [err, setErr] = useState<string | null>(null);
  async function save() {
    setSaving(true); setErr(null);
    const { colour, depth, lightSource, lightSource2, fluorescent, suffix } = form;
    const res = await fetch(`/api/customer-stock/shades/${row.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ colour, depth, lightSource, lightSource2, fluorescent, ...(row.pantoneCode ? { pantoneSuffix: suffix } : {}), ...(file.pick ? { qtx: { text: file.pick.text, reading: file.pick.at, fileName: file.pick.fileName } } : {}) }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    if (!res?.ok) { setSaving(false); return setErr(d?.error || "Could not save"); }
    await saveColourPhoto(row, file.photo);
    setSaving(false); onSaved();
  }
  return (
    <Drawer title={`Change ${row.name}`} size="xl" elevated onClose={onClose} subtitle="Its name and number stay. Invoices already made keep what they charged."
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save changes" err={err} />}>
      <ColourFields saved={row} form={form} set={p => setForm(f => ({ ...f, ...p }))} file={file} onFile={setFile} />
    </Drawer>
  );
}
