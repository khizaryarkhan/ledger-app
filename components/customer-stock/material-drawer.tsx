"use client";

/**
 * New or existing customer material, described by picks (lib/dyeing/material-spec.ts). The name is built, never typed.
 */

import { useEffect, useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { Drawer, DrawerFooter, Field, Section, SelectField, controlInset } from "@/components/form-kit";
import { askConfirm, tell } from "@/lib/dialogs";
import {
  BUILT_IN, COUNT_LIST, COUNT_SYSTEMS, FIBRE_ALIASES, POSITIONS, QUICK_BLENDS, SPINNING, STYLES,
  hasPositions, hasSize, isRib, parseSpec, specName, usesPly, cleanText,
  type CountSystem, type ListKey, type Lists, type MaterialSpec, type MaterialType,
} from "@/lib/dyeing/material-spec";

type FibreRow = { fibre: string; pct: string };
type YarnRow = { count: string; system: string; ply: string; position: string; spinning: string; style: string };
const blankYarn = (): YarnRow => ({ count: "", system: "ne", ply: "1", position: "", spinning: "", style: "" });
const ADD = "__add__";

export type MaterialRow = { id: string; name: string; code?: string | null; status?: string; materialSpec?: MaterialSpec | null; aliases?: string[] };

export function MaterialDrawer({ item, others = [], onClose, onSaved }: {
  item?: MaterialRow; others?: MaterialRow[]; onClose: () => void; onSaved: (id?: string) => void;
}) {
  const was = item?.materialSpec ?? null;
  const [lists, setLists] = useState<Lists>(BUILT_IN);
  const [type, setType] = useState<MaterialType>(was?.type ?? "fabric");
  const [structure, setStructure] = useState(was?.structure ?? "");
  const [ribRatio, setRibRatio] = useState(was?.ribRatio ?? "");
  const [lycra, setLycra] = useState<boolean | null>(was?.lycra ?? null);
  const [sizeMm, setSizeMm] = useState(was?.sizeMm != null ? String(was.sizeMm) : "");
  const [fibres, setFibres] = useState<FibreRow[]>(was?.fibres.map(f => ({ fibre: f.fibre, pct: f.pct != null ? String(f.pct) : "" })) ?? []);
  const [yarns, setYarns] = useState<YarnRow[]>(was?.yarns.map(y => ({
    count: String(y.count), system: y.system, ply: String(y.ply ?? 1), position: y.position ?? "", spinning: y.spinning ?? "", style: y.style ?? "",
  })) ?? []);
  const [lycraDenier, setLycraDenier] = useState(was?.lycraDenier != null ? String(was.lycraDenier) : "");
  const [aliases, setAliases] = useState<string[]>(item?.aliases ?? []);
  const [alias, setAlias] = useState("");
  const [status, setStatus] = useState(item?.status ?? "Active");
  const [mergeInto, setMergeInto] = useState("");
  const [adding, setAdding] = useState<{ list: ListKey; value: string; row?: number } | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    let live = true;
    fetch("/api/inventory/materials").then(r => r.json()).then(d => { if (live && d?.lists) setLists(d.lists); }).catch(() => {});
    return () => { live = false; };
  }, []);

  const body = { type, structure, ribRatio, lycra, sizeMm, fibres, yarns: yarns.filter(y => y.count !== ""), lycraDenier };
  const parsed = useMemo(() => parseSpec(body, lists), [lists, type, structure, ribRatio, lycra, sizeMm, fibres, yarns, lycraDenier]); // eslint-disable-line react-hooks/exhaustive-deps
  const shape = { type, structure };
  // A material typed before picks existed can be saved without picks, to change only its status or other names.
  const untouched = !!item && !was && !structure;
  const mergeChoices = others.filter(o => o.id !== item?.id && o.materialSpec && o.status !== "Inactive");

  function pickOr(list: ListKey, value: string, set: (v: string) => void) {
    if (value === ADD) setAdding({ list, value: "" });
    else set(value);
  }

  async function addValue() {
    if (!adding) return;
    const res = await fetch("/api/inventory/materials/lists", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(adding) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(d?.error || "Could not add it."); return; }
    setLists(l => l[adding.list].includes(d.value) ? l : { ...l, [adding.list]: [...l[adding.list], d.value] });
    if (adding.list === "structure" || adding.list === "trim") setStructure(d.value);
    if (adding.list === "ribRatio") setRibRatio(d.value);
    if (adding.list === "lycraDenier") setLycraDenier(d.value);
    if (adding.list === "fibre") setFibres(f => [...f, { fibre: d.value, pct: "" }]);
    if (adding.row !== undefined) setYarn(adding.row, { count: d.value });
    setAdding(null); setErr("");
  }

  function addAlias() {
    const t = cleanText(alias);
    if (t && !aliases.some(a => a.toLowerCase() === t.toLowerCase())) setAliases([...aliases, t]);
    setAlias("");
  }

  async function send(confirmSimilar: boolean): Promise<void> {
    const pending = cleanText(alias);
    const names = pending && !aliases.some(a => a.toLowerCase() === pending.toLowerCase()) ? [...aliases, pending] : aliases;
    const payload = mergeInto ? { mergeInto }
      : { ...(untouched ? {} : { spec: body }), aliases: names, ...(item ? { status } : {}), confirmSimilar };
    const res = await fetch(item ? `/api/inventory/materials/${item.id}` : "/api/inventory/materials", {
      method: item ? "PATCH" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (d?.similar?.length) {
        const list = d.similar.map((s: { code?: string; name: string }) => `${s.code ? `${s.code} ` : ""}${s.name}`).join("\n");
        if (await askConfirm(`Similar material already on file:\n${list}\n\nSave this as a different material anyway?`)) return send(true);
        return;
      }
      setErr(d?.error || "Could not save.");
      return;
    }
    if (d.notices?.length) tell(d.notices.join("\n"));
    onSaved(d.id);
  }

  async function save() {
    if (!mergeInto && !untouched && "error" in parsed) { setErr(parsed.error); return; }
    setSaving(true); setErr("");
    try { await send(false); }
    catch { setErr("Could not save. Check your connection and try again."); }
    finally { setSaving(false); }
  }

  const setFibre = (i: number, patch: Partial<FibreRow>) => setFibres(f => f.map((r, x) => x === i ? { ...r, ...patch } : r));
  const setYarn = (i: number, patch: Partial<YarnRow>) => setYarns(y => y.map((r, x) => x === i ? { ...r, ...patch } : r));
  const chip = (on: boolean) => `h-8 rounded-md px-4 text-[12px] font-medium ring-1 ${on ? "ring-stone-600 bg-stone-700 text-stone-100" : "ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200"}`;
  const textBtn = "inline-flex items-center gap-1 text-[12px] font-medium text-emerald-400 hover:text-emerald-300";
  const remove = (label: string, onClick: () => void) => (
    <button type="button" aria-label={label} onClick={onClick} className="h-9 w-8 flex items-center justify-center text-stone-500 hover:text-rose-400"><X size={13} /></button>
  );

  return (
    <Drawer title={item ? `Edit ${item.code || item.name}` : "New customer material"} size="2xl" onClose={onClose}
      subtitle={item && !was ? `Typed as "${item.name}". Details missing.` : "A kind of goods your customers send you. The name is built from what you pick."}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={mergeInto ? "Merge" : item ? "Save changes" : "Create material"} err={err} />}>
      <div className="space-y-6">
        <div className="rounded-lg border border-stone-700 px-3 py-2.5">
          <div className="text-[11px] text-stone-500">Name</div>
          {"spec" in parsed
            ? <div className="text-[15px] font-semibold text-stone-100">{specName(parsed.spec)}</div>
            : <div className="text-[13px] text-stone-500">{parsed.error}</div>}
        </div>

        {adding && (
          <div className="flex items-end gap-2 rounded-lg border border-emerald-700 px-3 py-2.5">
            <Field label="New value for the list (admins)" className="flex-1">
              <input autoFocus className={controlInset} value={adding.value} onChange={e => setAdding({ ...adding, value: e.target.value })}
                onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addValue(); } }} />
            </Field>
            <button type="button" className={chip(true)} onClick={addValue}>Add</button>
            <button type="button" className={chip(false)} onClick={() => setAdding(null)}>Cancel</button>
          </div>
        )}

        <Section title="Identity">
          <div className="grid grid-cols-[auto_minmax(0,2fr)_minmax(0,1fr)_auto] items-start gap-x-4">
            <Field label="Type" required>
              <div className="flex gap-2">
                {(["fabric", "trim"] as const).map(t => (
                  <button key={t} type="button" className={chip(type === t)} onClick={() => { if (t !== type) { setType(t); setStructure(""); } }}>{t === "fabric" ? "Fabric" : "Trim"}</button>
                ))}
              </div>
            </Field>
            <Field label={type === "fabric" ? "Structure" : "Kind of trim"} required>
              <SelectField inset value={structure} onChange={e => pickOr(type === "fabric" ? "structure" : "trim", e.target.value, setStructure)}>
                <option value="">Select…</option>
                {lists[type === "fabric" ? "structure" : "trim"].map(v => <option key={v} value={v}>{v}</option>)}
                <option value={ADD}>+ Add to the list…</option>
              </SelectField>
            </Field>
            <div>
            {isRib(shape) && (
              <Field label="Rib ratio" required>
                <SelectField inset value={ribRatio} onChange={e => pickOr("ribRatio", e.target.value, setRibRatio)}>
                  <option value="">Select…</option>
                  {lists.ribRatio.map(v => <option key={v} value={v}>{v}</option>)}
                  <option value={ADD}>+ Add to the list…</option>
                </SelectField>
              </Field>
            )}
            {hasSize(shape) && (
              <Field label="Size (mm)" hint="Tape width or cord thickness, if known.">
                <input type="number" className={controlInset} value={sizeMm} onChange={e => setSizeMm(e.target.value)} />
              </Field>
            )}
            </div>
            {type === "fabric" && (
              <Field label="Lycra" required>
                <div className="flex gap-2">
                  <button type="button" className={chip(lycra === true)} onClick={() => setLycra(true)}>Yes</button>
                  <button type="button" className={chip(lycra === false)} onClick={() => setLycra(false)}>No</button>
                </div>
              </Field>
            )}
          </div>
        </Section>

        <Section title="Fibre" desc="Optional. Give percentages for every fibre or for none.">
          <div className="space-y-2">
            {fibres.map((r, i) => (
              <div key={i} className="flex items-center gap-2">
                <div className="flex-1">
                  <SelectField inset aria-label="Fibre" value={r.fibre} onChange={e => setFibre(i, { fibre: e.target.value })}>
                    <option value="">Select…</option>
                    {lists.fibre.map(v => <option key={v} value={v}>{v}{FIBRE_ALIASES[v] ? ` (${FIBRE_ALIASES[v].join(", ")})` : ""}</option>)}
                  </SelectField>
                </div>
                <input type="number" step="0.1" aria-label="Percent" placeholder="%" className={`${controlInset} !w-24`} value={r.pct} onChange={e => setFibre(i, { pct: e.target.value })} />
                {remove("Remove fibre", () => setFibres(f => f.filter((_, x) => x !== i)))}
              </div>
            ))}
            <div className="flex items-center gap-4">
              <button type="button" className={textBtn} onClick={() => setFibres(f => [...f, { fibre: "", pct: "" }])}><Plus size={13} /> Add fibre</button>
              {QUICK_BLENDS.map(b => (
                <button key={b.label} type="button" className={textBtn} onClick={() => setFibres(b.fibres.map(f => ({ fibre: f.fibre, pct: String(f.pct) })))}>{b.label}</button>
              ))}
              <button type="button" className={textBtn} onClick={() => setAdding({ list: "fibre", value: "" })}>New fibre…</button>
            </div>
          </div>
        </Section>

        <Section title="Yarn count" desc="Optional. One line per yarn.">
          <div className="space-y-2">
            {!!yarns.length && (
              <div className="grid grid-cols-[repeat(6,minmax(0,1fr))_2rem] items-center gap-2 text-[11px] text-stone-500">
                <span>Count</span><span>System</span><span>Ply</span><span>{hasPositions(shape) ? "Position" : ""}</span><span>Spinning</span><span>Style</span>
              </div>
            )}
            {yarns.map((y, i) => {
              const countList = COUNT_LIST[y.system as CountSystem];
              return (
                <div key={i} className="grid grid-cols-[repeat(6,minmax(0,1fr))_2rem] items-center gap-2">
                  <SelectField inset aria-label="Count" value={y.count} onChange={e => { if (e.target.value === ADD) setAdding({ list: countList, value: "", row: i }); else setYarn(i, { count: e.target.value }); }}>
                    <option value="">Select…</option>
                    {[...lists[countList]].sort((a, b) => Number(a) - Number(b)).map(v => <option key={v} value={v}>{v}</option>)}
                    <option value={ADD}>+ Add to the list…</option>
                  </SelectField>
                  {/* Each system has its own counts, so changing it clears a count the new list does not have. */}
                  <SelectField inset aria-label="System" value={y.system} onChange={e => setYarn(i, { system: e.target.value, count: lists[COUNT_LIST[e.target.value as CountSystem]].includes(y.count) ? y.count : "" })}>{COUNT_SYSTEMS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</SelectField>
                  {usesPly(y.system as CountSystem) ? <SelectField inset aria-label="Ply" value={y.ply} onChange={e => setYarn(i, { ply: e.target.value })}>{[1, 2, 3].map(p => <option key={p} value={p}>{p} ply</option>)}</SelectField> : <span />}
                  {hasPositions(shape) ? <SelectField inset aria-label="Where it sits" value={y.position} onChange={e => setYarn(i, { position: e.target.value })}><option value="">—</option>{POSITIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</SelectField> : <span />}
                  <SelectField inset aria-label="Spinning" value={y.spinning} onChange={e => setYarn(i, { spinning: e.target.value })}><option value="">—</option>{SPINNING.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</SelectField>
                  <SelectField inset aria-label="Style" value={y.style} onChange={e => setYarn(i, { style: e.target.value })}><option value="">—</option>{STYLES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</SelectField>
                  {remove("Remove yarn", () => setYarns(r => r.filter((_, x) => x !== i)))}
                </div>
              );
            })}
            <button type="button" className={textBtn} onClick={() => setYarns(y => [...y, blankYarn()])}><Plus size={13} /> Add yarn</button>
            {lycra === true && (
              <Field label="Lycra yarn" className="max-w-[12rem]">
                <SelectField inset value={lycraDenier} onChange={e => pickOr("lycraDenier", e.target.value, setLycraDenier)}>
                  <option value="">Not known</option>
                  {lists.lycraDenier.map(v => <option key={v} value={v}>{v}D</option>)}
                  <option value={ADD}>+ Add to the list…</option>
                </SelectField>
              </Field>
            )}
          </div>
        </Section>

        <Section title="Also known as" desc="Names the mill or a customer uses. For search only.">
          <div className="flex gap-2">
            <input className={controlInset} aria-label="Also known as" value={alias} onChange={e => setAlias(e.target.value)}
              onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); addAlias(); } }} />
            <button type="button" className={chip(false)} onClick={addAlias}>Add</button>
          </div>
          {!!aliases.length && (
            <div className="flex flex-wrap gap-2 mt-2">
              {aliases.map(a => (
                <span key={a} className="inline-flex items-center gap-1.5 rounded-md bg-stone-800 px-2 py-1 text-[12px] text-stone-200">
                  {a}<button type="button" aria-label={`Remove ${a}`} onClick={() => setAliases(x => x.filter(v => v !== a))} className="text-stone-500 hover:text-rose-400"><X size={12} /></button>
                </span>
              ))}
            </div>
          )}
        </Section>

        {item && (
          <Section title="Status" className="pt-2 border-t border-stone-800" desc="Once a material is in use, filled details cannot change. Blank ones can be filled once.">
            <div className="grid grid-cols-2 gap-x-4 gap-y-4">
              <Field label="Status"><SelectField inset value={status} onChange={e => setStatus(e.target.value)}><option>Active</option><option>Inactive</option></SelectField></Field>
              {!was && !!mergeChoices.length && (
                <Field label="Same cloth as another record?" hint="Makes this one Inactive and adds its name to the other. Stock stays where it is.">
                  <SelectField inset value={mergeInto} onChange={e => setMergeInto(e.target.value)}>
                    <option value="">No</option>
                    {mergeChoices.map(o => <option key={o.id} value={o.id}>{o.code} {o.name}</option>)}
                  </SelectField>
                </Field>
              )}
            </div>
          </Section>
        )}
      </div>
    </Drawer>
  );
}
