"use client";

/**
 * New or existing fabric or trim, described by taps (lib/dyeing/material-spec.ts). The name is built, never typed; whether it has elastane is
 * read from its fibres; GSM, width and shrinkage are not asked, because they belong to the goods that came, not to the fabric.
 */

import { useEffect, useMemo, useState } from "react";
import { Plus, X } from "lucide-react";
import { Drawer, DrawerFooter, Field, Section, SelectField, controlInset } from "@/components/form-kit";
import { FibreRows, type FibreRow } from "@/components/customer-stock/fibre-rows";
import { useIsAdmin } from "@/components/use-is-admin";
import { askConfirm, tell } from "@/lib/dialogs";
import {
  BUILT_IN, COUNT_LIST, COUNT_SYSTEMS, POSITIONS, QUICK_BLENDS, QUICK_STRUCTURES, SPINNING, STRUCTURE_ALIASES, STYLES,
  blendKey, blendLabel, compareSpecs, fibresUnknown, hasPositions, hasSize, isRib, mostUsed, parseSpec, specName, usesPly, usualProcesses, cleanText,
  type CountSystem, type ListKey, type Lists, type MaterialSpec, type MaterialType,
} from "@/lib/dyeing/material-spec";

type Known = { id: string; name: string; code: string | null; spec: MaterialSpec; uses: number };
type YarnRow = { count: string; system: string; ply: string; position: string; spinning: string; style: string };
const blankYarn = (): YarnRow => ({ count: "", system: "ne", ply: "1", position: "", spinning: "", style: "" });
const ADD = "__add__";

export type MaterialRow = { id: string; name: string; code?: string | null; status?: string; materialSpec?: MaterialSpec | null; aliases?: string[] };

