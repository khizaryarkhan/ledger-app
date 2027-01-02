"use client";

/**
 * What the lab found, and the fabric it says this is: for a sample, or for goods already received. When goods came against a customer's
 * order and turn out to be another fabric, the lab also says where on that order they belong now.
 */

import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, ClipboardList, FlaskConical, Shirt, Tag } from "lucide-react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset, t } from "@/components/form-kit";
import { Card } from "@/components/samples/detail-parts";
import { TestResults } from "@/components/samples/test-results";
import { FibreRows, type FibreRow } from "@/components/customer-stock/fibre-rows";
import { MaterialDrawer } from "@/components/customer-stock/material-drawer";
import { TestHistory } from "@/components/samples/test-history";
import { askConfirm } from "@/lib/dialogs";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { BUILT_IN, parseFibres, type MaterialSpec } from "@/lib/dyeing/material-spec";
import { SAMPLE_TESTS, countFound, foundBefore, saveWords, testLabel, testsMissing } from "@/lib/dyeing/sample-request";
import { fibreMismatch, readFabricTest, resultTable } from "@/lib/dyeing/samples";
import type { LotTestState, TestRow } from "@/lib/dyeing/samples-server";

type Item = { id: string; name: string; status?: string; materialSpec?: MaterialSpec | null };
type Subject = { kind: "sample"; id: string; title: string; itemId: string | null; itemName: string | null; stated: string | null; asked?: string[] | null; /** "ISO, washed at 30 °C". */ how?: string; history: TestRow[] } | { kind: "lot"; id: string };
const OFF = "off";
/** What is found of the cloth itself. Everything else is a laboratory test. */
const CLOTH = [{ key: "composition", label: "Fibres" }, { key: "gsm", label: "GSM" }, { key: "width", label: "Width" }, { key: "construction", label: "Construction and yarn" }];
const link = "text-[12px] text-sky-400 hover:underline";

