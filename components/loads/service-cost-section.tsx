"use client";

/**
 * What a load cost to run: the machine's labour and overhead for the hours it ran, plus the utilities it used. The operator can enter the
 * hours (otherwise the recorded run time is used, otherwise the machine's standard hours) and a quantity per utility. The cost is worked
 * out when the load is finished and can be recalculated; it is a costing figure, nothing posts from it.
 */

import { useEffect, useState } from "react";
import { Button } from "@/components/ui";
import { Field, Section, controlInset, th, t } from "@/components/form-kit";
import { fmt } from "@/lib/format";
import { UTILITY_KINDS } from "@/lib/dyeing/service-cost";

type Cost = {
  hours: number; basis: string; labourRate: number; overheadRate: number; labour: number; overhead: number; total: number; unrated: string[];
  utilities: { kind: string; unit: string; qty: number; rate: number; cost: number }[];
};
type State = {
  status: string; machine: string; labourRate: number; overheadRate: number; standardHours: number | null;
  usage: { hours: number | null; items: { kind: string; qty: number }[] };
  rates: { kind: string; label: string; unit: string; rate: number }[];
  now: Cost; frozen: { total: number; detail: Cost | null } | null;
};

const BASIS: Record<string, string> = { entered: "hours you entered", recorded: "the recorded run time", standard: "the machine's standard hours (no run time was recorded)", none: "no hours: none entered, recorded or set as standard" };

export function ServiceCostSection({ id, call, onChanged }: { id: string; call: (url: string, method: string, body?: unknown) => Promise<any>; onChanged: () => void }) {
  const [s, setS] = useState<State | null>(null);
  const [hours, setHours] = useState("");
  const [qty, setQty] = useState<Record<string, string>>({});
  const [note, setNote] = useState<string | null>(null);

  async function load() {
    const r = await fetch(`/api/production/batches/${id}/service-cost`, { cache: "no-store" });
    if (!r.ok) return;
    const j: State = await r.json();
    setS(j);
    setHours(j.usage.hours == null ? "" : String(j.usage.hours));
    setQty(Object.fromEntries(j.usage.items.map(i => [i.kind, String(i.qty)])));
  }
  useEffect(() => { load(); }, [id]);

  if (!s) return null;
  const rated = new Set(s.rates.map(r => r.kind));
  // Every utility with a rate, plus any that already has a quantity entered.
  const kinds = UTILITY_KINDS.filter(k => rated.has(k.kind) || s.usage.items.some(i => i.kind === k.kind));
  const done = s.status === "Done";

  async function save() {
    setNote(null);
    const items = kinds.map(k => ({ kind: k.kind, qty: Number(qty[k.kind] ?? 0) })).filter(i => i.qty > 0);
    const r = await call(`/api/production/batches/${id}/service-cost`, "PUT", { hours: hours === "" ? null : Number(hours), items });
    if (r) { setNote(done ? "Saved, and the cost worked out again." : "Saved. The cost is worked out when the batch is finished."); await load(); onChanged(); }
  }
  async function recalc() {
    setNote(null);
    const r = await call(`/api/production/batches/${id}/service-cost`, "POST");
    if (r) { setNote("Cost worked out again at today's rates."); await load(); onChanged(); }
  }

  const c = s.now;
  return (
    <Section title="Cost to run" desc={`Machine labour and overhead for the hours it ran (${s.machine}: ${fmt.num2(s.labourRate)} + ${fmt.num2(s.overheadRate)} an hour), plus utilities. A costing figure: nothing posts to your books.`}>
      <div className="grid grid-cols-[10rem_1fr] gap-3 items-end">
        <Field label="Hours run" hint="Blank = use the recorded time."><input inputMode="decimal" className={controlInset} value={hours} onChange={e => setHours(e.target.value)} placeholder={s.standardHours ? `standard ${s.standardHours}` : ""} /></Field>
        <p className={t.secondary}>Costing <b>{fmt.qty(c.hours)} h</b> from {BASIS[c.basis] ?? c.basis}.</p>
      </div>
      {kinds.length > 0 ? (
        <div className="rounded-lg border border-stone-800 overflow-hidden">
          <table className="w-full text-[12px]">
            <thead><tr className="border-b border-stone-800"><th className={th}>Utility</th><th className={`${th} text-right`}>Rate</th><th className={`${th} text-right w-36`}>Used</th><th className={`${th} text-right`}>Cost</th></tr></thead>
            <tbody>
              {kinds.map(k => {
                const rate = s.rates.find(r => r.kind === k.kind);
                const line = c.utilities.find(u => u.kind === k.kind);
                return (
                  <tr key={k.kind} className="border-b border-stone-800/60 last:border-0">
                    <td className="px-2.5 py-1.5 text-stone-200">{k.label}</td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-400">{rate ? `${fmt.num2(rate.rate)} / ${rate.unit}` : <span className="text-amber-400">no rate set</span>}</td>
                    <td className="px-2 py-1"><div className="flex items-center gap-1.5"><input inputMode="decimal" className={`${controlInset} text-right tabular-nums`} value={qty[k.kind] ?? ""} onChange={e => setQty(q => ({ ...q, [k.kind]: e.target.value }))} /><span className="text-stone-500 w-9">{rate?.unit ?? k.unit}</span></div></td>
                    <td className="px-2.5 py-1.5 text-right tabular-nums text-stone-300">{line ? fmt.num2(line.cost) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : <p className={t.secondary}>No utility rates are set yet, so only the machine's labour and overhead are costed. An admin sets them under Utility rates.</p>}
      <div className="rounded-lg border border-stone-800 px-3 py-2 text-[12px] grid grid-cols-4 gap-3">
        <div><div className="text-stone-500">Labour</div><div className="tabular-nums text-stone-200">{fmt.num2(c.labour)}</div></div>
        <div><div className="text-stone-500">Overhead</div><div className="tabular-nums text-stone-200">{fmt.num2(c.overhead)}</div></div>
        <div><div className="text-stone-500">Utilities</div><div className="tabular-nums text-stone-200">{fmt.num2(c.utilities.reduce((a, u) => a + u.cost, 0))}</div></div>
        <div><div className="text-stone-500">Cost to run</div><div className="tabular-nums text-stone-100 font-semibold">{fmt.num2(c.total)}</div></div>
      </div>
      {c.unrated.length > 0 && <p className="text-[12px] text-amber-400">Costed at nothing because no rate is set for: {c.unrated.join(", ")}.</p>}
      <div className="flex items-center gap-3">
        <Button onClick={save}>Save usage</Button>
        {done && <Button variant="ghost" onClick={recalc}>Recalculate</Button>}
        <span className="text-[12px] text-stone-400">{note ?? (s.frozen ? `Costed at finish: ${fmt.num2(s.frozen.total)}.` : done ? "Not costed yet." : "Worked out when the batch is finished.")}</span>
      </div>
    </Section>
  );
}