export function MaterialDrawer({ item, others = [], tested = [], picking, onClose, onSaved }: {
  /** Opened from a form to choose a fabric: one that is already on file can then be used instead. */
  picking?: boolean;
  /** Fibres the lab found: a new material starts with them. */
  item?: MaterialRow; others?: MaterialRow[]; tested?: FibreRow[]; onClose: () => void; onSaved: (id?: string) => void;
}) {
  const was = item?.materialSpec ?? null;
  const [lists, setLists] = useState<Lists>(BUILT_IN);
  const [type, setType] = useState<MaterialType>(was?.type ?? "fabric");
  const [structure, setStructure] = useState(was?.structure ?? "");
  const [ribRatio, setRibRatio] = useState(was?.ribRatio ?? "");
  // Records from before the fibres answered it may say yes or no on their own. That stays until somebody names the fibres.
  const [onFile, setOnFile] = useState<boolean | null>(was && !was.fibres.some(f => f.fibre === "Elastane") && (was.lycra === true || !was.fibres.length) ? was.lycra ?? null : null);
  const [unknown, setUnknown] = useState(fibresUnknown(was));
  const [known, setKnown] = useState<Known[]>([]);
  const [otherKind, setOtherKind] = useState(false), [showNames, setShowNames] = useState(!!item?.aliases?.length);
  const admin = useIsAdmin();
  const [sizeMm, setSizeMm] = useState(was?.sizeMm != null ? String(was.sizeMm) : "");
  const [fibres, setFibres] = useState<FibreRow[]>(was?.fibres.map(f => ({ fibre: f.fibre, pct: f.pct != null ? String(f.pct) : "" })) ?? tested);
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
    fetch("/api/inventory/materials").then(r => r.json()).then(d => { if (!live) return; if (d?.lists) setLists(d.lists); if (Array.isArray(d?.known)) setKnown(d.known); }).catch(() => {});
    return () => { live = false; };
  }, []);

  const named = fibres.filter(f => f.fibre), fabric = type === "fabric";
  const lycra = named.some(f => f.fibre === "Elastane") || onFile === true ? true : named.length ? null : onFile;
  const body = { type, structure, ribRatio, lycra, fibresUnknown: fabric && unknown && !named.length, sizeMm, fibres, yarns: yarns.filter(y => y.count !== ""), lycraDenier };
  const parsed = useMemo(() => parseSpec(body, lists), [lists, type, structure, ribRatio, lycra, unknown, sizeMm, fibres, yarns, lycraDenier]); // eslint-disable-line react-hooks/exhaustive-deps
  const shape = { type, structure }, spec = "spec" in parsed ? parsed.spec : null;
  // Said while tapping, not after Save.
  const close = spec ? known.filter(k => k.id !== item?.id).map(k => ({ k, how: compareSpecs(spec, k.spec) })).filter(x => x.how !== "differs") : [];
  const repeat = close.find(x => x.how === "same")?.k, alike = repeat ? [repeat] : close.slice(0, 3).map(x => x.k);
  const count = (key: (m: MaterialSpec) => string | null) => { const n = new Map<string, number>(); for (const k of known) { const at = key(k.spec); if (at) n.set(at, (n.get(at) ?? 0) + k.uses); } return n; };
  const kindList = lists[fabric ? "structure" : "trim"], kinds = mostUsed(fabric ? QUICK_STRUCTURES : lists.trim, count(m => (m.type === type ? m.structure : null)));
  const blendOf = new Map([...QUICK_BLENDS.map(b => b.fibres), ...known.map(k => k.spec.fibres).filter(f => f.length && f.every(x => x.pct != null))].map(f => [blendKey(f), f]));
  const blends = mostUsed(QUICK_BLENDS.map(b => blendKey(b.fibres)), count(m => (blendOf.has(blendKey(m.fibres)) ? blendKey(m.fibres) : null)), 7);
  const chosenBlend = blendKey(named.map(f => ({ fibre: f.fibre, pct: f.pct === "" ? null : Number(f.pct) })));
  const usual = usualProcesses(named.map(f => ({ fibre: f.fibre })));
  const takeFibres = (rows: FibreRow[]) => { setFibres(rows); if (rows.length) setUnknown(false); };
  const notSure = () => { setUnknown(u => !u); setFibres([]); setLycraDenier(""); };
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
    if (adding.list === "fibre") takeFibres([...fibres, { fibre: d.value, pct: "" }]);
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

  const setYarn = (i: number, patch: Partial<YarnRow>) => setYarns(y => y.map((r, x) => x === i ? { ...r, ...patch } : r));
  const chip = (on: boolean) => `min-h-8 rounded-md px-3 py-1.5 text-[12px] font-medium ${on ? "ring-2 ring-emerald-500 bg-stone-800 text-stone-100" : "ring-1 ring-stone-700 bg-stone-800 text-stone-300 hover:text-stone-100"}`;
  const tap = (label: string, on: boolean, onClick: () => void) => <button key={label} type="button" aria-pressed={on} className={chip(on)} onClick={onClick}>{label}</button>;
  const withAlias = (v: string) => (STRUCTURE_ALIASES[v] ? `${v} (${STRUCTURE_ALIASES[v]})` : v);
  const addOption = admin && <option value={ADD}>+ Add to the list…</option>;
  const textBtn = "inline-flex items-center gap-1 text-[12px] font-medium text-emerald-400 hover:text-emerald-300";
  const remove = (label: string, onClick: () => void) => (
    <button type="button" aria-label={label} onClick={onClick} className="h-9 w-8 flex items-center justify-center text-stone-500 hover:text-rose-400"><X size={13} /></button>
  );

  return (
    <Drawer title={item ? `Edit ${item.code || item.name}` : "New fabric or trim"} size="2xl" onClose={onClose}
      subtitle={item && !was ? `Typed as "${item.name}". Details missing.` : "Tap what it is and what it is made of. The name writes itself."}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={mergeInto ? "Merge" : item ? "Save changes" : "Save"} err={err} />}>
      <div className="space-y-6">
        <div className="rounded-lg border border-stone-700 px-3 py-2.5 space-y-1">
          <div className="text-[11px] text-stone-500">Name</div>
          {spec ? <div className="text-[15px] font-semibold text-stone-100">{specName(spec)}</div>
            : <div className="text-[13px] text-stone-500">{!structure && !named.length ? `Tap what it is${fabric ? " and what it is made of" : ""}` : "error" in parsed ? parsed.error : ""}</div>}
          {fabric && spec && (
            <p className="text-[12px] text-stone-400">
              {spec.lycra ? "With elastane, so it is usually heat-set first" : spec.lycra === false ? "No elastane" : "The lab finds the fibres when it tests the fabric"}
              {usual && ` · usually dyed ${usual.join(" and ")}. The lab decides`}
            </p>
          )}
          {!!alike.length && (
            <div role="status" className="!mt-2 rounded-md border border-amber-500/40 px-3 py-2 text-[13px] text-stone-200 space-y-1">
              <p>{repeat ? "Already on your list:" : "Close to what you have. Is it one of these?"}</p>
              {alike.map(k => <p key={k.id} className="flex flex-wrap items-center gap-x-3">{k.code} {k.name}{picking && <button type="button" className="text-sky-400 hover:underline" onClick={() => onSaved(k.id)}>Use this one</button>}</p>)}
            </div>
          )}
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

        <Section title="What is it?">
          <div className="space-y-3">
            <div role="group" aria-label="Fabric or trim" className="flex gap-1.5">
              {(["fabric", "trim"] as const).map(t => tap(t === "fabric" ? "Fabric" : "Trim", type === t, () => { if (t !== type) { setType(t); setStructure(""); setOtherKind(false); setUnknown(false); } }))}
            </div>
            <div role="group" aria-label={fabric ? "Construction" : "Kind of trim"} className="flex flex-wrap gap-1.5">
              {kinds.map(v => tap(withAlias(v), structure === v, () => { setStructure(v); setOtherKind(false); }))}
              {(admin || kindList.some(v => !kinds.includes(v))) && tap("Other…", otherKind || (!!structure && !kinds.includes(structure)), () => setOtherKind(o => !o))}
            </div>
            {(otherKind || (!!structure && !kinds.includes(structure))) && (
              <Field label={fabric ? "Other construction" : "Other trim"} className="max-w-xs">
                <SelectField inset value={kinds.includes(structure) ? "" : structure} onChange={e => pickOr(fabric ? "structure" : "trim", e.target.value, setStructure)}>
                  <option value="">Choose…</option>
                  {kindList.filter(v => !kinds.includes(v)).map(v => <option key={v} value={v}>{withAlias(v)}</option>)}
                  {addOption}
                </SelectField>
              </Field>
            )}
            {isRib(shape) && (
              <Field label="Rib ratio" required>
                <div role="group" aria-label="Rib ratio" className="flex flex-wrap gap-1.5">
                  {lists.ribRatio.map(v => tap(v, ribRatio === v, () => setRibRatio(v)))}
                  {admin && tap("Add a ratio…", false, () => setAdding({ list: "ribRatio", value: "" }))}
                </div>
              </Field>
            )}
            {hasSize(shape) && <Field label="Size (mm)" hint="Tape width or cord thickness, if known" className="max-w-xs"><input inputMode="decimal" className={controlInset} value={sizeMm} onChange={e => setSizeMm(e.target.value)} /></Field>}
          </div>
        </Section>

        <Section title="What is it made of?" desc={fabric ? "Tap a blend and correct it, or add the fibres. Percentages add up to 100, or leave them all out." : "Optional. Percentages add up to 100, or leave them all out."}>
          <div className="space-y-3">
            <div role="group" aria-label="Common blends" className="flex flex-wrap gap-1.5">
              {blends.map(k => { const f = blendOf.get(k)!; return tap(blendLabel(f), chosenBlend === k, () => takeFibres(f.map(x => ({ fibre: x.fibre, pct: String(x.pct) })))); })}
              {fabric && (!item || !was || unknown) && tap("Not sure yet", unknown && !named.length, notSure)}
            </div>
            {onFile === true && !named.some(f => f.fibre === "Elastane") && <p className="text-[12px] text-amber-400">On file as having elastane, with no share given. <button type="button" className="text-sky-400 hover:underline" onClick={() => setOnFile(null)}>It has none</button></p>}
            <FibreRows rows={fibres} list={lists.fibre} onChange={takeFibres} blends={false} adjust>
              {fabric && !!named.length && !named.some(f => f.fibre === "Elastane") && <button type="button" className={textBtn} onClick={() => takeFibres([...fibres, { fibre: "Elastane", pct: "" }])}><Plus size={13} /> Add elastane (Lycra)</button>}
              {admin && <button type="button" className={textBtn} onClick={() => setAdding({ list: "fibre", value: "" })}>New fibre…</button>}
            </FibreRows>
          </div>
        </Section>

        {!yarns.length && !lycraDenier && <div><button type="button" className={textBtn} onClick={() => setYarns([blankYarn()])}><Plus size={13} /> Add yarn count (optional)</button></div>}
        {(!!yarns.length || !!lycraDenier) && <Section title="Yarn count" desc="Optional. One line per yarn.">
          <div className="space-y-2">
            {!!yarns.length && (
              <div className="grid grid-cols-[repeat(6,minmax(0,1fr))_2rem] items-center gap-2 text-[11px] text-stone-500">
                <span>Count</span><span>Count system</span><span>Ply</span><span>{hasPositions(shape) ? "Position" : ""}</span><span>Spinning</span><span>Look</span>
              </div>
            )}
            {yarns.map((y, i) => {
              const countList = COUNT_LIST[y.system as CountSystem];
              return (
                <div key={i} className="grid grid-cols-[repeat(6,minmax(0,1fr))_2rem] items-center gap-2">
                  <SelectField inset aria-label="Count" value={y.count} onChange={e => { if (e.target.value === ADD) setAdding({ list: countList, value: "", row: i }); else setYarn(i, { count: e.target.value }); }}>
                    <option value="">Select…</option>
                    {[...lists[countList]].sort((a, b) => Number(a) - Number(b)).map(v => <option key={v} value={v}>{v}</option>)}
                    {addOption}
                  </SelectField>
                  {/* Each system has its own counts, so changing it clears a count the new list does not have. */}
                  <SelectField inset aria-label="System" value={y.system} onChange={e => setYarn(i, { system: e.target.value, count: lists[COUNT_LIST[e.target.value as CountSystem]].includes(y.count) ? y.count : "" })}>{COUNT_SYSTEMS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</SelectField>
                  {usesPly(y.system as CountSystem) ? <SelectField inset aria-label="Ply" value={y.ply} onChange={e => setYarn(i, { ply: e.target.value })}>{[1, 2, 3].map(p => <option key={p} value={p}>{p} ply</option>)}</SelectField> : <span />}
                  {hasPositions(shape) ? <SelectField inset aria-label="Where it sits" value={y.position} onChange={e => setYarn(i, { position: e.target.value })}><option value="">—</option>{POSITIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</SelectField> : <span />}
                  <SelectField inset aria-label="Spinning" value={y.spinning} onChange={e => setYarn(i, { spinning: e.target.value })}><option value="">—</option>{SPINNING.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</SelectField>
                  <SelectField inset aria-label="Look" value={y.style} onChange={e => setYarn(i, { style: e.target.value })}><option value="">—</option>{STYLES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}</SelectField>
                  {remove("Remove yarn", () => setYarns(r => r.filter((_, x) => x !== i)))}
                </div>
              );
            })}
            <button type="button" className={textBtn} onClick={() => setYarns(y => [...y, blankYarn()])}><Plus size={13} /> Add yarn</button>
            {lycra === true && (
              <Field label="Elastane yarn (denier)" className="max-w-[12rem]">
                <SelectField inset value={lycraDenier} onChange={e => pickOr("lycraDenier", e.target.value, setLycraDenier)}>
                  <option value="">Not known</option>
                  {lists.lycraDenier.map(v => <option key={v} value={v}>{v}D</option>)}
                  {addOption}
                </SelectField>
              </Field>
            )}
          </div>
        </Section>}

        {!showNames && <div><button type="button" className={textBtn} onClick={() => setShowNames(true)}><Plus size={13} /> Add other names or a mill code (optional)</button></div>}
        {showNames && <Section title="Other names" desc="Optional. What people search for, such as a mill code. They never print.">
          <div className="flex gap-2">
            <input className={controlInset} aria-label="Other name" value={alias} onChange={e => setAlias(e.target.value)}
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
        </Section>}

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
