"use client";

/**
 * One formula in a side drawer. An approved one is shown as a recipe to read; a draft can be changed. A new colour gets its formula from an
 * approved lab dip, so what is typed in here is a recipe the dye house already had. An approved formula is replaced by a new version, never
 * changed. Lab dips recorded on the formula itself are the older way: they are shown where there are any, and not started here.
 */

import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui";
import { Drawer, DrawerFooter, Field, Section, controlInset, t } from "@/components/form-kit";
import { CustomerField, withCustomer } from "@/components/customer-field";
import { askConfirm } from "@/lib/dialogs";
import { formatDate, localToday } from "@/lib/format";
import { DipLines, blankLine, lineOf, type Item, type Line } from "@/components/samples/dip-lines";
import { dipGroup, dipProblem, labFigure, type DipGroup } from "@/lib/dyeing/lab-dips";
import { TRIAL_DECISIONS, canEditFormula } from "@/lib/formulas/formula";

type Party = { id: string; name: string };
type Trial = { id: string; sampleRef: string | null; sentDate: string | null; decision: string; decidedDate: string | null; notes: string | null };
type Full = {
  id: string; code: string; version: number; name: string; status: string; partyId: string | null; baseMaterial: string | null; reference: string | null;
  mediumRatio: number | null; processNotes: string | null; approvedAt: string | null;
  lines: { itemId: string; itemName: string; baseUom: string | null; basis: string; amount: number; unit: string | null; step: string | null }[];
  trials: Trial[]; versions: { id: string; version: number; status: string }[];
};

const STATUS_TONE: Record<string, string> = { Draft: "text-stone-300", Trial: "text-sky-400", Approved: "text-emerald-400", Retired: "text-stone-500" };
const DECISION_TONE: Record<string, string> = { Pending: "text-stone-400", Approved: "text-emerald-400", Adjust: "text-amber-400", Rejected: "text-rose-400" };

