"use client";

/** Test limits: the organisation's, or one exporter's. A blank limit is recorded only, never judged. */

import { useEffect, useState } from "react";
import { Drawer, DrawerFooter, Field, SelectField, controlInset } from "@/components/form-kit";

const FIELDS: [string, string][] = [
  ["gsmTolPct", "GSM, ± % of required"], ["widthTolPct", "Width, ± % of required"],
  ["shrinkLPct", "Length change, up to %"], ["shrinkWPct", "Width change, up to %"],
  ["torquePct", "Torque, up to %"], ["minFastness", "Lowest fastness grade (1 to 5)"],
  ["phMin", "Lowest pH"], ["phMax", "Highest pH"],
];

export function LimitsDrawer({ onClose, onDone }: { onClose: () => void; onDone: (m: string) => void }) {
  const [partyId, setPartyId] = useState("");
  const [exporters, setExporters] = useState<{ id: string; name: string }[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [required, setRequired] = useState(false);
  const [own, setOwn] = useState(false);
  const [loading, setLoading] = useState(true);   // nothing can be typed until the saved limits are in, or they would overwrite it
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    setLoading(true);
    fetch(`/api/customer-stock/test-limits?partyId=${partyId}`).then(r => r.json()).then(d => {
      if (stale) return;
      setLoading(false);
      if (!d?.exporters) { setErr(d?.error || "Could not load the limits."); return; }
      setExporters(d.exporters); setOwn(d.saved); setRequired(d.reportRequired);
      setValues(Object.fromEntries(Object.entries(d.limits).filter(([, v]) => v != null).map(([k, v]) => [k, String(v)])));
    }).catch(() => { if (!stale) { setLoading(false); setErr("Could not load the limits."); } });
    return () => { stale = true; };
  }, [partyId]);

  async function save(clear = false) {
    setSaving(true); setErr(null);
    const res = await fetch("/api/customer-stock/test-limits", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ partyId: partyId || null, limits: values, reportRequired: required, clear }) });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) { setErr(d?.error || "Could not save the limits"); setSaving(false); return; }
    onDone(clear ? "This customer follows the organisation's limits" : "Test limits saved");
  }

  return (
    <Drawer title="Test limits" subtitle="Leave a limit blank to record the figure without judging it." onClose={onClose}
      footer={<DrawerFooter saving={saving} saveDisabled={loading} onClose={onClose} onSave={() => save()} saveLabel="Save limits" err={err}
        extra={partyId && own ? <button type="button" onClick={() => save(true)} className="text-[13px] text-stone-400 hover:text-stone-100">Use the organisation's limits</button> : undefined} />}>
      <div className="space-y-4">
        <Field label="Limits for">
          <SelectField inset value={partyId} onChange={e => setPartyId(e.target.value)}>
            <option value="">Every customer (organisation default)</option>
            {exporters.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </SelectField>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          {FIELDS.map(([k, label]) => <Field key={k} label={label}><input inputMode="decimal" disabled={loading} className={controlInset} value={values[k] ?? ""} onChange={e => setValues(v => ({ ...v, [k]: e.target.value }))} /></Field>)}
        </div>
        <label className="flex items-center gap-2 text-[13px] text-stone-300"><input type="checkbox" disabled={loading} checked={required} onChange={e => setRequired(e.target.checked)} /> A dye lot needs a passed testing report before dispatch</label>
      </div>
    </Drawer>
  );
}
