"use client";

/**
 * Margin per customer: what the work for each customer earned after what it cost. Revenue is the net amount invoiced on their deliveries,
 * less any credit for process loss; cost is the ingredients and cost to run of the loads that revenue paid for. Read-only, admins only.
 * Work not invoiced yet is shown apart (its cost is not in the margin), and loads with no cost recorded are named, never hidden.
 */

import { useEffect, useState } from "react";
import { Field, controlInset, th, t } from "@/components/form-kit";
import { fmt, localToday } from "@/lib/format";

type Row = {
  customerId: string; customerName: string; loads: number; revenue: number; credits: number; cost: number; margin: number; marginPct: number | null;
  unbilledCost: number; uncostedLoads: number; reworkCost: number;
};
type Report = { from: string; to: string; truncated: boolean; limit: number; rows: Row[]; total: Omit<Row, "customerId" | "customerName"> };

const num = "px-2.5 py-1.5 text-right tabular-nums";
const dash = <span className="text-stone-600">—</span>;
const daysAgo = (n: number) => { const d = new Date(`${localToday()}T00:00:00`); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

function Cells({ r }: { r: Omit<Row, "customerId" | "customerName"> }) {
  return (
    <>
      <td className={`${num} text-stone-300`}>{r.loads}</td>
      <td className={`${num} text-stone-200`}>{fmt.num2(r.revenue)}</td>
      <td className={`${num} ${r.credits ? "text-amber-400" : "text-stone-600"}`}>{r.credits ? fmt.num2(r.credits) : "—"}</td>
      <td className={`${num} text-stone-300`}>{fmt.num2(r.cost)}{r.reworkCost ? <div className="text-[11px] text-amber-400">rework {fmt.num2(r.reworkCost)}</div> : null}</td>
      <td className={`${num} font-medium ${r.margin < 0 ? "text-rose-400" : "text-stone-100"}`}>{fmt.num2(r.margin)}</td>
      <td className={`${num} ${r.marginPct != null && r.marginPct < 0 ? "text-rose-400" : "text-stone-300"}`}>{r.marginPct == null ? dash : `${fmt.qty(r.marginPct)} %`}</td>
      <td className={`${num} ${r.unbilledCost ? "text-stone-300" : "text-stone-600"}`}>{r.unbilledCost ? fmt.num2(r.unbilledCost) : "—"}</td>
      <td className={`${num} ${r.uncostedLoads ? "text-amber-400" : "text-stone-600"}`}>{r.uncostedLoads || "—"}</td>
    </>
  );
}

export function MarginReportPage() {
  const [from, setFrom] = useState(() => daysAgo(30));
  const [to, setTo] = useState(() => localToday());
  const [rep, setRep] = useState<Report | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setRep(null); setErr(null);
    let live = true;
    fetch(`/api/production/margin?from=${from}&to=${to}`).then(async r => {
      const d = await r.json().catch(() => null);
      if (!live) return;
      if (r.ok && d?.rows) setRep(d); else setErr(d?.error || "Could not prepare the report.");
    }).catch(() => live && setErr("Could not prepare the report."));
    return () => { live = false; };
  }, [from, to]);

  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0">
        <h1 className="text-[20px] font-semibold text-white tracking-tight">Margin by customer</h1>
        <p className="text-[13px] text-stone-400 mt-0.5">What the work for each customer earned after what it cost, for jobs whose first batch finished in the period. Re-runs are counted with their job.</p>
        <div className="flex flex-wrap items-end gap-4 mt-3">
          <div className="w-40"><Field label="Finished from"><input type="date" className={controlInset} value={from} onChange={e => setFrom(e.target.value)} /></Field></div>
          <div className="w-40"><Field label="to"><input type="date" className={controlInset} value={to} onChange={e => setTo(e.target.value)} /></Field></div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
        {err ? <p className="text-[13px] text-rose-400">{err}</p> : !rep ? <p className="text-[13px] text-stone-500">Preparing…</p> : (
          <>
            {rep.truncated && <div className="rounded-lg border border-amber-700/60 px-3 py-2 text-[13px] text-amber-300">This period has more than {rep.limit.toLocaleString()} batches. Only the earliest are shown: choose a shorter period.</div>}
            {rep.total.uncostedLoads > 0 && <div className="rounded-lg border border-amber-700/60 px-3 py-2 text-[13px] text-amber-300">{rep.total.uncostedLoads} batch{rep.total.uncostedLoads === 1 ? " has" : "es have"} no cost recorded (no formula and no cost to run), so the margin below is overstated by what {rep.total.uncostedLoads === 1 ? "it" : "they"} cost.</div>}
            {rep.rows.length === 0 ? <p className={t.secondary}>No customer batch finished in this period.</p> : (
              <div className="rounded-lg border border-stone-800 overflow-x-auto">
                <table className="w-full text-[12px]">
                  <thead><tr className="border-b border-stone-800">
                    <th className={th}>Customer</th><th className={`${th} text-right`}>Batches</th><th className={`${th} text-right`}>Invoiced</th><th className={`${th} text-right`}>Loss credits</th>
                    <th className={`${th} text-right`}>Cost of work billed</th><th className={`${th} text-right`}>Margin</th><th className={`${th} text-right`}>Margin %</th>
                    <th className={`${th} text-right`}>Cost not yet invoiced</th><th className={`${th} text-right`}>Batches with no cost</th>
                  </tr></thead>
                  <tbody>
                    {rep.rows.map(r => <tr key={r.customerId} className="border-b border-stone-800/60"><td className="px-2.5 py-1.5 text-stone-200">{r.customerName}</td><Cells r={r} /></tr>)}
                    {rep.rows.length > 1 && <tr className="bg-stone-900/50"><td className="px-2.5 py-1.5 text-stone-100 font-medium">All customers</td><Cells r={rep.total} /></tr>}
                  </tbody>
                </table>
              </div>
            )}
            <p className={t.hint}>Amounts are net of tax. Cost is recognised in proportion to how much of a batch's output has been invoiced; a batch and its re-runs count as one job, so the cost of doing it twice comes off that job's margin. Cost not yet invoiced is work done but not yet billed, and is not in the margin.</p>
          </>
        )}
      </div>
    </div>
  );
}
