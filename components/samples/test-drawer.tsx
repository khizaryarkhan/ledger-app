"use client";

/**
 * What the lab found, and the fabric it says this is: for a sample, or for goods already received. When goods came against a customer's
 * order and turn out to be another fabric, the lab also says where on that order they belong now.
 */

import { useEffect, useMemo, useState } from "react";
import { Drawer, DrawerFooter, Field, Section, SelectField, controlInset, t } from "@/components/form-kit";
import { FibreRows, type FibreRow } from "@/components/customer-stock/fibre-rows";
import { MaterialDrawer } from "@/components/customer-stock/material-drawer";
import { TestHistory } from "@/components/samples/test-history";
import { askConfirm } from "@/lib/dialogs";
import { fmt, localToday } from "@/lib/format";
import { BUILT_IN, parseFibres, type MaterialSpec } from "@/lib/dyeing/material-spec";
import { SAMPLE_METRICS, metricsOf, testLabel, type Metric } from "@/lib/dyeing/sample-request";
import { fibreMismatch, readFabricTest } from "@/lib/dyeing/samples";
import type { LotTestState, TestRow } from "@/lib/dyeing/samples-server";

type Item = { id: string; name: string; status?: string; materialSpec?: MaterialSpec | null };
type Subject = { kind: "sample"; id: string; title: string; itemId: string | null; itemName: string | null; stated: string | null; asked?: string[] | null; history: TestRow[] } | { kind: "lot"; id: string };
const OFF = "off";
const link = "text-[12px] text-sky-400 hover:underline";

