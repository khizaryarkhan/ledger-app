"use client";

/**
 * One formula: its header, ingredients, trials and status, in a side drawer. A formula is the ingredient list for treating one
 * load of material, given as a % of the load's weight or an amount per litre of the medium it is dissolved in. A draft or
 * a formula on trial can be edited; an approved one is replaced by a new version, never changed. Customers approve a
 * trial (a small sample) before the formula is approved. Terms are deliberately neutral: a dye recipe, a coating mix,
 * a seasoning blend and a plating bath are all formulas.
 */

import { useEffect, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui";
import { CellSelect, Drawer, DrawerFooter, Field, Section, SelectField, cell, controlInset, th, t } from "@/components/form-kit";
import { CustomerField, withCustomer } from "@/components/customer-field";
import { askConfirm } from "@/lib/dialogs";
import { formatDate, localToday } from "@/lib/format";
import { BASIS_LABEL, TRIAL_DECISIONS, canEditFormula } from "@/lib/formulas/formula";

type Line = { key: string; itemId: string; basis: string; amount: string; unit: string; step: string };
type Item = { id: string; name: string; baseUom: string | null };
type Party = { id: string; name: string };
type Trial = { id: string; sampleRef: string | null; sentDate: string | null; decision: string; decidedDate: string | null; notes: string | null };
type Full = {
  id: string; code: string; version: number; name: string; status: string; partyId: string | null; baseMaterial: string | null; reference: string | null;
  mediumRatio: number | null; processNotes: string | null; approvedAt: string | null;
  lines: { itemId: string; basis: string; amount: number; unit: string | null; step: string | null }[];
  trials: Trial[]; versions: { id: string; version: number; status: string }[];
};

const key = () => Math.random().toString(36).slice(2);
const blank = (): Line => ({ key: key(), itemId: "", basis: "pct_weight", amount: "", unit: "", step: "" });
const STATUS_TONE: Record<string, string> = { Draft: "text-stone-300", Trial: "text-sky-400", Approved: "text-emerald-400", Retired: "text-stone-500" };
const DECISION_TONE: Record<string, string> = { Pending: "text-stone-400", Approved: "text-emerald-400", Adjust: "text-amber-400", Rejected: "text-rose-400" };

export function FormulaDrawer({ id, atTrials, items, parties, onClose, onChanged }: {
  /** Open scrolled to the trials. */
  atTrials?: boolean;
  id: string | null; items: Item[]; parties: Party[]; onClose: () => void; onChanged: (message: string, openId?: string) => void;
}) {
  const [full, setFull] = useState<Full | null>(null);
  const [loading, setLoading] = useState(!!id);
  const [f, setF] = useState({ code: "", name: "", partyId: "", baseMaterial: "", reference: "", mediumRatio: "", processNotes: "" });
  const [lines, setLines] = useState<Line[]>([blank()]);
  // Customers added from here, until the list behind is loaded again.
  const [added, setAdded] = useState<Party[]>([]);
  const shown = added.reduce(withCustomer, parties);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [trial, setTrial] = useState({ sampleRef: "", sentDate: localToday(), notes: "" });

  async function load(openId = id) {
    if (!openId) return;
    setLoading(true);
    const r = await fetch(`/api/production/formulas/${openId}`);
    const d = await r.json().catch(() => null);
    setLoading(false);
    if (!r.ok || !d) { setErr(d?.error || "Could not open that formula."); return; }
    setFull(d);
    setF({ code: d.code, name: d.name, partyId: d.partyId ?? "", baseMaterial: d.baseMaterial ?? "", reference: d.reference ?? "", mediumRatio: d.mediumRatio != null ? String(d.mediumRatio) : "", processNotes: d.processNotes ?? "" });
    setLines(d.lines.length ? d.lines.map((l: any) => ({ key: key(), itemId: l.itemId, basis: l.basis, amount: String(l.amount), unit: l.unit ?? "", step: l.step ?? "" })) : [blank()]);
  }
  useEffect(() => { load(); }, [id]);
  const trialsAt = useRef<HTMLDivElement>(null);
  const loadedId = full?.id;
  useEffect(() => { if (atTrials && loadedId) trialsAt.current?.scrollIntoView({ block: "start" }); }, [atTrials, loadedId]);

  const editable = !full || canEditFormula(full.status);
  const set = (k: keyof typeof f, v: string) => setF(p => ({ ...p, [k]: v }));
  const setLine = (k: string, patch: Partial<Line>) => setLines(ls => ls.map(l => (l.key === k ? { ...l, ...patch } : l)));
  const itemOf = (itemId: string) => items.find(i => i.id === itemId);

  const body = () => ({
    code: f.code || undefined, name: f.name, partyId: f.partyId || null, baseMaterial: f.baseMaterial, reference: f.reference,
    mediumRatio: f.mediumRatio === "" ? null : Number(f.mediumRatio), processNotes: f.processNotes,
    lines: lines.filter(l => l.itemId || l.amount).map((l, i) => ({ itemId: l.itemId, basis: l.basis, amount: Number(l.amount), unit: l.unit || null, step: l.step || null, sortOrder: i })),
  });

  async function call(url: string, method: string, payload?: unknown) {
    setErr(null);
    const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: payload === undefined ? undefined : JSON.stringify(payload) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(d?.error || "That did not work."); return null; }
    return d;
  }
  async function save() {
    setSaving(true);
    const d = full ? await call(`/api/production/formulas/${full.id}`, "PUT", body()) : await call("/api/production/formulas", "POST", body());
    setSaving(false);
    if (d) onChanged(full ? "Formula saved" : `Formula ${d.code} created`, full ? undefined : d.id);
  }
  async function status(to: string, label: string) {
    if (!full) return;
    if (to === "Retired" && !await askConfirm(`Retire ${full.code} v${full.version}? It can no longer be put on a batch.`)) return;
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
  async function addTrial() {
    if (!full) return;
    if (await call(`/api/production/formulas/${full.id}/trials`, "POST", trial)) { setTrial({ sampleRef: "", sentDate: localToday(), notes: "" }); load(full.id); }
  }
  async function decide(tr: Trial, decision: string) {
    if (await call(`/api/production/formula-trials/${tr.id}`, "PATCH", { decision, decidedDate: decision === "Pending" ? null : localToday() })) load(full!.id);
  }
  async function dropTrial(tr: Trial) {
    if (!await askConfirm("Delete this lab dip record?")) return;
    if (await call(`/api/production/formula-trials/${tr.id}`, "DELETE")) load(full!.id);
  }

  const perLitreUsed = lines.some(l => l.basis === "per_litre");
  return (
    <Drawer
      title={full ? `${full.code} · version ${full.version}` : "New formula"} size="2xl" onClose={onClose}
      subtitle={full ? <span className={STATUS_TONE[full.status]}>{full.status}{full.approvedAt ? ` · approved ${formatDate(full.approvedAt.slice(0, 10))}` : ""}</span> : "The dyes and chemicals for one batch: a % of the fabric weight, or an amount per litre of bath."}
      footer={editable ? <DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={full ? "Save" : "Create"} err={err}
        saveDisabled={!f.name.trim() || loading}
        extra={full?.status === "Draft" ? <button onClick={remove} className="text-[12px] text-stone-500 hover:text-rose-400">Delete</button> : undefined} />
        : <div className="flex items-center justify-between gap-3 px-5 py-3"><span className="text-[12px] text-rose-400">{err}</span><Button variant="ghost" onClick={onClose}>Close</Button></div>}
    >
      {loading ? <p className="text-[13px] text-stone-500">Loading…</p> : (
        <div className="space-y-6">
          {!editable && <p className="text-[12px] text-stone-400 rounded-lg border border-stone-800 px-3 py-2">An {full!.status.toLowerCase()} formula is not edited. Make a new version to change it.</p>}

          <Section title="Details">
            <div className="grid grid-cols-2 gap-4">
              <Field label="Name" required><input className={controlInset} value={f.name} disabled={!editable} onChange={e => set("name", e.target.value)} autoFocus={!full} /></Field>
              {!full ? <Field label="Code" hint="Leave empty for the next number."><input className={controlInset} value={f.code} onChange={e => set("code", e.target.value)} /></Field>
                : <Field label="Code"><input className={controlInset} value={f.code} disabled /></Field>}
              <CustomerField empty="Any customer" hint="Empty = usable for anyone." parties={shown} value={f.partyId} disabled={!editable} onChange={id => set("partyId", id)} onAdded={p => setAdded(a => [...a, p])} />
              <Field label="Colour reference" hint="Such as 19-4024 TCX"><input className={controlInset} value={f.reference} disabled={!editable} onChange={e => set("reference", e.target.value)} /></Field>
              <Field label="Fabric" hint="The fabric it was made for"><input className={controlInset} value={f.baseMaterial} disabled={!editable} onChange={e => set("baseMaterial", e.target.value)} /></Field>
              <Field label="Liquor ratio, 1 to" hint="Litres of bath for 1 kg of fabric. Needed for amounts per litre."><input inputMode="decimal" className={controlInset} value={f.mediumRatio} disabled={!editable} onChange={e => set("mediumRatio", e.target.value)} placeholder="e.g. 10" /></Field>
            </div>
          </Section>

          <Section title="Ingredients" desc="Quantities are worked out for each batch when a formula is put on it."
            right={editable ? <Button variant="ghost" size="sm" icon={Plus} onClick={() => setLines(ls => [...ls, blank()])}>Add ingredient</Button> : undefined}>
            <div className="rounded-lg border border-stone-800 overflow-hidden">
              <table className="w-full text-[12px]">
                <thead><tr className="border-b border-stone-800">
                  <th className={th}>Step</th><th className={th}>Item</th><th className={th}>Amount given as</th><th className={`${th} text-right w-28`}>Amount</th><th className={`${th} w-20`}>Unit</th>{editable && <th className="w-8" />}
                </tr></thead>
                <tbody>
                  {lines.map(l => (
                    <tr key={l.key} className="border-b border-stone-800/60 last:border-0 align-top">
                      <td className="px-1.5 py-1.5 w-32"><input className={cell} value={l.step} disabled={!editable} onChange={e => setLine(l.key, { step: e.target.value })} placeholder="e.g. Main" /></td>
                      <td className="px-1.5 py-1.5">
                        <CellSelect value={l.itemId} disabled={!editable} onChange={e => setLine(l.key, { itemId: e.target.value })}>
                          <option value="">Choose an item…</option>
                          {items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                        </CellSelect>
                      </td>
                      <td className="px-1.5 py-1.5 w-44">
                        <CellSelect value={l.basis} disabled={!editable} onChange={e => setLine(l.key, { basis: e.target.value })}>
                          {Object.entries(BASIS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                        </CellSelect>
                      </td>
                      <td className="px-1.5 py-1.5"><input inputMode="decimal" className={`${cell} text-right tabular-nums`} value={l.amount} disabled={!editable} onChange={e => setLine(l.key, { amount: e.target.value })} /></td>
                      <td className="px-1.5 py-1.5">
                        {l.basis === "per_litre"
                          ? <input className={cell} value={l.unit} disabled={!editable} onChange={e => setLine(l.key, { unit: e.target.value })} placeholder={itemOf(l.itemId)?.baseUom ?? "g"} />
                          : <span className="text-stone-500 px-1">{l.basis === "pct_weight" ? "%" : ""}</span>}
                      </td>
                      {editable && <td className="px-1"><button onClick={() => setLines(ls => ls.length > 1 ? ls.filter(x => x.key !== l.key) : ls)} className="p-1 text-stone-600 hover:text-rose-400" aria-label="Remove ingredient"><Trash2 size={13} /></button></td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {perLitreUsed && !f.mediumRatio && <p className="text-[12px] text-amber-400">An amount per litre needs the liquor ratio above.</p>}
          </Section>

          <Section title="Process notes"><textarea className={`${controlInset} min-h-[72px]`} value={f.processNotes} disabled={!editable} onChange={e => set("processNotes", e.target.value)} placeholder="Temperatures, times, order of steps… as the team follows them." /></Section>

          {full && (
            <div ref={trialsAt}><Section title="Lab dips" desc="A small dyed piece sent to the customer. If there are any, the latest must be approved before the formula can be.">
              <div className="space-y-2">
                {full.trials.length === 0 && <p className={t.secondary}>None recorded.</p>}
                {full.trials.map(tr => (
                  <div key={tr.id} className="flex flex-wrap items-center gap-3 rounded-lg border border-stone-800 px-3 py-2">
                    <span className="text-[13px] text-stone-200 font-medium">{tr.sampleRef || "Lab dip"}</span>
                    <span className="text-[12px] text-stone-500">{tr.sentDate ? `sent ${formatDate(tr.sentDate)}` : "not dated"}</span>
                    <span className={`text-[12px] font-semibold ${DECISION_TONE[tr.decision] ?? ""}`}>{tr.decision}{tr.decidedDate ? ` · ${formatDate(tr.decidedDate)}` : ""}</span>
                    {tr.notes && <span className="text-[12px] text-stone-400 basis-full">{tr.notes}</span>}
                    {editable && (
                      <span className="ml-auto flex items-center gap-1">
                        {TRIAL_DECISIONS.filter(d => d !== tr.decision).map(d => <button key={d} onClick={() => decide(tr, d)} className="text-[11px] rounded-lg border border-stone-700 px-2 py-0.5 text-stone-300 hover:border-stone-500">{d === "Pending" ? "Reopen" : d}</button>)}
                        <button onClick={() => dropTrial(tr)} className="p-1 text-stone-600 hover:text-rose-400" aria-label="Delete lab dip"><Trash2 size={12} /></button>
                      </span>
                    )}
                  </div>
                ))}
                {editable && (
                  <div className="grid grid-cols-[1fr_9rem_2fr_auto] gap-2 items-end">
                    <Field label="Lab dip no."><input className={controlInset} value={trial.sampleRef} onChange={e => setTrial(p => ({ ...p, sampleRef: e.target.value }))} /></Field>
                    <Field label="Sent"><input type="date" className={controlInset} value={trial.sentDate} onChange={e => setTrial(p => ({ ...p, sentDate: e.target.value }))} /></Field>
                    <Field label="Notes"><input className={controlInset} value={trial.notes} onChange={e => setTrial(p => ({ ...p, notes: e.target.value }))} /></Field>
                    <Button onClick={addTrial}>Record lab dip</Button>
                  </div>
                )}
              </div>
            </Section></div>
          )}

          {full && (
            <Section title="Status and versions">
              <div className="flex flex-wrap items-center gap-2">
                {(full.status === "Draft" || full.status === "Trial") && <Button onClick={() => status("Approved", "approved")}>Approve</Button>}
                {full.status === "Trial" && <Button variant="ghost" onClick={() => status("Draft", "back to draft")}>Back to draft</Button>}
                {full.status !== "Retired" && <Button variant="ghost" onClick={() => status("Retired", "retired")}>Retire</Button>}
                <Button variant="ghost" onClick={version}>New version</Button>
              </div>
              {full.versions.length > 1 && (
                <p className={t.secondary}>Versions: {full.versions.map((v, i) => <span key={v.id}>{i ? " · " : ""}{v.id === full.id ? <b className="text-stone-200">v{v.version}</b> : <button className="underline hover:text-stone-200" onClick={() => onChanged("", v.id)}>v{v.version}</button>} <span className="text-stone-500">{v.status.toLowerCase()}</span></span>)}</p>
              )}
              {err && <p className="text-[12px] text-rose-400">{err}</p>}
            </Section>
          )}
        </div>
      )}
    </Drawer>
  );
}
