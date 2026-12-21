"use client";

/**
 * Load reports: how machine loads that finished in a period performed. By machine (quantity in and out, loss, how full the loads were, run
 * hours, throughput per hour, downtime, re-runs), by formula, by customer, and re-runs by reason. Read-only, quantities only. Loss is weighted
 * by what went in; quantities are never added across different units.
 */

import { useEffect, useState } from "react";
import { Field, controlInset, th, t } from "@/components/form-kit";
import { fmt, localToday } from "@/lib/format";

type Row = {
  key: string; label: string; sub: string | null; uom: string; loads: number; firstTime: number; reruns: number; rerunPct: number | null;
  inQty: number; outQty: number; lossQty: number; lossPct: number | null; hours: number; throughput: number | null; avgLoadFactor: number | null; downtimeMinutes: number;
  ingredientCost: number; costPerUnit: number | null; serviceCost: number; totalCostPerUnit: number | null;
};
type Reason = { reason: string; label: string; loads: number; qty: number; uoms: string[]; pctOfFirstTime: number | null };
type Report = {
  from: string; to: string; loads: number; withoutFigures: number; truncated: boolean; limit: number;
  overall: { loads: number; firstTime: number; reruns: number; rerunPct: number | null; perUnit: Row[] };
  machines: Row[]; formulas: Row[]; customers: Row[]; reasons: Reason[];
};