export function TestDrawer({ subject, onClose, onDone }: { subject: Subject; onClose: () => void; onDone: (message: string) => void }) {
  const [lot, setLot] = useState<LotTestState | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [fibreList, setFibreList] = useState(BUILT_IN.fibre);
  const [fibres, setFibres] = useState<FibreRow[]>([{ fibre: "", pct: "" }]);
  const [f, setF] = useState({ testDate: localToday(), testedBy: "", method: "", gsm: "", width: "", widthForm: "open", construction: "", note: "", itemId: subject.kind === "sample" ? subject.itemId ?? "" : "", order: "" });
  const [measured, setMeasured] = useState<Record<string, string>>({});
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }));
  const lotId = subject.kind === "lot" ? subject.id : null;

  const loadItems = () => fetch("/api/inventory/items?customerMaterial=only").then(r => (r.ok ? r.json() : Promise.reject())).then(d => setItems(Array.isArray(d) ? d : [])).catch(() => setErr("Could not load fabrics."));
  useEffect(() => {
    loadItems();
    fetch("/api/inventory/materials").then(r => (r.ok ? r.json() : Promise.reject())).then(d => { if (d?.lists?.fibre) setFibreList(d.lists.fibre); }).catch(() => {});   // the built-in list still works
  }, []);
  useEffect(() => {
    if (!lotId) return;
    let live = true;
    fetch(`/api/customer-stock/fabric-tests/${lotId}`).then(async r => { const d = await r.json().catch(() => null); if (!r.ok) throw new Error(d?.error || "Could not load these goods."); return d as LotTestState; })
      .then(d => { if (live) { setLot(d); setF(x => ({ ...x, itemId: d.itemId })); } }).catch(e => { if (live) setErr(e.message); });
    return () => { live = false; };
  }, [lotId]);

  const now = subject.kind === "sample" ? { id: subject.itemId, name: subject.itemName } : { id: lot?.itemId ?? null, name: lot?.itemName ?? null };
  const history = subject.kind === "sample" ? subject.history : lot?.history ?? [];
  /** What the goods are recorded as is always offered, even when that fabric is not on the customer list or is switched off. */
  const choices = now.id && !items.some(i => i.id === now.id) ? [{ id: now.id, name: now.name ?? "" }, ...items] : items;
  const chosen = items.find(i => i.id === f.itemId);
  const changing = !!now.id && !!f.itemId && f.itemId !== now.id;
  const locked = !!lot?.fixed;
  const lines = lot?.orderLines.filter(l => l.itemId === f.itemId) ?? [];
  const asksOrder = changing && !!lot?.order;
  const tested = useMemo(() => { const p = parseFibres(fibres, fibreList); return "fibres" in p ? p.fibres : []; }, [fibres, fibreList]);
  const doubt = fibreMismatch(tested, chosen?.materialSpec?.fibres);

  async function save() {
    const body = { ...f, fibres, measured, ...(asksOrder ? (f.order === OFF ? { offOrder: true } : { orderLineId: f.order }) : {}) };
    const read = readFabricTest(body, fibreList);
    if ("error" in read) return setErr(read.error);
    if (asksOrder && !f.order) return setErr("Say where these goods belong on the customer's order now.");
    if (doubt && !await askConfirm(`${doubt}\n\nSave the test with this fabric anyway?`)) return;
    setSaving(true); setErr(null);
    try {
      const url = subject.kind === "sample" ? `/api/customer-stock/samples/${subject.id}/tests` : `/api/customer-stock/fabric-tests/${subject.id}`;
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.id) throw new Error(d?.error || "Could not save the test");
      onDone(d.changed && now.name ? `Test saved. The fabric is now ${d.fabric}, not ${now.name}.` : `Test saved: ${d.fabric}.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  // What the customer asked for is in front; the rest is there when the lab measured more.
  const asked = subject.kind === "sample" ? subject.asked ?? [] : [], wanted = metricsOf(asked), more = SAMPLE_METRICS.filter(m => !wanted.includes(m));
  const figures = (ms: Metric[]) => <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">{ms.map(m => <Field key={m.key} label={m.label}><input inputMode="decimal" className={controlInset} value={measured[m.key] ?? ""} onChange={e => setMeasured(x => ({ ...x, [m.key]: e.target.value }))} /></Field>)}</div>;

  return (
    <>
      <Drawer title={subject.kind === "sample" ? `Test ${subject.title}` : `Test lot ${lot?.lotNo ?? ""}`} size="xl" onClose={onClose}
        subtitle={now.name ? `Recorded as ${now.name}` : subject.kind === "sample" && subject.stated ? `Their paper says "${subject.stated}"` : "The fabric is not known yet"}
        footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save test" saveDisabled={!!lotId && !lot} err={err} />}>
        <div className="space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <Field label="Tested on" required><input type="date" className={controlInset} value={f.testDate} onChange={e => set({ testDate: e.target.value })} /></Field>
            <Field label="Tested by"><input className={controlInset} value={f.testedBy} onChange={e => set({ testedBy: e.target.value })} /></Field>
            <Field label="Method" hint="For example burn test"><input className={controlInset} value={f.method} onChange={e => set({ method: e.target.value })} /></Field>
          </div>

          <Section title="What the test found" desc="Fill in what was measured. Percentages for every fibre, or for none.">
            <div className="space-y-4">
              <FibreRows rows={fibres} list={fibreList} onChange={setFibres} />
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                <Field label="GSM"><input inputMode="decimal" className={controlInset} value={f.gsm} onChange={e => set({ gsm: e.target.value })} /></Field>
                <Field label="Width (inches)">
                  <div className="flex gap-1.5">
                    <input inputMode="decimal" className={`${controlInset} min-w-0 flex-1`} value={f.width} onChange={e => set({ width: e.target.value })} />
                    <div className="w-24 shrink-0"><SelectField inset aria-label="Tube or open" value={f.widthForm} onChange={e => set({ widthForm: e.target.value })}><option value="open">Open</option><option value="tube">Tube</option></SelectField></div>
                  </div>
                </Field>
                <Field label="Construction and yarn" hint="For example single jersey, 30/1 combed"><input className={controlInset} value={f.construction} onChange={e => set({ construction: e.target.value })} /></Field>
              </div>
              {asked.length > 0 && <p className={t.secondary}>The customer asked for: {asked.map(testLabel).join(", ")}.</p>}
              {wanted.length > 0 && figures(wanted)}
              {more.length > 0 && <details><summary className={`${link} cursor-pointer`}>{wanted.length ? "Other results" : "Shrinkage, fastness and other results"}</summary><div className="mt-3">{figures(more)}</div></details>}
            </div>
          </Section>

          <Section title="So the fabric is">
            <div className="space-y-3">
              <Field label="Fabric" required hint={locked ? `It cannot be changed because ${lot!.fixed}. The test is still recorded.` : <button type="button" className={link} onClick={() => setCreating(true)}>Not in the list: create it from this test</button>}>
                <SelectField inset value={f.itemId} disabled={locked} onChange={e => set({ itemId: e.target.value, order: "" })}>
                  <option value="">Choose…</option>
                  {(choices as Item[]).filter(i => i.status !== "Inactive" || i.id === now.id).map(i => <option key={i.id} value={i.id}>{i.name}{i.id === now.id ? " (as recorded)" : ""}</option>)}
                </SelectField>
              </Field>
              {doubt && <p className="text-[12px] text-amber-400">{doubt}</p>}
              {changing && <p className={t.secondary}>This changes the fabric from {now.name}. What it was received as stays on record.</p>}
              {asksOrder && (
                <Field label={`Order ${lot!.order!.orderNo} was for ${now.name}`} required hint={lines.length ? undefined : "No open order of this customer asks for this fabric in this colour"}>
                  <SelectField inset value={f.order} onChange={e => set({ order: e.target.value })}>
                    <option value="">Where do they belong now?</option>
                    {lines.map(l => <option key={l.id} value={l.id}>Order {l.customerRef ?? l.orderNo}, {fmt.weight(l.toCome)} kg to come</option>)}
                    <option value={OFF}>Take them off the order</option>
                  </SelectField>
                </Field>
              )}
              <Field label="Note"><input className={controlInset} value={f.note} onChange={e => set({ note: e.target.value })} /></Field>
            </div>
          </Section>

          {history.length > 0 && <Section title="Earlier tests"><TestHistory tests={history} /></Section>}
        </div>
      </Drawer>
      {creating && <MaterialDrawer picking tested={fibres.filter(r => r.fibre)} onClose={() => setCreating(false)} onSaved={async id => { setCreating(false); await loadItems(); if (id) set({ itemId: id, order: "" }); }} />}
    </>
  );
}
