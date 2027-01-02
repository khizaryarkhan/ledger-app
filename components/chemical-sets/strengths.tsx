"use client";

/** The strength each dye's lab bottle is made up at, set once per dye. Every choice is saved as it is made. */

import { useEffect, useState } from "react";
import { CellSelect, t } from "@/components/form-kit";
import { LAB_STRENGTHS, strengthOf } from "@/lib/dyeing/lab-dips";
import { kindOf } from "@/lib/inventory/item-kinds";

type Dye = { id: string; name: string; labStrength: number | null };

export function Strengths({ onSaved }: { onSaved: (id: string, pct: number) => void }) {
  const [dyes, setDyes] = useState<Dye[] | null>(null);
  const [say, setSay] = useState<{ text: string; bad?: boolean } | null>(null);
  useEffect(() => {
    fetch("/api/inventory/items").then(r => (r.ok ? r.json() : Promise.reject()))
      .then((d: any[]) => setDyes(d.filter(i => i.category === "Dyes" && kindOf(i.productType).tracked && i.status !== "Inactive").map(i => ({ id: i.id, name: i.name, labStrength: i.labStrength ?? null }))))
      .catch(() => setSay({ text: "Could not load the dyes.", bad: true }));
  }, []);
  async function save(dye: Dye, pct: number) {
    const put = (v: number | null) => setDyes(ds => ds!.map(x => (x.id === dye.id ? { ...x, labStrength: v } : x)));
    put(pct); setSay(null);
    const res = await fetch("/api/customer-stock/lab-strengths", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ itemId: dye.id, pct }) }).catch(() => null), d = await res?.json().catch(() => null);
    if (!res?.ok) { put(dye.labStrength); return setSay({ text: d?.error || `${dye.name} was not saved. Try again.`, bad: true }); }
    setSay({ text: `${dye.name} saved.` }); onSaved(dye.id, pct);
  }
  return (
    <div className="space-y-2">
      <p role="status" className={`min-h-4 text-[12px] ${say?.bad ? "text-rose-400" : "text-emerald-400"}`}>{say?.text}</p>
      {dyes === null ? !say && <p className={t.secondary}>Loading…</p> : !dyes.length ? <p className="text-[13px] text-stone-300">No dyes on file yet.</p> : (
        <ul className="divide-y divide-stone-800 rounded-lg border border-stone-800 text-[13px]">
          {dyes.map(d => (
            <li key={d.id} className="flex items-center gap-3 px-3 py-2">
              <span className="min-w-0 flex-1 break-words text-stone-100">{d.name}</span>
              <div className="w-36 shrink-0"><CellSelect aria-label={`Strength of ${d.name}`} className="!border-stone-700 !bg-stone-950" value={strengthOf(d) || "0"} onChange={e => save(d, Number(e.target.value))}>
                {[...new Set([...LAB_STRENGTHS, ...(strengthOf(d) ? [strengthOf(d)] : [])])].map(s => <option key={s} value={s}>{s}% solution</option>)}<option value="0">Weighed dry</option>
              </CellSelect></div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
