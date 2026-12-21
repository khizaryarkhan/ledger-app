"use client";

/**
 * Turn one lot into one or more internal lots, keeping the link back to the original. For customer-owned
 * goods and for any manufacturer's own stock alike. Value does not change and nothing posts to the books.
 */

import { useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Drawer, DrawerFooter, Field, controlInset } from "@/components/form-kit";
import { fmt, localToday } from "@/lib/format";
import { relotError } from "@/lib/dyeing/ownership";

export type RelotSource = { id: string; lotNo: string | null; itemName: string; baseUom: string | null; remaining: number; sourceLotNo?: string | null; ownerName?: string | null };
type Target = { qty: string; lotNo: string };

export function RelotDrawer({ lot, onClose, onDone }: { lot: RelotSource; onClose: () => void; onDone: (summary: string) => void }) {
  const [date, setDate] = useState(localToday());
  const [reason, setReason] = useState("");
  const [targets, setTargets] = useState<Target[]>([{ qty: "", lotNo: "" }]);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const total = targets.reduce((s, t) => s + (Number(t.qty) || 0), 0);
  const left = lot.remaining - total;
  const uom = lot.baseUom ?? "";
  const set = (i: number, p: Partial<Target>) => setTargets(ts => ts.map((t, k) => k === i ? { ...t, ...p } : t));

  // Splits the lot over the rows as evenly as the quantity allows (the last row takes the rounding).
  function splitEvenly(parts: number) {
    const base = Math.floor((lot.remaining / parts) * 1e6) / 1e6;
    const rows: Target[] = [];
    let used = 0;
    for (let i = 0; i < parts; i++) {
      const q = i === parts - 1 ? Math.round((lot.remaining - used) * 1e6) / 1e6 : base;
      used += q;
      rows.push({ qty: String(q), lotNo: "" });
    }
    setTargets(rows);
  }

  async function save() {
    const body = { lotId: lot.id, date, reason, targets: targets.map(t => ({ qty: Number(t.qty), lotNo: t.lotNo })) };
    const why = relotError({ lotId: lot.id, remaining: lot.remaining }, body);
    if (why) { setErr(why); return; }
    setSaving(true); setErr(null);
    try {
      const res = await fetch("/api/inventory/relot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "Could not convert the lot");
      onDone(`${data.relotNo}: ${data.fromLotNo ?? "lot"} became ${(data.lots ?? []).map((x: any) => x.lotNo).join(", ")}.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Drawer
      title={`Convert lot ${lot.lotNo ?? ""}`}
      subtitle={`${lot.itemName}${lot.ownerName ? ` · ${lot.ownerName}` : ""} · ${fmt.qty(lot.remaining)} ${uom} available. The original stays traceable from every new lot.`}
      onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Convert" err={err} />}
    >
      <div className="space-y-5">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Date" required><input type="date" className={controlInset} value={date} onChange={e => setDate(e.target.value)} /></Field>
          <Field label="Reason" hint="e.g. Split by machine capacity"><input className={controlInset} value={reason} onChange={e => setReason(e.target.value)} /></Field>
        </div>

        <div className="flex items-center gap-2 text-[12px] text-stone-500">
          Split evenly into
          {[2, 3, 4, 5].map(n => (
            <button key={n} type="button" onClick={() => splitEvenly(n)} className="px-2 py-1 rounded-lg bg-stone-800 text-stone-300 hover:bg-stone-700">{n}</button>
          ))}
          lots
        </div>

        <div className="space-y-2">
          {targets.map((t, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-3 items-end">
              <Field label={i === 0 ? `Quantity${uom ? ` (${uom})` : ""}` : undefined}>
                <input inputMode="decimal" className={controlInset} value={t.qty} onChange={e => set(i, { qty: e.target.value })} />
              </Field>
              <Field label={i === 0 ? "Internal lot no." : undefined} hint={i === 0 ? "Leave blank to assign automatically" : undefined}>
                <input className={controlInset} value={t.lotNo} onChange={e => set(i, { lotNo: e.target.value })} />
              </Field>
              <button type="button" disabled={targets.length === 1} onClick={() => setTargets(ts => ts.filter((_, k) => k !== i))}
                className="p-2 text-stone-500 hover:text-rose-400 disabled:opacity-30" aria-label="Remove this lot"><Trash2 size={14} /></button>
            </div>
          ))}
          <button type="button" onClick={() => setTargets(ts => [...ts, { qty: "", lotNo: "" }])}
            className="flex items-center gap-1.5 text-[13px] text-stone-300 hover:text-white"><Plus size={14} /> Add a lot</button>
        </div>

        <p className={`text-[12px] ${left < -1e-6 ? "text-rose-400" : "text-stone-500"}`}>
          Moving {fmt.qty(total)} {uom}. {left < -1e-6 ? "That is more than the lot holds." : `${fmt.qty(Math.max(0, left))} ${uom} stays in the original lot.`}
        </p>
      </div>
    </Drawer>
  );
}