export function TestDrawer({ subject, onClose, onDone }: { subject: Subject; onClose: () => void; onDone: (message: string) => void }) {
  const [lot, setLot] = useState<LotTestState | null>(null);
  const [items, setItems] = useState<Item[]>([]);
  const [fibreList, setFibreList] = useState(BUILT_IN.fibre);
  const [fibres, setFibres] = useState<FibreRow[]>([{ fibre: "", pct: "" }]);
  const [f, setF] = useState({ testDate: localToday(), testedBy: "", method: "", gsm: "", width: "", widthForm: "open", construction: "", note: "", itemId: subject.kind === "sample" ? subject.itemId ?? "" : "", order: "" });
  const [measured, setMeasured] = useState<Record<string, string>>({});
  const asked = subject.kind === "sample" ? subject.asked ?? [] : [];
  const [shown, setShown] = useState<string[]>(SAMPLE_TESTS.filter(x => x.metrics.length && testsMissing(asked, subject.kind === "sample" ? subject.history.map(h => h.figures) : []).includes(x.label)).map(x => x.key));   // one already done is added only to do it again
  const [again, setAgain] = useState<string[]>([]);   // parts of the fabric itself opened although they are on record, or were not asked for
  const [refabric, setRefabric] = useState(false);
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
    const read = readFabricTest(body, fibreList, { unknown: subject.kind === "sample" && !now.id, earlier: history.length > 0 });
    if ("error" in read) return setErr(read.error);
    if (asksOrder && !f.order) return setErr("Say where these goods belong on the customer's order now.");
    if (doubt && !await askConfirm(`${doubt}\n\nSave the test with this fabric anyway?`)) return;
    setSaving(true); setErr(null);
    try {
      const url = subject.kind === "sample" ? `/api/customer-stock/samples/${subject.id}/tests` : `/api/customer-stock/fabric-tests/${subject.id}`;
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.id) throw new Error(d?.error || "Could not save the test");
      onDone(!d.fabric ? "Results saved. The fabric is not known yet." : d.changed && now.name ? `Test saved. The fabric is now ${d.fabric}, not ${now.name}.` : `Test saved: ${d.fabric}.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  const figure = (v: string) => (v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
  const typed = { fibres: tested, gsm: figure(f.gsm), width: figure(f.width), measured: Object.fromEntries(Object.entries(measured).flatMap(([k, v]) => { const n = figure(v); return n === null ? [] : [[k, n]]; })) };
  const earlier = history.map(h => h.figures), stillOpen = testsMissing(asked, [typed, ...earlier]), openBefore = testsMissing(asked, earlier);
  const count = countFound({ ...typed, construction: f.construction.trim() });
  async function leave() { if (!count || await askConfirm(`${count === 1 ? "1 result is" : `${count} results are`} not saved yet. Close without saving?`)) onClose(); }
  const total = fibres.reduce((a, r) => a + (figure(r.pct) ?? 0), 0), shares = fibres.some(r => r.pct.trim());
  /** After the first save only what is missing is asked for. What is on record is shown, and opened again only when it is tested again. */
  const later = history.length > 0, done = later ? resultTable(asked, history).filter(r => r.value && !r.left) : [];
  const asks = (key: string) => !later || again.includes(key) || (asked.includes(key) && !done.some(r => r.key === key));
  const isAgain = (key: string) => again.includes(key) || shown.includes(key), testAgain = (key: string) => (CLOTH.some(c => c.key === key) ? setAgain(a => [...a, key]) : setShown(k => [...k, key]));
  const cloth = CLOTH.some(c => asks(c.key)), more = later ? CLOTH.filter(c => !asks(c.key) && !done.some(r => r.key === c.key)) : [];
  const fabricOpen = !later || !now.id || refabric || changing || !!doubt;
  let step = 0; const number = (title: string) => `${++step}. ${title}`;
  const wants = (key: string) => asked.includes(key) && <span className="ml-1.5 font-normal text-sky-400">asked for</span>;
  /** Fabrics on the list that fit what was found, offered when the one chosen does not. */
  const better = doubt ? items.filter(i => i.status !== "Inactive" && i.id !== f.itemId && i.materialSpec?.fibres?.length && !fibreMismatch(tested, i.materialSpec.fibres)).slice(0, 3) : [];

  return (
    <>
      <Drawer title={subject.kind === "sample" ? `Test ${subject.title}` : `Test lot ${lot?.lotNo ?? ""}`} size="xl" onClose={leave}
        subtitle={now.name ? `Recorded as ${now.name}` : subject.kind === "sample" && subject.stated ? `Their paper says "${subject.stated}"` : "The fabric is not known yet"}
        footer={<DrawerFooter saving={saving} onClose={leave} onSave={save} saveLabel={saveWords(count, asked.length, stillOpen.length)} saveDisabled={!!lotId && !lot} err={err} />}>
        <div className="space-y-5">
          {asked.length > 0 && (
            <div className="space-y-2">
              <p className={t.heading}>{stillOpen.length ? `${stillOpen.length} of ${asked.length} tests still to do` : "Every test the customer asked for is filled in"}</p>
              <ul aria-label="Tests the customer asked for" className="flex flex-wrap gap-2 text-[12px]">
                {asked.map(testLabel).filter(label => openBefore.includes(label)).map(label => stillOpen.includes(label)
                  ? <li key={label} className="rounded-md px-2 py-1 ring-1 ring-stone-700 text-amber-400">{label}: to do</li>
                  : <li key={label} className="inline-flex items-center gap-1 rounded-md px-2 py-1 ring-1 ring-stone-700 text-emerald-400"><CheckCircle2 size={12} aria-hidden /> {label}: filled in</li>)}
              </ul>
              <p className={t.secondary}>Save what you have now and come back for the rest. Each save keeps its own day and tester.</p>
            </div>
          )}

          {done.length > 0 && (
            <Card icon={CheckCircle2} title="Already done" desc="Saved before. You do not need to enter these again.">
              <ul className="divide-y divide-stone-800 text-[13px]">
                {done.map(r => (
                  <li key={r.key} className="flex flex-wrap items-baseline gap-x-4 gap-y-0.5 py-2 first:pt-0 last:pb-0">
                    <span className="w-full shrink-0 text-stone-400 sm:w-40">{r.label}</span>
                    <span className="min-w-0 flex-1 font-semibold text-stone-100">{r.value}<span className="ml-2 whitespace-nowrap text-[12px] font-normal text-stone-400">{r.by.map(b => [b.testedBy, formatDateShort(b.testDate)].filter(Boolean).join(", ")).join("; ")}</span></span>
                    {isAgain(r.key) ? <span className="text-[12px] text-stone-400">Testing again below</span> : <button type="button" aria-label={`Test ${r.label} again`} className={link} onClick={() => testAgain(r.key)}>Test again</button>}
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {cloth && <Card icon={Shirt} title={number("The fabric itself")} desc={later ? undefined : "Weigh it, measure it, and find its fibres."}>
            {asks("composition") && <div>
              <p className="mb-1.5 text-[12px] font-medium text-stone-300">Fibres{wants("composition")}</p>
              <FibreRows rows={fibres} list={fibreList} onChange={setFibres} />
              {shares && <p className={`mt-1.5 text-[12px] tabular-nums ${Math.abs(total - 100) < 0.05 ? "text-emerald-400" : "text-amber-400"}`}>Total {fmt.qty(total)}%{Math.abs(total - 100) < 0.05 ? "" : ", it must come to 100%"}</p>}
            </div>}
            {["gsm", "width", "construction"].some(asks) && <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {asks("gsm") && <Field label={<>GSM{wants("gsm")}</>} hint="Grams per square metre"><input inputMode="decimal" className={controlInset} value={f.gsm} onChange={e => set({ gsm: e.target.value })} /></Field>}
              {asks("width") && <Field label={<>Width in inches{wants("width")}</>}>
                <div className="flex gap-1.5">
                  <input inputMode="decimal" className={`${controlInset} min-w-0 flex-1`} value={f.width} onChange={e => set({ width: e.target.value })} />
                  <div className="w-24 shrink-0"><SelectField inset aria-label="Tube or open" value={f.widthForm} onChange={e => set({ widthForm: e.target.value })}><option value="open">Open</option><option value="tube">Tube</option></SelectField></div>
                </div>
              </Field>}
              {asks("construction") && <Field label="Construction and yarn" hint="Single jersey, 30/1 combed"><input className={controlInset} value={f.construction} onChange={e => set({ construction: e.target.value })} /></Field>}
            </div>}
          </Card>}

          <Card icon={FlaskConical} title={number("Test results")} desc={[subject.kind === "sample" && subject.how && `Test to ${subject.how}.`, "For grades, 5 is the best and 1 the worst. Light goes up to 8."].filter(Boolean).join(" ")}>
            <TestResults shown={shown} asked={asked} before={foundBefore(earlier)} values={measured} onValues={setMeasured} onShown={setShown} />
            {more.length > 0 && <p className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-stone-400">Not recorded yet, if you need it: {more.map(c => <button key={c.key} type="button" className={link} onClick={() => testAgain(c.key)}>+ {c.label}</button>)}</p>}
          </Card>

          {!fabricOpen ? (
            <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-1 text-[13px] text-stone-300">Fabric: {now.name}{!locked && <button type="button" className={link} onClick={() => setRefabric(true)}>It is another fabric</button>}</p>
          ) : <Card icon={Tag} title={number("Which fabric is it?")} desc={now.name ? "Change it only if the test shows it is another fabric." : "Choose the fabric the test shows, or leave it until you are sure."}>
            <Field label="Fabric" required={!!now.id || subject.kind === "lot"} hint={locked ? `It cannot be changed because ${lot!.fixed}. The test is still recorded.` : <button type="button" className={link} onClick={() => setCreating(true)}>Not in the list: create it from this test</button>}>
              <SelectField inset value={f.itemId} disabled={locked} onChange={e => set({ itemId: e.target.value, order: "" })}>
                <option value="">{now.id || subject.kind === "lot" ? "Choose…" : "Not known yet"}</option>
                {(choices as Item[]).filter(i => i.status !== "Inactive" || i.id === now.id).map(i => <option key={i.id} value={i.id}>{i.name}{i.id === now.id ? " (as recorded)" : ""}</option>)}
              </SelectField>
            </Field>
            {doubt && (
              <div role="alert" className="space-y-2 rounded-md px-3 py-2 text-[13px] text-amber-400 ring-1 ring-amber-500">
                <p className="flex items-start gap-2"><AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden /> {doubt}</p>
                {!locked && better.length > 0 && <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-stone-200">Fits what you found: {better.map(i => <button key={i.id} type="button" className="text-sky-400 hover:underline" onClick={() => set({ itemId: i.id, order: "" })}>{i.name}</button>)}</p>}
              </div>
            )}
            {!doubt && tested.length > 0 && !!chosen?.materialSpec?.fibres?.length && <p className="flex items-center gap-1.5 text-[13px] text-emerald-400"><CheckCircle2 size={14} aria-hidden /> The fibres you found fit this fabric.</p>}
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
          </Card>}

          <Card icon={ClipboardList} title={number("About this test")}>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <Field label="Tested on" required><input type="date" className={controlInset} value={f.testDate} onChange={e => set({ testDate: e.target.value })} /></Field>
              <Field label="Tested by"><input className={controlInset} value={f.testedBy} onChange={e => set({ testedBy: e.target.value })} /></Field>
              {asks("composition") && <Field label="How the fibres were found" hint="Burn test, chemical test"><input className={controlInset} value={f.method} onChange={e => set({ method: e.target.value })} /></Field>}
            </div>
            <Field label="Note"><input className={controlInset} value={f.note} onChange={e => set({ note: e.target.value })} /></Field>
          </Card>

          {later && (
            <details className="px-1 text-[13px]">
              <summary className="cursor-pointer text-sky-400 hover:underline">{history.length === 1 ? "Saved once: see it in full" : `Saved ${history.length} times: see each one`}</summary>
              <div className="mt-2"><TestHistory tests={history} /></div>
            </details>
          )}
        </div>
      </Drawer>
      {creating && <MaterialDrawer picking tested={fibres.filter(r => r.fibre)} onClose={() => setCreating(false)} onSaved={async id => { setCreating(false); await loadItems(); if (id) set({ itemId: id, order: "" }); }} />}
    </>
  );
}