const num = "px-2.5 py-1.5 text-right tabular-nums";
const dash = <span className="text-stone-600">—</span>;
const pct = (v: number | null) => (v == null ? dash : `${fmt.qty(v)} %`);
const val = (v: number | null) => (v == null ? dash : fmt.qty(v));
const daysAgo = (n: number) => { const d = new Date(`${localToday()}T00:00:00`); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

export function LoadReportsPage() {
  const [from, setFrom] = useState(() => daysAgo(30));
  const [to, setTo] = useState(() => localToday());
  const [rep, setRep] = useState<Report | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setRep(null); setErr(null);
    let live = true;
    fetch(`/api/production/load-reports?from=${from}&to=${to}`).then(async r => {
      const d = await r.json().catch(() => null);
      if (!live) return;
      if (r.ok && d?.machines) setRep(d); else setErr(d?.error || "Could not prepare the report.");
    }).catch(() => live && setErr("Could not prepare the report."));
    return () => { live = false; };
  }, [from, to]);

  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0">
        <h1 className="text-[20px] font-semibold text-white tracking-tight">Load reports</h1>
        <p className="text-[13px] text-stone-400 mt-0.5">How machine loads that finished in the period performed: what went in and came out, loss, how full the loads were, running time, throughput, stoppages and re-runs.</p>
        <div className="flex flex-wrap items-end gap-4 mt-3">
          <div className="w-40"><Field label="Finished from"><input type="date" className={controlInset} value={from} onChange={e => setFrom(e.target.value)} /></Field></div>
          <div className="w-40"><Field label="to"><input type="date" className={controlInset} value={to} onChange={e => setTo(e.target.value)} /></Field></div>
          {rep && <p className="text-[13px] text-stone-300 pb-1.5"><b className="tabular-nums">{rep.overall.loads}</b> load{rep.overall.loads === 1 ? "" : "s"}{rep.overall.reruns > 0 ? ` (${rep.overall.reruns} re-run${rep.overall.reruns === 1 ? "" : "s"}${rep.overall.rerunPct != null ? `, ${fmt.qty(rep.overall.rerunPct)} % of first-time loads` : ""})` : ""}
            {rep.overall.perUnit.map(u => <span key={u.uom} className="text-stone-400"> · {fmt.qty(u.inQty)} in, {fmt.qty(u.outQty)} out {u.uom}{u.lossPct != null ? `, loss ${fmt.qty(u.lossPct)} %` : ""}</span>)}</p>}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-6">
        {err ? <p className="text-[13px] text-rose-400">{err}</p> : !rep ? <p className="text-[13px] text-stone-500">Preparing…</p> : (
          <>
            {rep.withoutFigures > 0 && <div className="rounded-lg border border-amber-700/60 px-3 py-2 text-[13px] text-amber-300">{rep.withoutFigures} finished load{rep.withoutFigures === 1 ? "" : "s"} in this period never recorded what went in and came out, so {rep.withoutFigures === 1 ? "it is" : "they are"} not in the figures below.</div>}
            {rep.truncated && <div className="rounded-lg border border-amber-700/60 px-3 py-2 text-[13px] text-amber-300">This period has more than {rep.limit.toLocaleString()} loads. Only the earliest are shown: choose a shorter period.</div>}
            {rep.loads === 0 ? <p className={t.secondary}>No machine load finished with recorded figures in this period.</p> : (
              <>
                <Group title="By machine" desc="Load factor is how full the loads were against the machine's largest load. Throughput is the quantity that came out per hour the machine ran." rows={rep.machines} machine />
                <Group title="By formula" desc="Loads made with each formula (and loads made with none)." rows={rep.formulas} />
                <Group title="By customer" desc="Loads for each customer's goods (and for your own stock)." rows={rep.customers} />
                <div>
                  <h2 className="text-[15px] font-semibold text-stone-100">Re-runs by reason</h2>
                  <p className={`${t.hint} mb-2`}>First-time loads that had to be run again, and why. The share is measured against all first-time loads in the period.</p>
                  {rep.reasons.length === 0 ? <p className={t.secondary}>Nothing was run again in this period.</p> : (
                    <div className="rounded-lg border border-stone-800 overflow-x-auto">
                      <table className="w-full text-[12px]">
                        <thead><tr className="border-b border-stone-800"><th className={th}>Reason</th><th className={`${th} text-right`}>Re-run loads</th><th className={`${th} text-right`}>Quantity run again</th><th className={`${th} text-right`}>Share of first-time loads</th></tr></thead>
                        <tbody>{rep.reasons.map(r => (
                          <tr key={r.reason} className="border-b border-stone-800/60 last:border-0">
                            <td className="px-2.5 py-1.5 text-stone-200">{r.label}</td><td className={`${num} text-stone-300`}>{r.loads}</td>
                            <td className={`${num} text-stone-300`}>{fmt.qty(r.qty)}{r.uoms.length ? <span className="text-stone-600"> {r.uoms.join(", ")}</span> : null}</td><td className={`${num} text-stone-200`}>{pct(r.pctOfFirstTime)}</td>
                          </tr>
                        ))}</tbody>
                      </table>
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function Group({ title, desc, rows, machine }: { title: string; desc: string; rows: Row[]; machine?: boolean }) {
  const first = title.replace("By ", "");
  return (
    <div>
      <h2 className="text-[15px] font-semibold text-stone-100">{title}</h2>
      <p className={`${t.hint} mb-2`}>{desc}</p>
      <div className="rounded-lg border border-stone-800 overflow-x-auto">
        <table className="w-full text-[12px]">
          <thead><tr className="border-b border-stone-800">
            <th className={th}>{first[0].toUpperCase() + first.slice(1)}</th><th className={`${th} text-right`}>Loads</th><th className={`${th} text-right`}>Re-runs</th><th className={`${th} text-right`}>Went in</th><th className={`${th} text-right`}>Came out</th>
            <th className={`${th} text-right`}>Loss</th>{machine && <th className={`${th} text-right`}>Load factor</th>}<th className={`${th} text-right`}>Hours run</th><th className={`${th} text-right`}>Out per hour</th><th className={`${th} text-right`}>Ingredient cost</th><th className={`${th} text-right`}>Cost per unit out</th><th className={`${th} text-right`}>Cost to run</th><th className={`${th} text-right`}>Total per unit out</th>{machine && <th className={`${th} text-right`}>Stopped (min)</th>}
          </tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={`${r.key}|${r.uom}`} className="border-b border-stone-800/60 last:border-0">
                <td className="px-2.5 py-1.5 text-stone-200">{r.label}{r.sub ? <div className="text-[11px] text-stone-500">{r.sub}</div> : null}<span className="text-stone-600">{r.uom ? ` · ${r.uom}` : ""}</span></td>
                <td className={`${num} text-stone-300`}>{r.loads}</td>
                <td className={`${num} ${r.reruns ? "text-amber-400" : "text-stone-600"}`}>{r.reruns ? `${r.reruns}${r.rerunPct != null ? ` (${fmt.qty(r.rerunPct)} %)` : ""}` : "—"}</td>
                <td className={`${num} text-stone-300`}>{fmt.qty(r.inQty)}</td><td className={`${num} text-stone-200`}>{fmt.qty(r.outQty)}</td>
                <td className={`${num} text-stone-300`}>{fmt.qty(r.lossQty)}{r.lossPct != null ? <span className="text-stone-500"> ({fmt.qty(r.lossPct)} %)</span> : null}</td>
                {machine && <td className={`${num} text-stone-300`}>{pct(r.avgLoadFactor)}</td>}
                <td className={`${num} text-stone-300`}>{r.hours > 0 ? fmt.qty(r.hours) : dash}</td><td className={`${num} text-stone-200`}>{val(r.throughput)}</td>
                <td className={`${num} text-stone-300`}>{r.ingredientCost > 0 ? fmt.num2(r.ingredientCost) : dash}</td><td className={`${num} text-stone-200`}>{r.costPerUnit == null ? dash : fmt.num2(r.costPerUnit)}</td>
                <td className={`${num} text-stone-300`}>{r.serviceCost > 0 ? fmt.num2(r.serviceCost) : dash}</td><td className={`${num} text-stone-100 font-medium`}>{r.totalCostPerUnit == null ? dash : fmt.num2(r.totalCostPerUnit)}</td>
                {machine && <td className={`${num} ${r.downtimeMinutes ? "text-amber-400" : "text-stone-600"}`}>{r.downtimeMinutes || "—"}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