export function FormulaDrawer({ id, atTrials, mayEdit, items, parties, onClose, onChanged }: {
  /** Open scrolled to the trials. */
  atTrials?: boolean;
  /** The lab and admins keep the formulas; anyone else reads them. */
  mayEdit: boolean;
  id: string | null; items: Item[]; parties: Party[]; onClose: () => void; onChanged: (message: string, openId?: string) => void;
}) {
  const [full, setFull] = useState<Full | null>(null);
  const [loading, setLoading] = useState(!!id);
  const [f, setF] = useState({ code: "", name: "", partyId: "", baseMaterial: "", reference: "", mediumRatio: "", processNotes: "" });
  const [lines, setLines] = useState<Line[]>([blankLine("dye")]);
  const [steps, setSteps] = useState(false);
  const [approve, setApprove] = useState(false);
  // Customers added from here, until the list behind is loaded again.
  const [added, setAdded] = useState<Party[]>([]);
  const shown = added.reduce(withCustomer, parties);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function load(openId = id) {
    if (!openId) return;
    setLoading(true);
    const r = await fetch(`/api/production/formulas/${openId}`);
    const d = await r.json().catch(() => null);
    setLoading(false);
    if (!r.ok || !d) { setErr(d?.error || "Could not open that formula."); return; }
    setFull(d);
    setF({ code: d.code, name: d.name, partyId: d.partyId ?? "", baseMaterial: d.baseMaterial ?? "", reference: d.reference ?? "", mediumRatio: d.mediumRatio != null ? String(d.mediumRatio) : "", processNotes: d.processNotes ?? "" });
    setLines(d.lines.length ? d.lines.map((l: any) => lineOf(l, "")) : [blankLine("dye")]);
    setSteps(d.lines.some((l: any) => l.step)); setApprove(false);
  }
  useEffect(() => { load(); }, [id]);
  const trialsAt = useRef<HTMLDivElement>(null);
  const loadedId = full?.id;
  useEffect(() => { if (atTrials && loadedId) trialsAt.current?.scrollIntoView({ block: "start" }); }, [atTrials, loadedId]);

  const editable = mayEdit && (!full || canEditFormula(full.status));
  const set = (k: keyof typeof f, v: string) => { setErr(null); setF(p => ({ ...p, [k]: v })); };
  const groupOf = (l: Line): DipGroup => l.group ?? dipGroup(items.find(i => i.id === l.itemId)?.category, l.basis);
  const list = (group: DipGroup) => lines.filter(l => groupOf(l) === group);
  const edit = (to: (ls: Line[]) => Line[]) => { setErr(null); setLines(to); };
  const rows = (group: DipGroup) => (
    <DipLines group={group} lines={list(group)} items={items} bath={null} steps={steps} onChange={(k, p) => edit(ls => ls.map(l => (l.key === k ? { ...l, ...p } : l)))}
      onAdd={() => edit(ls => [...ls, blankLine(group)])} onRemove={k => edit(ls => ls.filter(x => x.key !== k))} />
  );
  // A recipe in steps keeps the order its steps are done in; any other lists its dyes first.
  const ordered = () => (steps ? lines : [...list("dye"), ...list("chemical")]);

  const body = () => ({
    code: f.code || undefined, name: f.name, partyId: f.partyId || null, baseMaterial: f.baseMaterial, reference: f.reference,
    mediumRatio: f.mediumRatio === "" ? null : Number(f.mediumRatio), processNotes: f.processNotes,
    lines: ordered().filter(l => l.itemId || l.amount).map((l, i) => ({ itemId: l.itemId, basis: l.basis, amount: Number(l.amount), unit: l.unit || null, step: l.step || null, sortOrder: i })),
  });

  async function call(url: string, method: string, payload?: unknown) {
    setErr(null);
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: payload === undefined ? undefined : JSON.stringify(payload) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(d?.error || "That did not work."); return null; }
    return d;
  }
  async function save() {
    const wrong = !f.name.trim() ? "Give the recipe a name." : dipProblem(lines, f.mediumRatio, x => items.find(i => i.id === x)?.name);
    if (wrong) return setErr(wrong);
    setSaving(true);
    const d = full ? await call(`/api/production/formulas/${full.id}`, "PUT", body()) : await call("/api/production/formulas", "POST", body());
    // Two requests: if the second is refused the recipe is kept as a draft, and the form stays open on it with the reason.
    const id = full?.id ?? d?.id, done = !!d && approve && !!await call(`/api/production/formulas/${id}/status`, "POST", { status: "Approved" });
    setSaving(false);
    if (!d) return;
    if (approve && !done) { if (!full) await load(id); return setErr(x => `Saved as a draft, but not approved. ${x ?? ""}`.trim()); }
    onChanged(done ? `${d.code ?? full?.code} saved and approved. It can go on a batch.` : full ? "Formula saved" : `${d.code} saved as a draft`);
  }
  async function status(to: string, label: string) {
    if (!full) return;
    if (to === "Retired" && !await askConfirm(`Stop using ${full.code} v${full.version}? It can no longer be put on a batch.`)) return;
    if (await call(`/api/production/formulas/${full.id}/status`, "POST", { status: to })) onChanged(`${full.code} v${full.version} ${label}`, full.id);
  }
  async function version() {
    if (!full) return;
    const d = await call(`/api/production/formulas/${full.id}/version`, "POST");
    if (d) onChanged(`Version ${d.version} created as a draft`, d.id);
  }
  async function remove() {
    if (!full || !await askConfirm(`Delete draft ${full.code}?`)) return;
    if (await call(`/api/production/formulas/${full.id}`, "DELETE")) onChanged("Formula deleted");
  }
  async function decide(tr: Trial, decision: string) {
    if (await call(`/api/production/formula-trials/${tr.id}`, "PATCH", { decision, decidedDate: decision === "Pending" ? null : localToday() })) load(full!.id);
  }
  async function dropTrial(tr: Trial) {
    if (!await askConfirm("Delete this lab dip record?")) return;
    if (await call(`/api/production/formula-trials/${tr.id}`, "DELETE")) load(full!.id);
  }

  const waiting = !!full?.trials.length && full.trials[full.trials.length - 1].decision !== "Approved";
  const facts: [string, React.ReactNode][] = [["Customer", shown.find(p => p.id === f.partyId)?.name ?? "Any customer"], ["Colour reference", f.reference], ["Fabric", f.baseMaterial], ["Water", f.mediumRatio && `1 to ${f.mediumRatio}`]];
  return (
    <Drawer
      title={full ? `${full.code} · version ${full.version}` : "Type in an old recipe"} size="2xl" onClose={onClose}
      subtitle={full ? <span className={STATUS_TONE[full.status]}>{full.status}{full.approvedAt ? `${full.status === "Approved" ? " on" : " · approved"} ${formatDate(full.approvedAt.slice(0, 10))}` : ""}</span> : "For a recipe you already dye with. A new colour starts with a lab dip, and its formula is made when the customer approves it."}
      footer={editable ? <DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={approve ? "Save and approve" : full ? "Save" : "Save as a draft"} err={err} saveDisabled={loading}
        extra={full?.status === "Draft" ? <button onClick={remove} className="text-[12px] text-stone-400 hover:text-rose-400">Delete</button> : undefined} />
        : <div className="flex items-center justify-between gap-3"><span role="alert" className="text-[12px] text-rose-400">{err}</span><Button variant="ghost" onClick={onClose}>Close</Button></div>}
    >
      {loading ? <p className={t.secondary}>Loading…</p> : (
        <div className="space-y-7">
          {editable ? (
            <>
              <Section title="1. What it is for">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Name" required hint="Such as the colour it makes"><input className={controlInset} value={f.name} onChange={e => set("name", e.target.value)} autoFocus={!full} /></Field>
                  <CustomerField empty="Any customer" hint="Empty = usable for anyone" parties={shown} value={f.partyId} onChange={id => set("partyId", id)} onAdded={p => setAdded(a => [...a, p])} />
                  <Field label="Colour reference" hint="Such as 19-4024 TCX"><input className={controlInset} value={f.reference} onChange={e => set("reference", e.target.value)} /></Field>
                  <Field label="Fabric" hint="The fabric it was made for"><input className={controlInset} value={f.baseMaterial} onChange={e => set("baseMaterial", e.target.value)} /></Field>
                  {!full && <Field label="Your own recipe number" hint="Empty = the next number"><input className={controlInset} value={f.code} onChange={e => set("code", e.target.value)} /></Field>}
                </div>
              </Section>
              <Section title="2. Dyes" desc="2% means 2 kg of dye for every 100 kg of fabric.">{rows("dye")}</Section>
              <Section title="3. Salt, soda and other chemicals" desc="What goes into the water."
                right={<label className="flex items-center gap-2 text-[13px] text-stone-300">Water, 1 to <input inputMode="decimal" aria-label="Liquor ratio, 1 to" placeholder="8" className={`${controlInset} !w-20 text-right`} value={f.mediumRatio} onChange={e => set("mediumRatio", e.target.value)} /></label>}>
                {rows("chemical")}
                {!steps && <button type="button" className="text-[12px] text-sky-400 hover:underline" onClick={() => setSteps(true)}>It is dyed in steps, such as bleach, dye and soap</button>}
              </Section>
              <Section title="4. How it is dyed (optional)"><textarea aria-label="How it is dyed" className={`${controlInset} min-h-[72px]`} value={f.processNotes} onChange={e => set("processNotes", e.target.value)} placeholder="Temperatures and times, as the team follows them" /></Section>
              {waiting ? <p className="text-[13px] text-stone-300">It can be approved once the customer has approved its latest lab dip, below.</p> : (
                <label className="flex items-start gap-2.5 rounded-lg border border-stone-800 p-3 text-[13px] text-stone-100">
                  <input type="checkbox" className="mt-0.5" checked={approve} onChange={e => { setErr(null); setApprove(e.target.checked); }} />
                  <span>Approve it now<span className="block text-[12px] text-stone-400">Only an approved formula can go on a batch. After that it is changed by making a new version.</span></span>
                </label>
              )}
            </>
          ) : (
            <>
              <div>
                <h2 className={t.pageTitle}>{f.name}</h2>
                <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-3 text-[13px] sm:grid-cols-4">{facts.filter(x => x[1]).map(([label, v]) => <div key={label}><dt className="text-[12px] text-stone-400">{label}</dt><dd className="break-words text-stone-100">{v}</dd></div>)}</dl>
              </div>
              {(steps ? [["Recipe", full!.lines] as const] : [["Dyes", full!.lines.filter(l => dipGroup(items.find(i => i.id === l.itemId)?.category, l.basis) === "dye")] as const, ["Salt, soda and other chemicals", full!.lines.filter(l => dipGroup(items.find(i => i.id === l.itemId)?.category, l.basis) === "chemical")] as const]).filter(([, ls]) => ls.length).map(([title, ls]) => (
                <Section key={title} title={title}>
                  <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800 text-[13px]">
                    {ls.map((l, i) => <li key={i} className="flex items-baseline gap-3 px-3 py-2"><span className="min-w-0 flex-1 text-stone-100">{l.itemName}{l.step && <span className="text-stone-400"> · {l.step}</span>}</span>
                      <span className="whitespace-nowrap font-semibold tabular-nums text-stone-100">{labFigure(l.amount)}{l.basis === "pct_weight" ? "%" : <span className="font-normal text-stone-400"> {l.unit || l.baseUom || "g"} per litre</span>}</span></li>)}
                  </ul>
                </Section>
              ))}
              {f.processNotes && <Section title="How it is dyed"><p className="whitespace-pre-wrap text-[13px] text-stone-300">{f.processNotes}</p></Section>}
            </>
          )}

          {!!full?.trials.length && (
            <div ref={trialsAt}><Section title="Lab dips recorded on this formula" desc="New lab dips are recorded on the customer's sample.">
              <div className="space-y-2">
                {full.trials.map(tr => (
                  <div key={tr.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-stone-800 px-3 py-2">
                    <span className="text-[13px] text-stone-200 font-medium">{tr.sampleRef || "Lab dip"}</span>
                    <span className="text-[12px] text-stone-400">{tr.sentDate ? `sent ${formatDate(tr.sentDate)}` : "not dated"}</span>
                    <span className={`text-[12px] font-semibold ${DECISION_TONE[tr.decision] ?? ""}`}>{tr.decision}{tr.decidedDate ? ` · ${formatDate(tr.decidedDate)}` : ""}</span>
                    {tr.notes && <span className="text-[12px] text-stone-400 basis-full">{tr.notes}</span>}
                    {editable && (
                      <span className="ml-auto flex items-center gap-1">
                        {TRIAL_DECISIONS.filter(d => d !== tr.decision).map(d => <button key={d} onClick={() => decide(tr, d)} className="text-[11px] rounded-lg border border-stone-700 px-2 py-0.5 text-stone-300 hover:border-stone-500">{d === "Pending" ? "Reopen" : d}</button>)}
                        <button onClick={() => dropTrial(tr)} className="p-1 text-stone-500 hover:text-rose-400" aria-label="Delete lab dip"><Trash2 size={12} /></button>
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </Section></div>
          )}

          {full && (mayEdit || full.versions.length > 1) && (
            <Section title="Versions">
              {mayEdit && <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="secondary" onClick={version}>Make a new version</Button>
                {full.status !== "Retired" && <Button size="sm" variant="ghost" onClick={() => status("Retired", "retired")}>Stop using it</Button>}
              </div>}
              {full.versions.length > 1 && (
                <p className={t.secondary}>Versions: {full.versions.map((v, i) => <span key={v.id}>{i ? " · " : ""}{v.id === full.id ? <b className="text-stone-200">v{v.version}</b> : <button className="underline hover:text-stone-200" onClick={() => onChanged("", v.id)}>v{v.version}</button>} <span className="text-stone-500">{v.status.toLowerCase()}</span></span>)}</p>
              )}
            </Section>
          )}
        </div>
      )}
    </Drawer>
  );
}
