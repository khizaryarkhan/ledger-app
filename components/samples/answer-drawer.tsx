"use client";

/** What the customer said about one lab dip. A yes becomes the colour approval, its formula, and lets the waiting work go ahead. */

import { useEffect, useRef, useState } from "react";
import { CREATE_NEW } from "@/components/create-new";
import { Drawer, DrawerFooter, Field, Section, SelectField, controlInset, t } from "@/components/form-kit";
import { ShadesDrawer } from "@/components/customer-stock/shades-drawer";
import { formatDateShort, localToday, ymd } from "@/lib/format";
import { replyText } from "@/lib/dyeing/customer-window";
import { askConfirm } from "@/lib/dialogs";
import { DIP_REASONS, dipName, readAnswer, type DipDecision } from "@/lib/dyeing/lab-dips";
import type { AnswerState } from "@/lib/dyeing/lab-dips-server";

type Named = { id: string; name: string };
const CHOICES: { key: DipDecision; label: string; detail: string }[] = [
  { key: "Approved", label: "Approved", detail: "Dye the bulk to this" }, { key: "Adjust", label: "Adjust", detail: "Nearly right, change it" }, { key: "Rejected", label: "Rejected", detail: "Start again" },
];
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** " 2 order colours and 1 dye lot can go ahead.", or nothing when none waited. */
export const freedText = (d: { orders: number; dyeLots: number }) => {
  const what = [d.orders ? plural(d.orders, "order colour") : "", d.dyeLots ? plural(d.dyeLots, "dye lot") : ""].filter(Boolean).join(" and ");
  return what ? ` ${what} can go ahead.` : "";
};

