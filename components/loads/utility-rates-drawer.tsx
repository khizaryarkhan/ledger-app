"use client";

/**
 * What one unit of each utility costs (power per kWh, steam per tonne, water and effluent per cubic metre). Used to cost what a load used.
 * A costing figure only: nothing posts from it. Setting a rate is for admins; the server refuses anyone else.
 */

import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { Drawer, Field, controlInset, t } from "@/components/form-kit";

type Row = { kind: string; label: string; unit: string; rate: number | null };

export function UtilityRatesDrawer({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [edit, setEdit] = useState<Record<string, { rate: string; unit: string }>>({});
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  async function load() {
    const r = await fetch("/api/production/utility-rates", { cache: "no-store" });
    const d = await r.json().catch(() => []);
    const list: Row[] = Array.isArray(d) ? d : [];
    setRows(list);
    setEdit(Object.fromEntries(list.map(x => [x.kind, { rate: x.rate == null ? "" : String(x.rate), unit: x.unit }])));
  }
  useEffect(() => { load(); }, []);

  async function save(kind: string) {
    setErr(null); setNote(null);
    const e = edit[kind];
    const r = await fetch("/api/production/utility-rates", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind, unit: e.unit, rate: e.rate === "" ? null : Number(e.rate) }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) { setErr(d?.error || "Could not save."); return; }
    setNote(e.rate === "" ? "Rate removed." : "Rate saved.");
    await load(); onChanged();
  }

  return (
    <Drawer title="Utility rates" subtitle="What one unit of each utility costs, in your own currency." onClose={onClose}
      footer={<div className="flex items-center justify-between gap-3 px-5 py-3"><span className={`text-[12px] ${err ? "text-rose-400" : "text-stone-400"}`}>{err ?? note ?? ""}</span><Button variant="ghost" onClick={onClose}>Close</Button></div>}>
      <div className="space-y-4">
        <p className={t.hint}>Used to work out what each batch cost to run, from the quantities recorded on it. A utility with no rate here is costed at nothing and said so on the batch. Nothing posts to your books from these.</p>
        {rows === null ? <p className={t.secondary}>Loading…</p> : rows.map(r => (
          <div key={r.kind} className="grid grid-cols-[1.2fr_1fr_1fr_auto] gap-3 items-end">
            <div className="text-[13px] text-stone-200 pb-2">{r.label}{r.rate == null ? <span className="text-amber-400 text-[11px]"> · not set</span> : null}</div>
            <Field label="Rate per unit"><input inputMode="decimal" className={controlInset} value={edit[r.kind]?.rate ?? ""} onChange={e => setEdit(s => ({ ...s, [r.kind]: { ...s[r.kind], rate: e.target.value } }))} placeholder="not set" /></Field>
            <Field label="Unit"><input className={controlInset} value={edit[r.kind]?.unit ?? ""} maxLength={16} onChange={e => setEdit(s => ({ ...s, [r.kind]: { ...s[r.kind], unit: e.target.value } }))} /></Field>
            <Button onClick={() => save(r.kind)}>Save</Button>
          </div>
        ))}
      </div>
    </Drawer>
  );
}
