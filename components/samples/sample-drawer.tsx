"use client";

/**
 * Receive a sample, or correct one that is still open. A sample is never stock: it is here to get an answer. Only the customer, the request
 * type and the colour (or the tests) are needed; everything else is what the lab would otherwise ring the customer to ask.
 */

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Printer } from "lucide-react";
import { Button } from "@/components/ui";
import { Drawer, DrawerFooter, Field, Section, SelectField, controlInset, t } from "@/components/form-kit";
import { SwatchFile, type SwatchPick } from "@/components/colour-memory/swatch-file";
import { CREATE_NEW } from "@/components/create-new";
import { CustomerField, withCustomer } from "@/components/customer-field";
import { MaterialDrawer } from "@/components/customer-stock/material-drawer";
import { ShadesDrawer } from "@/components/customer-stock/shades-drawer";
import { uploadSamplePhoto } from "@/components/customer-stock/gate-pass-photo";
import { OneOf, Several, Tick, ToleranceField } from "@/components/samples/sample-fields";
import { useJob } from "@/components/use-job";
import { tell } from "@/lib/dialogs";
import { formatDateShort, localToday } from "@/lib/format";
import { FINISHES, PROCESSES } from "@/lib/dyeing/receiving";
import { END_USES, INCOMING, MAX_OPTIONS, SAMPLE_KINDS, SAMPLE_TESTS, WASH_TEMPS, type SampleKind, type SampleStart } from "@/lib/dyeing/sample-request";
import { ReadingNote } from "@/components/colour-memory/reading-note";
import { suggestFrom } from "@/lib/dyeing/colour-reading";
import { readSample, weightProblem } from "@/lib/dyeing/samples";
import { LIGHT_SOURCES } from "@/lib/dyeing/shades";
import type { SampleRow } from "@/lib/dyeing/samples-server";

type Named = { id: string; name: string };
type ShadeOption = Named & { colour?: string | null; lightSource?: string | null; lightSource2?: string | null };
const link = "text-[12px] text-sky-400 hover:underline";
const list = async <T,>(url: string): Promise<T[]> => { const r = await fetch(url), d = await r.json().catch(() => null); if (!r.ok || !Array.isArray(d)) throw new Error(); return d; };
const same = (xs: readonly string[]) => xs.map(value => ({ value, label: value }));
const say = (v: number | string | null | undefined) => (v === null || v === undefined ? "" : String(v));

/** A cutting the lab takes from bulk fabric that is already here. */
export type Cutting = { partyId: string; shadeId: string; itemId: string };