export function AnswerDrawer({ dipId, choice = "", shadeId: asked, onClose, onDone }: { dipId: string; choice?: DipDecision | ""; /** The shade the yes was said about, for a sample with none yet. */ shadeId?: string; onClose: () => void; onDone: (message: string) => void }) {
  const [state, setState] = useState<AnswerState | null>(null);
  const [fabrics, setFabrics] = useState<Named[]>([]);
  const [shades, setShades] = useState<Named[]>([]);
  const [f, setF] = useState({ decision: choice as DipDecision | "", decidedOn: localToday(), saidBy: "", reason: "", note: "", shadeId: asked ?? "", itemId: "", bulkRatio: "" });
  const [covers, setCovers] = useState<string[]>([]);
  const filled = useRef(false);
  const [newShade, setNewShade] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }));

  useEffect(() => {
    let live = true;
    fetch(`/api/customer-stock/lab-dips/${dipId}${f.shadeId ? `?shadeId=${f.shadeId}` : ""}`).then(async r => { const d = await r.json().catch(() => null); if (!r.ok) throw new Error(d?.error || "Could not load the lab dip."); return d as AnswerState; })
      .then(d => {
        if (!live) return;
        setState(d);
        // What the customer said on their page is filled in once; the lab checks it and may change it.
        const r = d.dip.reply;
        // Only when it is the same answer: a no must never lend its name to a yes.
        if (r && !filled.current) { filled.current = true; if (!choice || choice === r.decision) setF(x => ({ ...x, decision: r.decision as DipDecision, decidedOn: ymd(new Date(r.at)), saidBy: x.saidBy || r.saidBy, reason: r.reason ?? "", note: r.note ?? "" })); }
        setF(x => ({ ...x, shadeId: d.shadeId ?? x.shadeId, itemId: d.itemId ?? x.itemId, bulkRatio: x.bulkRatio || (d.bulkRatio == null ? "" : String(d.bulkRatio)) }));
      }).catch(e => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [dipId, f.shadeId]);
  // What the approval of this shade on this fabric covers today stays covered unless the lab unticks it.
  useEffect(() => { setCovers(state?.approved.filter(a => !a.main && a.mainId === f.itemId).map(a => a.itemId) ?? []); }, [state, f.itemId]);
  useEffect(() => {
    let live = true;
    fetch("/api/inventory/items?customerMaterial=only").then(r => (r.ok ? r.json() : Promise.reject())).then((d: (Named & { status?: string })[]) => { if (live) setFabrics(d.filter(i => i.status !== "Inactive")); }).catch(() => { if (live) setErr("Could not load fabrics."); });
    return () => { live = false; };
  }, []);
  const partyId = state?.partyId, needsShade = !!state && !state.shadeId;
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!partyId || !needsShade) return;
    fetch(`/api/customer-stock/shades?partyId=${partyId}`).then(r => (r.ok ? r.json() : Promise.reject())).then(d => setShades(Array.isArray(d) ? d : [])).catch(() => setErr("Could not load the customer's colours."));
  }, [partyId, needsShade, again]);

  const yes = f.decision === "Approved";
  const own = (id: string) => state?.approved.find(a => a.itemId === id && a.main && id !== f.itemId)?.approvalNo ?? null;
  const nameOf = (id: string) => fabrics.find(i => i.id === id)?.name ?? state?.ordered.find(o => o.itemId === id)?.name ?? "Fabric";
  const offered = [...new Set([...(state?.ordered.map(o => o.itemId) ?? []), ...covers])].filter(id => id !== f.itemId);
  const toggle = (id: string) => setCovers(c => (c.includes(id) ? c.filter(x => x !== id) : [...c, id]));
  const left = state?.ordered.filter(o => o.itemId !== f.itemId && !covers.includes(o.itemId) && !state.approved.some(a => a.itemId === o.itemId)) ?? [];

  async function save() {
    const reply = state?.dip.reply;
    if (reply && reply.decision !== f.decision && !(await askConfirm(`${replyText(reply)} on their page. You are saving a different answer. Save it anyway?`))) return;
    const body = { ...f, replyAt: reply?.at ?? null, covers: covers.filter(c => c !== f.itemId) };
    const read = readAnswer(body);
    if ("error" in read) return setErr(read.error);
    if (yes && !f.shadeId) return setErr("Put this colour on the customer's list first.");
    if (yes && !f.itemId) return setErr("Choose the fabric this colour is approved on.");
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/customer-stock/lab-dips/${dipId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.id) throw new Error(d?.error || "Could not save the answer");
      if (!d.approvalNo) return onDone(`${dipName(state!.dip)}: ${f.decision === "Adjust" ? "to adjust" : "rejected"}. Dye the next one.`);
      onDone(`Approved as ${d.approvalNo}, formula ${d.formula}.${freedText(d)}${left.length ? ` Still to approve: ${left.map(o => o.name).join(", ")}.` : ""}`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <>
      <Drawer title="The customer's answer" size="xl" onClose={onClose} subtitle={state ? `${dipName(state.dip)}${state.dip.sentDate ? "" : ", not marked as sent"}` : undefined}
        footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={yes ? "Approve the colour" : "Save the answer"} saveDisabled={!state || !f.decision} err={err} />}>
        <div className="space-y-6">
          {state?.dip.reply && <p className="rounded-lg border border-sky-500 px-3 py-2.5 text-[13px] text-stone-200">{replyText(state.dip.reply)} on their page, {formatDateShort(new Date(state.dip.reply.at))}. Check it, then save it: nothing goes ahead until you do.</p>}
          <div role="group" aria-label="What the customer said" className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {CHOICES.map(c => (
              <button key={c.key} type="button" aria-pressed={f.decision === c.key} onClick={() => set({ decision: c.key })}
                className={`rounded-lg px-3 py-2.5 text-left ring-1 ${f.decision === c.key ? "ring-emerald-500 bg-stone-800" : "ring-stone-700 hover:bg-stone-800"}`}>
                <span className="block text-[13px] font-semibold text-stone-100">{c.label}</span><span className="block text-[12px] text-stone-400">{c.detail}</span>
              </button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Answered on" required><input type="date" max={localToday()} className={controlInset} value={f.decidedOn} onChange={e => set({ decidedOn: e.target.value })} /></Field>
            <Field label="Who said it"><input className={controlInset} value={f.saidBy} onChange={e => set({ saidBy: e.target.value })} /></Field>
            {f.decision && !yes && (
              <Field label="What was wrong" required><SelectField inset value={f.reason} onChange={e => set({ reason: e.target.value })}><option value="">Choose…</option>{Object.entries(DIP_REASONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</SelectField></Field>
            )}
            <Field label="Note"><input className={controlInset} value={f.note} onChange={e => set({ note: e.target.value })} /></Field>
          </div>

          {yes && state && (
            <Section title="What is approved" desc="One approval for this colour on this fabric. The amounts of this lab dip become its approved formula.">
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  {needsShade && (
                    <Field label="Colour" required>
                      <SelectField inset value={f.shadeId} onChange={e => (e.target.value === CREATE_NEW ? setNewShade(true) : set({ shadeId: e.target.value }))}><option value="">Choose…</option>{shades.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}<option value={CREATE_NEW}>+ Add new colour…</option></SelectField>
                    </Field>
                  )}
                  <Field label="Fabric" required>
                    {state.itemId ? <p className="py-2 text-[13px] text-stone-100">{nameOf(state.itemId)}</p>
                      : <SelectField inset value={f.itemId} onChange={e => set({ itemId: e.target.value })}><option value="">Choose…</option>{fabrics.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}</SelectField>}
                  </Field>
                  <Field label="Liquor ratio for bulk, 1 to" hint="A machine's own ratio still wins on its batch"><input inputMode="decimal" className={controlInset} value={f.bulkRatio} onChange={e => set({ bulkRatio: e.target.value })} /></Field>
                </div>
                <Field label="Also good for" hint="Tick the rib, collar or cuff only if this colour was approved for them too">
                  <div className="space-y-1.5">
                    {offered.map(id => (
                      <label key={id} className="flex items-center gap-2 text-[13px] text-stone-300"><input type="checkbox" checked={covers.includes(id)} disabled={!!own(id)} onChange={() => toggle(id)} /> {nameOf(id)}{own(id) && <span className="text-stone-400">has its own approval, {own(id)}</span>}</label>
                    ))}
                    <SelectField inset aria-label="Add a fabric" value="" onChange={e => { if (e.target.value) setCovers(c => [...c, e.target.value]); }}>
                      <option value="">Add a fabric…</option>
                      {fabrics.filter(i => i.id !== f.itemId && !offered.includes(i.id) && !own(i.id)).map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                    </SelectField>
                  </div>
                </Field>
                {left.length > 0 && <p className="text-[12px] text-amber-400">This colour is also ordered on {left.map(o => o.name).join(", ")}. That colour keeps waiting until every fabric in it is approved.</p>}
              </div>
            </Section>
          )}
          {!state && !err && <p className={t.secondary}>Loading…</p>}
        </div>
      </Drawer>
      {newShade && partyId && <ShadesDrawer partyId={partyId} onClose={() => setNewShade(false)} onCreated={id => { setNewShade(false); setAgain(n => n + 1); set({ shadeId: id }); }} />}
    </>
  );
}
