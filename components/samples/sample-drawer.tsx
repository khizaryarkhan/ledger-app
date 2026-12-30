"use client";

/** Receive a sample, or correct one that is still open. A sample is never stock: it is here to get an answer. */

import { useEffect, useState, type ReactNode } from "react";
import { Drawer, DrawerFooter, Field, Section, SelectField, controlInset } from "@/components/form-kit";
import { ShadesDrawer } from "@/components/customer-stock/shades-drawer";
import { uploadSamplePhoto } from "@/components/customer-stock/gate-pass-photo";
import { tell } from "@/lib/dialogs";
import { localToday } from "@/lib/format";
import { readSample } from "@/lib/dyeing/samples";
import type { SampleRow } from "@/lib/dyeing/samples-server";

type Named = { id: string; name: string };
const link = "text-[12px] text-sky-400 hover:underline";
const list = async <T,>(url: string): Promise<T[]> => { const r = await fetch(url), d = await r.json().catch(() => null); if (!r.ok || !Array.isArray(d)) throw new Error(); return d; };

/** A cutting the lab takes from bulk fabric that is already here. */
export type Cutting = { partyId: string; shadeId: string; itemId: string };

export function SampleDrawer({ sample, cutting, top, onClose, onDone }: { sample?: SampleRow; cutting?: Cutting | null; top?: ReactNode; onClose: () => void; onDone: (message: string, id: string) => void }) {
  const [f, setF] = useState({
    partyId: sample?.partyId ?? cutting?.partyId ?? "", receivedDate: sample?.receivedDate ?? localToday(), hasFabric: sample?.hasFabric ?? true,
    shadeId: sample?.shadeId ?? cutting?.shadeId ?? "", colour: sample && !sample.shadeId ? sample.colour : "", statedFabric: sample?.statedFabric ?? "", itemId: sample?.itemId ?? cutting?.itemId ?? "",
    grams: sample?.grams != null ? String(sample.grams) : "", size: sample?.size ?? "", hasStandard: sample?.hasStandard ?? false, standardPlace: sample?.standardPlace ?? "",
    customerRef: sample?.customerRef ?? "", neededBy: sample?.neededBy ?? "", note: sample?.note ?? (cutting ? "Cutting from the bulk fabric" : ""),
  });
  const [parties, setParties] = useState<Named[]>([]);
  const [items, setItems] = useState<Named[]>([]);
  const [shades, setShades] = useState<Named[]>([]);
  const [photo, setPhoto] = useState<File | null>(null);
  const [newShade, setNewShade] = useState(false);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (p: Partial<typeof f>) => setF(x => ({ ...x, ...p }));

  useEffect(() => {
    list<Named>("/api/customers").then(d => setParties([...d].sort((a, b) => a.name.localeCompare(b.name)))).catch(() => setErr("Could not load customers."));
    list<Named & { status?: string }>("/api/inventory/items?customerMaterial=only").then(d => setItems(d.filter(x => x.status !== "Inactive" || x.id === sample?.itemId))).catch(() => setErr("Could not load fabrics."));
  }, [sample?.itemId]);
  const [again, setAgain] = useState(0);
  useEffect(() => {
    let live = true;
    if (!f.partyId) { setShades([]); return; }
    list<Named>(`/api/customer-stock/shades?partyId=${f.partyId}`).then(d => { if (live) setShades(d); }).catch(() => { if (live) setErr("Could not load the customer's shades."); });
    return () => { live = false; };
  }, [f.partyId, again]);

  async function save() {
    if (!f.partyId) return setErr("Choose the customer.");
    const read = readSample(f);
    if ("error" in read) return setErr(read.error);
    setSaving(true); setErr(null);
    try {
      const res = await fetch(sample ? `/api/customer-stock/samples/${sample.id}` : "/api/customer-stock/samples", { method: sample ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(f) });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.id) throw new Error(d?.error || "Could not save the sample");
      const no = sample?.sampleNo ?? d.sampleNo;
      // The sample is saved: a photo that fails is said, never a reason to enter it again.
      if (photo) await uploadSamplePhoto(d.id, photo).catch(e => tell(`${no} was saved, but the photo was not: ${e.message}. Add it from the sample.`));
      onDone(sample ? `${no} saved.` : `${no} recorded. It is on the lab's list.`, d.id);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  const tested = !!sample?.tests;
  return (
    <>
      <Drawer title={sample ? `Edit ${sample.sampleNo}` : "Receive a sample"} size="xl" onClose={onClose}
        subtitle="A small piece to be tested and matched. It is never counted as the customer's stock."
        footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel={sample ? "Save changes" : "Record sample"} err={err} />}>
        <div className="space-y-6">
          {top}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Customer" required>
              <SelectField inset value={f.partyId} disabled={!!sample} onChange={e => set({ partyId: e.target.value, shadeId: "" })}>
                <option value="">Choose…</option>
                {parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
              </SelectField>
            </Field>
            <Field label="Received on" required><input type="date" className={controlInset} value={f.receivedDate} onChange={e => set({ receivedDate: e.target.value })} /></Field>
          </div>

          <Section title="Colour wanted">
            <div className="grid grid-cols-2 gap-3">
              <Field label="Shade on file" hint={f.partyId ? <button type="button" className={link} onClick={() => setNewShade(true)}>New shade</button> : "Choose the customer first"}>
                <SelectField inset value={f.shadeId} disabled={!f.partyId} onChange={e => set({ shadeId: e.target.value })}>
                  <option value="">Not on file yet</option>
                  {shades.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </SelectField>
              </Field>
              {!f.shadeId && <Field label="Or describe it" required hint="Name, Pantone or swatch number"><input className={controlInset} value={f.colour} onChange={e => set({ colour: e.target.value })} /></Field>}
              <label className="flex items-center gap-2 text-[13px] text-stone-300 self-center"><input type="checkbox" checked={f.hasStandard} onChange={e => set({ hasStandard: e.target.checked })} /> A colour standard or swatch came with it</label>
              {f.hasStandard && <Field label="Where it is kept"><input className={controlInset} value={f.standardPlace} onChange={e => set({ standardPlace: e.target.value })} /></Field>}
            </div>
          </Section>

          <Section title="Fabric">
            <label className="flex items-center gap-2 text-[13px] text-stone-300 mb-3"><input type="checkbox" checked={f.hasFabric} disabled={tested} onChange={e => set({ hasFabric: e.target.checked })} /> A piece of fabric came with it</label>
            {f.hasFabric && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="What the customer calls it" hint="Kept as written, whatever the lab finds"><input className={controlInset} value={f.statedFabric} onChange={e => set({ statedFabric: e.target.value })} /></Field>
                <Field label="Fabric" hint={tested ? "Tested. Record a new test to change it" : "Leave it if you are not sure: the lab will say"}>
                  <SelectField inset value={f.itemId} disabled={tested} onChange={e => set({ itemId: e.target.value })}>
                    <option value="">Not known yet</option>
                    {items.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
                  </SelectField>
                </Field>
                <Field label="Weight (grams)"><input inputMode="decimal" className={controlInset} value={f.grams} onChange={e => set({ grams: e.target.value })} /></Field>
                <Field label="Size" hint="For example 30 x 30 cm"><input className={controlInset} value={f.size} onChange={e => set({ size: e.target.value })} /></Field>
              </div>
            )}
          </Section>

          <div className="grid grid-cols-2 gap-3">
            <Field label="Customer's reference"><input className={controlInset} value={f.customerRef} onChange={e => set({ customerRef: e.target.value })} /></Field>
            <Field label="Needed by"><input type="date" className={controlInset} value={f.neededBy} onChange={e => set({ neededBy: e.target.value })} /></Field>
            <Field label="Note"><input className={controlInset} value={f.note} onChange={e => set({ note: e.target.value })} /></Field>
            <Field label={sample?.photoName ? "Replace the photo" : "Photo"}><input type="file" accept="image/*,application/pdf" className="text-[12px] text-stone-400" onChange={e => setPhoto(e.target.files?.[0] ?? null)} /></Field>
          </div>
        </div>
      </Drawer>
      {newShade && <ShadesDrawer partyId={f.partyId} onClose={() => setNewShade(false)} onCreated={id => { setNewShade(false); setAgain(n => n + 1); set({ shadeId: id }); }} />}
    </>
  );
}
