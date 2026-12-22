"use client";

/** The roll list of one lot: weigh each roll, then batches are made of whole rolls. */

import { useEffect, useMemo, useState } from "react";
import { Drawer, DrawerFooter, Field, controlInset } from "@/components/form-kit";
import { fmt } from "@/lib/format";
import { ROLL_TOLERANCE, parseRolls, rollTotal } from "@/lib/dyeing/rolls";

export type RollsLot = { id: string; lotNo: string | null; itemName: string; ownerName: string; baseUom: string | null };
type Roll = { id: string; rollNo: number; tag: string | null; weight: number; batchNo: string | null; free: boolean };
type State = { free: number; rolls: Roll[] };

const asText = (rolls: Roll[]) => rolls.map(r => (r.tag ? `${r.tag}=${r.weight}` : String(r.weight))).join("\n");

export function RollsDrawer({ lot, onClose, onDone }: { lot: RollsLot; onClose: () => void; onDone: (message: string) => void }) {
  const [state, setState] = useState<State | null>(null);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const uom = lot.baseUom ?? "";

  useEffect(() => {
    let live = true;
    fetch(`/api/customer-stock/rolls/${lot.id}`).then(async r => {
      const d = await r.json().catch(() => null);
      if (!live) return;
      if (!r.ok || !d?.rolls) return setErr(d?.error || "Could not load the rolls.");
      setState(d); setText(asText(d.rolls.filter((x: Roll) => x.free)));
    }).catch(() => live && setErr("Could not load the rolls."));
    return () => { live = false; };
  }, [lot.id]);

  const typed = useMemo(() => parseRolls(text), [text]);
  const total = rollTotal(typed.rolls);
  const off = state ? Math.round((total - state.free) * 1e6) / 1e6 : 0;
  const matches = !typed.rolls.length || Math.abs(off) <= ROLL_TOLERANCE;
  const taken = state?.rolls.filter(r => !r.free) ?? [];

  async function save() {
    setSaving(true); setErr(null);
    try {
      const res = await fetch(`/api/customer-stock/rolls/${lot.id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rolls: text }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || "Could not save the rolls");
      onDone(typed.rolls.length ? `${typed.rolls.length} rolls saved for lot ${lot.lotNo ?? ""}.` : `Roll list removed from lot ${lot.lotNo ?? ""}.`);
    } catch (e: any) { setErr(e.message); } finally { setSaving(false); }
  }

  return (
    <Drawer title={`Rolls · ${lot.lotNo ?? ""}`} subtitle={`${lot.ownerName} · ${lot.itemName}${state ? ` · ${fmt.qty(state.free)} ${uom} free` : ""}`} onClose={onClose}
      footer={<DrawerFooter saving={saving} onClose={onClose} onSave={save} saveLabel="Save rolls" err={err} saveDisabled={!state || !!typed.error || !matches} />}>
      <div className="space-y-4">
        <Field label="Roll weights" hint="One per line, or separated by spaces. Put the roll's own number first if it has one: R12=24.6">
          <textarea className={`${controlInset} h-64 font-mono`} value={text} onChange={e => setText(e.target.value)} disabled={!state} />
        </Field>
        {typed.error ? <p className="text-[12px] text-rose-400">{typed.error}</p> : (
          <p className={`text-[13px] tabular-nums ${matches ? "text-stone-400" : "text-amber-400"}`}>
            {typed.rolls.length} roll{typed.rolls.length === 1 ? "" : "s"} · {fmt.qty(total)} {uom}
            {state && typed.rolls.length ? (matches ? " · matches the lot" : ` · ${fmt.qty(Math.abs(off))} ${uom} ${off > 0 ? "more" : "less"} than is free`) : ""}
          </p>
        )}
        {taken.length > 0 && (
          <div>
            <h3 className="text-[13px] font-semibold text-stone-300 mb-1">Already in batches ({taken.length})</h3>
            <ul className="text-[12px] text-stone-400 space-y-0.5">
              {taken.map(r => <li key={r.id}>Roll {r.rollNo}{r.tag ? ` (${r.tag})` : ""} · {fmt.qty(r.weight)} {uom} · {r.batchNo}</li>)}
            </ul>
          </div>
        )}
        <p className="text-[12px] text-stone-500">With a roll list, batches for this lot take whole rolls. Clear the box and save to go back to planning by quantity.</p>
      </div>
    </Drawer>
  );
}
