"use client";

/** Choosing the approved formula of a planned batch, from Machine Batches or from the dye lot. */

import { useEffect, useState } from "react";
import { Drawer, DrawerFooter, Field, SelectField } from "@/components/form-kit";
import { fmt } from "@/lib/format";

export type FormulaTarget = {
  id: string; batchNo: string | null; plannedQty: number; loadUom: string | null; machine: string; ownerPartyId: string | null; ownerName: string | null;
  formula: { code: string; version: number; name: string } | null;
};

type ApprovedFormula = { id: string; code: string; version: number; name: string; partyId: string | null; partyName: string | null; reference: string | null };

/** Pick an approved formula for a planned load. Its quantities are scaled to the load and frozen at that moment. */
export function ChooseFormulaDrawer({ load, onClose, onDone }: { load: FormulaTarget; onClose: () => void; onDone: (msg: string) => void }) {
  const [list, setList] = useState<ApprovedFormula[] | null>(null);
  const [pick, setPick] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    fetch("/api/production/formulas?status=Approved").then(r => r.json()).then(d => {
      // A formula for one customer is offered only on that customer's loads; one for "any customer" on every load.
      const all: ApprovedFormula[] = Array.isArray(d) ? d : [];
      setList(all.filter(f => !f.partyId || f.partyId === load.ownerPartyId));
    }).catch(() => setList([]));
  }, [load.ownerPartyId]);

  async function save() {
    setSaving(true); setErr(null);
    const r = await fetch(`/api/production/batches/${load.id}/formula`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ formulaId: pick }) });
    const d = await r.json().catch(() => ({}));
    setSaving(false);
    if (!r.ok) { setErr(d?.error || "Could not set the formula."); return; }
    onDone(`Formula set on ${load.batchNo ?? "the batch"}; quantities worked out for ${fmt.weight(load.plannedQty)} ${load.loadUom ?? ""}`.trim());
  }
  async function clear() {
    const r = await fetch(`/api/production/batches/${load.id}/formula`, { method: "DELETE" });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(d?.error || "Could not remove the formula."); return; }
    onDone("Formula removed");
  }
  return (
    <Drawer title={`Formula for ${load.batchNo ?? "this batch"}`} subtitle={`${fmt.weight(load.plannedQty)} ${load.loadUom ?? ""} on ${load.machine}${load.ownerName ? ` · ${load.ownerName}` : ""}`} onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Use this formula" err={err} saveDisabled={!pick}
        extra={load.formula ? <button onClick={clear} className="text-[12px] text-stone-500 hover:text-rose-400">Remove formula</button> : undefined} />}>
      <div className="space-y-4">
        <Field label="Approved formula" hint="Only approved formulas are offered. The ingredient quantities are worked out for this batch now and kept: a later change to the formula never alters them.">
          <SelectField inset value={pick} onChange={e => setPick(e.target.value)}>
            <option value="">{list === null ? "Loading…" : list.length ? "Choose a formula…" : "No approved formula for this batch"}</option>
            {(list ?? []).map(f => <option key={f.id} value={f.id}>{f.code} v{f.version} · {f.name}{f.reference ? ` · ${f.reference}` : ""}</option>)}
          </SelectField>
        </Field>
        {load.formula && <p className="text-[12px] text-stone-400">Now: {load.formula.code} v{load.formula.version} · {load.formula.name}. Choosing another replaces it.</p>}
      </div>
    </Drawer>
  );
}
