"use client";

/** Pick, create, change or clear the dye lot of one received lot. */

import { useEffect, useState } from "react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";

export type DyeLotTarget = { id: string; lotNo: string | null; itemName: string; ownerName: string; ownerPartyId: string; shadeId: string | null; dyeLot: string | null };

export function DyeLotDrawer({ lot, onClose, onDone }: { lot: DyeLotTarget; onClose: () => void; onDone: (message: string) => void }) {
  const [no, setNo] = useState(lot.dyeLot ?? "");
  const [shadeId, setShadeId] = useState(lot.shadeId ?? "");
  const [shades, setShades] = useState<{ id: string; name: string }[]>([]);
  const [dyeLots, setDyeLots] = useState<{ no: string; shadeId: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/customer-stock/receiving-options?partyId=${lot.ownerPartyId}`).then(r => r.json())
      .then(d => { setShades(d?.shades ?? []); setDyeLots(d?.dyeLots ?? []); }).catch(() => setErr("Could not load shades."));
  }, [lot.ownerPartyId]);

  async function save() {
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/customer-stock/lots/${lot.id}/dye-lot`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dyeLotNo: no, shadeId }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not save the dye lot");
      onDone(no.trim() ? `Lot ${lot.lotNo ?? ""} is in dye lot ${no.trim()}.` : `Lot ${lot.lotNo ?? ""} has no dye lot.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Drawer title={`Dye lot · ${lot.lotNo ?? ""}`} subtitle={`${lot.ownerName} · ${lot.itemName}`} onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save dye lot" err={err} />}>
      <div className="space-y-4">
        {!lot.shadeId && (
          <Field label="Shade" required>
            <SelectField inset value={shadeId} onChange={e => setShadeId(e.target.value)}>
              <option value="">Choose…</option>{shades.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </Field>
        )}
        <Field label="Dye lot" hint="Pick one of this shade or type a new number. Empty removes it. It cannot change once a batch has started.">
          <input className={controlInset} list="dye-lot-options" value={no} onChange={e => setNo(e.target.value)} />
          <datalist id="dye-lot-options">{dyeLots.filter(d => d.shadeId === shadeId).map(d => <option key={d.no} value={d.no} />)}</datalist>
        </Field>
      </div>
    </Drawer>
  );
}