export function SampleDrawer({ sample, cutting, top, onClose, onDone }: { sample?: SampleRow; cutting?: Cutting | null; top?: ReactNode; onClose: () => void; onDone: (message: string, id: string) => void }) {
  const { may } = useJob();
  const [f, setF] = useState({
    partyId: sample?.partyId ?? cutting?.partyId ?? "", receivedDate: sample?.receivedDate ?? localToday(), kind: (sample?.kind ?? "dip") as SampleKind, repeatOfId: sample?.repeatOfId ?? "",
    hasFabric: sample?.hasFabric ?? true, shadeId: sample?.shadeId ?? cutting?.shadeId ?? "", colour: sample?.colourText ?? "", statedFabric: sample?.statedFabric ?? "", itemId: sample?.itemId ?? cutting?.itemId ?? "",
    grams: say(sample?.grams), size: sample?.size ?? "", incomingState: sample?.incomingState ?? "", processes: sample?.processes ?? [], finishes: sample?.finishes ?? [],
    hasStandard: sample?.hasStandard ?? false, standardPlace: sample?.standardPlace ?? "", returnSwatch: sample?.returnSwatch ?? false, returnFabric: sample?.returnFabric ?? false,
    light1: sample?.light1 ?? "", light2: sample?.light2 ?? "", optionsWanted: say(sample?.optionsWanted), tolerance: say(sample?.tolerance),
    brand: sample?.brand ?? "", customerRef: sample?.customerRef ?? "", orderRef: sample?.orderRef ?? "", styleNo: sample?.styleNo ?? "", season: sample?.season ?? "", endUse: sample?.endUse ?? "", contact: sample?.contact ?? "",
    tests: sample?.askedTests ?? [], testStandard: sample?.testStandard ?? "", washTemp: say(sample?.washTemp),
    neededBy: sample?.neededBy ?? "", rush: sample?.rush ?? false, note: sample?.note ?? (cutting ? "Cutting from the bulk fabric" : ""),
  });
  const [parties, setParties] = useState<Named[]>([]);
  const [items, setItems] = useState<Named[]>([]);
  const [shades, setShades] = useState<ShadeOption[]>([]);
  const [start, setStart] = useState<SampleStart | null>(null);
  const [filledFrom, setFilledFrom] = useState<string | null>(null);   // the sample last time's choices came from
  const typed = useRef(!!sample);                                      // somebody chose the lights, options or standard here: never overwritten
  const [qtx, setQtx] = useState(false);
  const [pick, setPick] = useState<SwatchPick | null>(null);
  const [photo, setPhoto] = useState<File | null>(null);
  const [adding, setAdding] = useState<"shade" | "fabric" | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => { setErr(null); setF(x => ({ ...x, ...p })); };
  /** A choice that would otherwise be filled in from last time. */
  const setOwn = (p: Partial<typeof f>) => { typed.current = true; setFilledFrom(null); set(p); };
  const text = (key: "colour" | "statedFabric" | "size" | "standardPlace" | "brand" | "customerRef" | "orderRef" | "styleNo" | "season" | "contact" | "note", more: object = {}) =>
    <input className={controlInset} value={f[key]} onChange={e => set({ [key]: e.target.value })} {...more} />;

  const loadItems = () => list<Named & { status?: string }>("/api/inventory/items?customerMaterial=only").then(d => setItems(d.filter(x => x.status !== "Inactive" || x.id === sample?.itemId))).catch(() => setErr("Could not load fabrics."));
  useEffect(() => {
    list<Named>("/api/customers").then(d => setParties([...d].sort((a, b) => a.name.localeCompare(b.name)))).catch(() => setErr("Could not load customers."));
    loadItems();
  }, [sample?.itemId]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true;
    if (!f.partyId) { setShades([]); return; }
    list<ShadeOption>(`/api/customer-stock/shades?partyId=${f.partyId}`).then(d => { if (live) setShades(d); }).catch(() => { if (live) setErr("Could not load the customer's colours."); });
    return () => { live = false; };
  }, [f.partyId, again]);
  useEffect(() => {
    let live = true;
    setStart(null);
    if (!f.partyId) return;
    fetch(`/api/customer-stock/samples/start?partyId=${f.partyId}`).then(r => (r.ok ? r.json() : null)).catch(() => null).then((d: SampleStart | null) => {
      if (!live || !d) return;   // the form works without it
      setStart(d);
      if (typed.current) return;
      const last = d.defaults;
      setFilledFrom(last?.sampleNo ?? null);
      setF(x => ({ ...x, light1: last?.light1 ?? "", light2: last?.light2 ?? "", optionsWanted: say(last?.optionsWanted), tolerance: say(last?.tolerance), testStandard: last?.testStandard ?? "", washTemp: say(last?.washTemp) }));
    });
    return () => { live = false; };
  }, [f.partyId]);

  const enough = f.hasStandard || qtx || !!f.repeatOfId;   // something else already says which colour
  const testing = f.kind === "test", hasFabric = testing || f.hasFabric, tested = !!sample?.tests;
  function chooseShade(shadeId: string, added?: ShadeOption) {
    const s = added ?? shades.find(x => x.id === shadeId);
    set({ shadeId, ...(s?.lightSource && !f.light1 ? { light1: s.lightSource, light2: s.lightSource2 ?? "" } : {}) });
  }
  function chooseRepeat(id: string) {
    const e = start?.earlier.find(x => x.id === id);
    if (!e) return set({ repeatOfId: "" });
    set({ repeatOfId: id, shadeId: e.shadeId ?? "", colour: e.colourText ?? "", ...(tested ? {} : { itemId: e.itemId ?? "", statedFabric: e.statedFabric ?? "" }),
      brand: f.brand || (e.brand ?? ""), endUse: f.endUse || (e.endUse ?? ""), processes: f.processes.length ? f.processes : e.processes ?? [], finishes: f.finishes.length ? f.finishes : e.finishes ?? [] });
  }

  async function save(tag = false) {
    if (!f.partyId) return setErr("Choose the customer.");
    if (qtx && !testing && !pick) return setErr("Choose the QTX file, or untick it.");
    const reading = pick && qtx && !testing ? { text: pick.text, reading: pick.at, fileName: pick.fileName } : null;
    const read = readSample({ ...f, hasReading: !!reading || !!sample?.swatchReading });
    if ("error" in read) return setErr(read.error);
    const light = weightProblem(read.sample, sample);
    if (light) return setErr(light);
    // Opened by the press itself, or the browser would block it; it waits for the number.
    const paper = tag ? window.open("", "_blank") : null;
    setSaving(true); setErr(null);
    try {
      const res = await fetch(sample ? `/api/customer-stock/samples/${sample.id}` : "/api/customer-stock/samples", { method: sample ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...f, qtx: reading }) });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.id) throw new Error(d?.error || "Could not save the sample");
      const no = sample?.sampleNo ?? d.sampleNo;
      if (paper) paper.location.href = `/print/sample-tag/${d.id}`;
      else if (tag) void tell(`${no} was saved. The browser blocked the tag: open the sample and press Print tag.`);
      // The sample is saved: a photo that fails is said, never a reason to enter it again.
      if (photo) await uploadSamplePhoto(d.id, photo).catch(e => tell(`${no} was saved, but the photo was not: ${e.message}. Add it from the sample.`));
      onDone(sample ? `${no} saved.` : `${no} recorded. It is on the lab's list.`, d.id);
    } catch (e: any) { paper?.close(); setErr(e.message); } finally { setSaving(false); }
  }

  const lights = (value: string, blank: string, onChange: (v: string) => void, label: string, skip?: string) => (
    <SelectField inset aria-label={label} value={value} onChange={e => onChange(e.target.value)}><option value="">{blank}</option>{LIGHT_SOURCES.filter(l => l.value !== skip).map(l => <option key={l.value} value={l.value}>{l.label}</option>)}</SelectField>
  );
  const tests = (
    <div className="space-y-3">
      <Field label="Tests wanted" required={testing}><Several label="Tests wanted" options={SAMPLE_TESTS.map(x => ({ value: x.key, label: x.label }))} value={f.tests} onChange={v => set({ tests: v })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Test standard" hint="For example ISO, AATCC, or the buyer's own"><input className={controlInset} value={f.testStandard} onChange={e => setOwn({ testStandard: e.target.value })} /></Field>
        <Field label="Washed at"><SelectField inset value={f.washTemp} onChange={e => setOwn({ washTemp: e.target.value })}><option value="">Not stated</option>{WASH_TEMPS.map(w => <option key={w} value={w}>{w} °C</option>)}</SelectField></Field>
      </div>
      {start && start.limits.length > 0 && <p className={t.secondary}>This customer always needs: {start.limits.join(", ")}.</p>}
    </div>
  );
  const order = [f.brand, f.orderRef, f.styleNo, f.season, f.contact].filter(Boolean).length;

  return (
    <>
      <Drawer title={sample ? `Edit ${sample.sampleNo}` : "Receive a sample"} size="xl" onClose={onClose}
        subtitle="A small piece to be tested and matched. It is never counted as the customer's stock."
        footer={<DrawerFooter saving={saving} onClose={onClose} onSave={() => save()} saveLabel={sample ? "Save changes" : "Record sample"} err={err}
          extra={!sample ? <Button variant="secondary" icon={Printer} disabled={saving} onClick={() => save(true)}>Record and print tag</Button> : undefined} />}>
        <div className="space-y-6">
          {top}
          <div className="grid grid-cols-2 gap-3">
            <CustomerField required parties={parties} value={f.partyId} disabled={!!sample} onChange={partyId => set({ partyId, shadeId: "", repeatOfId: "" })} onAdded={p => setParties(ps => withCustomer(ps, p))} />
            <Field label="Received on" required><input type="date" className={controlInset} value={f.receivedDate} onChange={e => set({ receivedDate: e.target.value })} /></Field>
          </div>
          <Field label="Request type" required><OneOf label="Request type" options={SAMPLE_KINDS} value={f.kind} onChange={kind => set({ kind, ...(kind === "repeat" ? {} : { repeatOfId: "" }) })} /></Field>
          {f.kind === "repeat" && (
            <Field label="Repeat of" hint={f.partyId ? start && !start.earlier.some(e => e.id !== sample?.id) ? "No earlier sample of this customer is on record" : "Fills in the colour and fabric" : "Choose the customer first"}>
              <SelectField inset value={f.repeatOfId} disabled={!start?.earlier.length} onChange={e => chooseRepeat(e.target.value)}>
                <option value="">Not on record</option>{start?.earlier.filter(e => e.id !== sample?.id).map(e => <option key={e.id} value={e.id}>{e.sampleNo} · {e.colour} · {formatDateShort(e.receivedDate)}</option>)}
              </SelectField>
            </Field>
          )}

          {!testing && (
            <Section title="Colour wanted">
              <div className="space-y-3">
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  <Tick checked={f.hasStandard} onChange={v => set({ hasStandard: v })}>A colour swatch came with it</Tick>
                  <Tick checked={qtx} onChange={v => { setQtx(v); setPick(null); }}>{sample?.swatchReading ? "Replace the colour file (QTX)" : "A colour file came with it (QTX)"}</Tick>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Colour" hint={f.partyId ? undefined : "Choose the customer first"}>
                    <SelectField inset value={f.shadeId} disabled={!f.partyId} onChange={e => (e.target.value === CREATE_NEW ? setAdding("shade") : chooseShade(e.target.value))}><option value="">Not on the list yet</option>{shades.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}{f.partyId && may("shade") && <option value={CREATE_NEW}>+ Add new colour…</option>}</SelectField>
                  </Field>
                  {!f.shadeId && <Field label="Colour reference" required={!enough} hint={enough ? "If there is one: Pantone number, or the number on the swatch" : "Pantone number, or the number on the swatch"}>{text("colour")}</Field>}
                  <Field label="Judge under" hint={filledFrom ? `As on ${filledFrom}. Change it if they asked for another` : "The light the buyer checks the colour in"}>{lights(f.light1, "Not stated", v => setOwn({ light1: v, ...(v ? {} : { light2: "" }) }), "First light")}</Field>
                  <Field label="Then under">{lights(f.light2, "No second light", v => setOwn({ light2: v }), "Second light", f.light1 || undefined)}</Field>
                  <Field label="Options wanted" hint="How many lab dips to choose from"><SelectField inset value={f.optionsWanted} onChange={e => setOwn({ optionsWanted: e.target.value })}><option value="">Not stated</option>{Array.from({ length: MAX_OPTIONS }, (_, i) => i + 1).map(n => <option key={n} value={n}>{n}{n > 1 ? ` (A to ${"ABCDEF"[n - 1]})` : ""}</option>)}</SelectField></Field>
                  <ToleranceField value={f.tolerance} onChange={tolerance => setOwn({ tolerance })} />
                </div>
                {qtx && <SwatchFile onPick={p => { setErr(null); setPick(p); }} hint="Exported from the spectrophotometer, or sent by the buyer" />}
                {qtx && pick && <ReadingNote text={pick.text} read={{ ...pick.swatch, ...suggestFrom(pick.swatch) }} wanted={shades.find(x => x.id === f.shadeId)} />}
                {f.hasStandard && <div className="grid grid-cols-2 gap-3 items-end"><Field label="Where the swatch is kept">{text("standardPlace")}</Field><div className="pb-2"><Tick checked={f.returnSwatch} onChange={v => set({ returnSwatch: v })}>Return the swatch to the customer</Tick></div></div>}
              </div>
            </Section>
          )}

          <Section title="Fabric">
            {!testing && <div className="mb-3"><Tick checked={f.hasFabric} disabled={tested} onChange={v => set({ hasFabric: v })}>A piece of fabric came with it</Tick></div>}
            <div className="space-y-3">
              {hasFabric && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Fabric" hint={tested ? "Tested. Record a new test to change it" : "Leave it if you are not sure: the lab tests it"}>
                    <SelectField inset value={f.itemId} disabled={tested} onChange={e => (e.target.value === CREATE_NEW ? setAdding("fabric") : set({ itemId: e.target.value }))}><option value="">Not known yet</option>{items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}{may("material") && <option value={CREATE_NEW}>+ Add new fabric or trim…</option>}</SelectField>
                  </Field>
                  <Field label="What the customer says it is" hint="Composition, GSM or yarn from their paper">{text("statedFabric")}</Field>
                  <Field label="State it came in"><SelectField inset value={f.incomingState} onChange={e => set({ incomingState: e.target.value })}><option value="">Not known</option>{INCOMING.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}</SelectField></Field>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Weight (grams)" required={!sample || sample.grams != null}><input inputMode="decimal" className={controlInset} value={f.grams} onChange={e => set({ grams: e.target.value })} /></Field>
                    <Field label="Size">{text("size", { placeholder: "30 x 30 cm" })}</Field>
                  </div>
                </div>
              )}
              <Field label="What the goods are for" hint="It decides how fast the colour must hold"><SelectField inset value={f.endUse} onChange={e => set({ endUse: e.target.value })}><option value="">Not stated</option>{END_USES.map(x => <option key={x.value} value={x.value}>{x.label}</option>)}</SelectField></Field>
              {!testing && <Field label="Dye method asked for" hint="Leave empty when the lab decides"><Several label="Dye method asked for" options={same(PROCESSES)} value={f.processes} onChange={v => set({ processes: v })} /></Field>}
              <Field label="Finish asked for"><Several label="Finish asked for" options={same(FINISHES)} value={f.finishes} onChange={v => set({ finishes: v })} /></Field>
              {hasFabric && <Tick checked={f.returnFabric} onChange={v => set({ returnFabric: v })}>Return what is left of the fabric</Tick>}
            </div>
          </Section>

          {testing ? <Section title="Tests">{tests}</Section> : (
            <details open={!!sample?.askedTests?.length}><summary className={`${link} cursor-pointer`}>Tests and requirements{f.tests.length ? ` (${f.tests.length} asked for)` : ""}</summary><div className="mt-3">{tests}</div></details>
          )}

          <Section title="Dates">
            <div className="grid grid-cols-2 gap-3 items-end">
              <Field label="Needed by"><input type="date" className={controlInset} value={f.neededBy} onChange={e => set({ neededBy: e.target.value })} /></Field>
              <div className="pb-2"><Tick checked={f.rush} onChange={v => set({ rush: v })}>Rush: put it at the top of the lab&apos;s list</Tick></div>
            </div>
          </Section>

          <details open={!!sample && order > 0}><summary className={`${link} cursor-pointer`}>Buyer, order and contact{order ? ` (${order} filled in)` : ""}</summary>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <Field label="Buyer or brand" hint="Whose goods they become">{text("brand", { list: "sample-brands" })}<datalist id="sample-brands">{start?.brands.map(b => <option key={b} value={b} />)}</datalist></Field>
              <Field label="Season" hint="For example Summer 27">{text("season")}</Field>
              <Field label="Customer's order no.">{text("orderRef")}</Field>
              <Field label="Style no.">{text("styleNo")}</Field>
              <Field label="Who to ask at the customer" className="col-span-2" hint="Name, phone or email">{text("contact")}</Field>
            </div>
          </details>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Customer's sample no.">{text("customerRef")}</Field>
            <Field label={sample?.photoName ? "Replace the photo" : "Photo"}><input type="file" accept="image/*,application/pdf" className="text-[12px] text-stone-400" onChange={e => setPhoto(e.target.files?.[0] ?? null)} /></Field>
            <Field label="Note" className="col-span-2" hint="For example match the dull side, soft hand feel">{text("note")}</Field>
          </div>
        </div>
      </Drawer>
      {adding === "shade" && <ShadesDrawer partyId={f.partyId} onClose={() => setAdding(null)} onCreated={(id, colour) => { setAdding(null); setAgain(n => n + 1); chooseShade(id, colour); }} />}
      {adding === "fabric" && <MaterialDrawer picking onClose={() => setAdding(null)} onSaved={async id => { setAdding(null); await loadItems(); if (id) set({ itemId: id }); }} />}
    </>
  );
}
