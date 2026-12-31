"use client";

/**
 * Load reports: how machine loads that finished in a period performed. By machine (quantity in and out, loss, how full the loads were, run
 * hours, throughput per hour, downtime, re-runs), by formula, by customer, and re-runs by reason. Read-only, quantities only. Loss is weighted
 * by what went in; quantities are never added across different units.
 */

import { useEffect, useState } from "react";
import { useJob } from "@/components/use-job";
import { Field, controlInset, th, t } from "@/components/form-kit";
import { fmt, localToday } from "@/lib/format";

type Row = {
  key: string; label: string; sub: string | null; uom: string; loads: number; firstTime: number; reruns: number; rerunPct: number | null;
  inQty: number; outQty: number; lossQty: number; lossPct: number | null; hours: number; throughput: number | null; avgLoadFactor: number | null; downtimeMinutes: number;
  ingredientCost: number; costPerUnit: number | null; serviceCost: number; totalCostPerUnit: number | null;
};
type Reason = { reason: string; label: string; loads: number; qty: number; uoms: string[]; pctOfFirstTime: number | null };
type RftRow = { key: string; label: string; sub: string | null; firstTime: number; judged: number; right: number; misses: number; pending: number; rftPct: number | null };
type Rft = {
  truncated: boolean; limit: number;
  overall: { firstTime: number; judged: number; right: number; misses: number; pending: number; rftPct: number | null; perUnit: { uom: string; judgedQty: number; rightQty: number; rftPct: number | null }[] };
  causes: { cause: string; label: string; group: "process" | "goods" | "other"; loads: number; sharePct: number | null }[];
  trend: { month: string; judged: number; right: number; misses: number; rftPct: number | null }[];
  machines: RftRow[]; formulas: RftRow[]; customers: RftRow[]; shades: RftRow[]; colours: RftRow[]; operators: RftRow[];
};
const RFT_BY = { machines: "Machine", formulas: "Formula", customers: "Customer", shades: "Colour", colours: "Basic colour and depth", operators: "Operator" } as const;
type Report = {
  from: string; to: string; loads: number; withoutFigures: number; truncated: boolean; limit: number;
  overall: { loads: number; firstTime: number; reruns: number; rerunPct: number | null; perUnit: Row[] };
  machines: Row[]; formulas: Row[]; customers: Row[]; reasons: Reason[]; rft?: Rft;
  rework?: { loads: number; machines: Row[]; customers: Row[] };
  reworkCost?: ReworkCost;
};

const num = "px-2.5 py-1.5 text-right tabular-nums";
const dash = <span className="text-stone-600">—</span>;
const pct = (v: number | null) => (v == null ? dash : `${fmt.weight(v)} %`);
const val = (v: number | null) => (v == null ? dash : fmt.weight(v));
const daysAgo = (n: number) => { const d = new Date(`${localToday()}T00:00:00`); d.setDate(d.getDate() - n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

type CostLine = { batches: number; cost: number; uncosted: number };
type ReworkCost = { total: number; redo: CostLine; topUps: { batches: number; additions: number; cost: number; uncosted: number }; dyer: CostLine; exporter: CostLine; undecided: CostLine; charged: CostLine; preventable: number; preventablePct: number | null };

/** What doing work twice cost, ours apart from what can be recovered. */
function CostOfRework({ c }: { c: ReworkCost }) {
  const rows: [string, string, number, number, number][] = [
    ["Internal", "Re-dyes inside the dyehouse", c.redo.batches, c.redo.cost, c.redo.uncosted],
    ["Internal", "Top-ups at the bath", c.topUps.batches, c.topUps.cost, c.topUps.uncosted],
    ["Customer returns", "Dyer's fault", c.dyer.batches, c.dyer.cost, c.dyer.uncosted],
    ["Customer returns", "Customer's fault", c.exporter.batches, c.exporter.cost, c.exporter.uncosted],
    ["Customer returns", "Fault not decided", c.undecided.batches, c.undecided.cost, c.undecided.uncosted],
  ];
  const uncosted = rows.reduce((s, r) => s + r[4], 0);
  return (
    <div>
      <h2 className="text-[15px] font-semibold text-stone-100">Cost of rework</h2>
      <p className={t.secondary}>Ingredients and cost to run of work done twice, in your books' currency. Preventable (internal and dyer's fault): <b className="text-stone-200 tabular-nums">{fmt.num2(c.preventable)}</b>{c.preventablePct != null ? ` (${fmt.weight(c.preventablePct)} % of ${fmt.num2(c.total)} spent on all batches)` : ""}. Of the customer's fault, {c.charged.batches} batch{c.charged.batches === 1 ? " is" : "es are"} marked to charge.</p>
      <table className="w-full text-[13px] mt-2">
        <thead><tr className="border-b border-stone-800"><th className={th}>Kind</th><th className={th}>Cause</th><th className={`${th} text-right`}>Batches</th><th className={`${th} text-right`}>Cost</th></tr></thead>
        <tbody>
          {rows.map(([kind, cause, batches, cost]) => (
            <tr key={cause} className="border-b border-stone-800/60"><td className="px-2.5 py-2 text-stone-400">{kind}</td><td className="px-2.5 py-2 text-stone-200">{cause}</td><td className="px-2.5 py-2 text-right tabular-nums text-stone-300">{batches}</td><td className="px-2.5 py-2 text-right tabular-nums text-stone-200">{fmt.num2(cost)}</td></tr>
          ))}
        </tbody>
      </table>
      {uncosted > 0 && <p className="text-[12px] text-amber-400 mt-1">{uncosted} batch{uncosted === 1 ? " has" : "es have"} part of the cost not recorded, so these figures may be low.</p>}
    </div>
  );
}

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
        <h1 className="text-[20px] font-semibold text-white tracking-tight">Batch reports</h1>
        <p className="text-[13px] text-stone-400 mt-0.5">How machine batches that finished in the period performed: what went in and came out, loss, how full the batches were, running time, throughput, stoppages and re-runs.</p>
        <div className="flex flex-wrap items-end gap-4 mt-3">
          <div className="w-40"><Field label="Finished from"><input type="date" className={controlInset} value={from} onChange={e => setFrom(e.target.value)} /></Field></div>
          <div className="w-40"><Field label="to"><input type="date" className={controlInset} value={to} onChange={e => setTo(e.target.value)} /></Field></div>
          {rep && <p className="text-[13px] text-stone-300 pb-1.5"><b className="tabular-nums">{rep.overall.loads}</b> batch{rep.overall.loads === 1 ? "" : "es"}{rep.overall.reruns > 0 ? ` (${rep.overall.reruns} re-run${rep.overall.reruns === 1 ? "" : "s"}${rep.overall.rerunPct != null ? `, ${fmt.weight(rep.overall.rerunPct)} % of first-time batches` : ""})` : ""}
            {rep.overall.perUnit.map(u => <span key={u.uom} className="text-stone-400"> · {fmt.weight(u.inQty)} in, {fmt.weight(u.outQty)} out {u.uom}{u.lossPct != null ? `, loss ${fmt.weight(u.lossPct)} %` : ""}</span>)}</p>}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-6">
        {err ? <p className="text-[13px] text-rose-400">{err}</p> : !rep ? <p className="text-[13px] text-stone-500">Preparing…</p> : (
          <>
            {rep.withoutFigures > 0 && <div className="rounded-lg border border-amber-700/60 px-3 py-2 text-[13px] text-amber-300">{rep.withoutFigures} finished batch{rep.withoutFigures === 1 ? "" : "es"} in this period never recorded what went in and came out, so {rep.withoutFigures === 1 ? "it is" : "they are"} not in the figures below.</div>}
            {rep.truncated && <div className="rounded-lg border border-amber-700/60 px-3 py-2 text-[13px] text-amber-300">This period has more than {rep.limit.toLocaleString()} batches. Only the earliest are shown: choose a shorter period.</div>}
            {rep.reworkCost && rep.reworkCost.total > 0 && <CostOfRework c={rep.reworkCost} />}
            {rep.rework && rep.rework.loads > 0 && (
              <>
                <Group title="Rework of returned goods, by customer" desc="Batches on goods sent back after delivery. Their weight and loss are not in any figure below." rows={rep.rework.customers} />
                <Group title="Rework of returned goods, by machine" desc="The same batches by machine." rows={rep.rework.machines} machine />
              </>
            )}
            {rep.loads === 0 ? <p className={t.secondary}>No machine batch finished with recorded figures in this period.</p> : (
              <>
                {rep.rft && <RightFirstTime rft={rep.rft} />}
                <Group title="By machine" desc="Fill is how full the batches were against the machine's largest batch. Throughput is the quantity that came out per hour the machine ran." rows={rep.machines} machine />
                <Group title="By formula" desc="Batches made with each formula (and batches made with none)." rows={rep.formulas} />
                <Group title="By customer" desc="Batches for each customer's goods (and for your own stock)." rows={rep.customers} />
                <div>
                  <h2 className="text-[15px] font-semibold text-stone-100">Re-runs by reason</h2>
                  <p className={`${t.hint} mb-2`}>First-time batches that had to be run again, and why. The share is measured against all first-time batches in the period.</p>
                  {rep.reasons.length === 0 ? <p className={t.secondary}>Nothing was run again in this period.</p> : (
                    <div className="rounded-lg border border-stone-800 overflow-x-auto">
                      <table className="w-full text-[12px]">
                        <thead><tr className="border-b border-stone-800"><th className={th}>Reason</th><th className={`${th} text-right`}>Re-run batches</th><th className={`${th} text-right`}>Quantity run again</th><th className={`${th} text-right`}>Share of first-time batches</th></tr></thead>
                        <tbody>{rep.reasons.map(r => (
                          <tr key={r.reason} className="border-b border-stone-800/60 last:border-0">
                            <td className="px-2.5 py-1.5 text-stone-200">{r.label}</td><td className={`${num} text-stone-300`}>{r.loads}</td>
                            <td className={`${num} text-stone-300`}>{fmt.weight(r.qty)}{r.uoms.length ? <span className="text-stone-600"> {r.uoms.join(", ")}</span> : null}</td><td className={`${num} text-stone-200`}>{pct(r.pctOfFirstTime)}</td>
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

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1] ?? m.slice(5, 7)} ${m.slice(0, 4)}`;

/**
 * Right first time: the share of first-time loads that did not need doing again. Its definition is on the screen, because two people reading
 * two different definitions is how a KPI stops being trusted. Colour marks only the exception (misses), as on the Collections Board.
 */
function RightFirstTime({ rft }: { rft: Rft }) {
  const [by, setBy] = useState<keyof typeof RFT_BY>("machines");
  const o = rft.overall;
  if (o.firstTime === 0) return (
    <div><h2 className="text-[15px] font-semibold text-stone-100">Right first time</h2><p className={t.secondary}>No first-time batch finished in this period.</p></div>
  );
  const rows = rft[by];
  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-[15px] font-semibold text-stone-100">Right first time</h2>
        <p className={`${t.hint} max-w-3xl`}>First-time batches that finished in the period and did not need doing again. A batch is not right if it was run again, or if any check on it ever failed (even if it passed a re-test). Batches only on hold are left out until decided. A re-run counts against the batch it re-ran, so the figure for a past period can fall if a batch in it is run again later.</p>
      </div>
      {rft.truncated && <div className="rounded-lg border border-amber-700/60 px-3 py-2 text-[13px] text-amber-300">This period has more than {rft.limit.toLocaleString()} first-time batches. Only the earliest are counted: choose a shorter period.</div>}
      <div className="grid gap-4 lg:grid-cols-[minmax(240px,300px)_1fr]">
        <div className="rounded-lg border border-stone-800 px-4 py-3">
          <div className="text-[34px] leading-none font-semibold text-stone-100 tabular-nums">{o.rftPct == null ? dash : `${fmt.weight(o.rftPct)} %`}</div>
          <p className="text-[13px] text-stone-300 mt-2"><b className="tabular-nums">{o.right}</b> of <b className="tabular-nums">{o.judged}</b> first-time batch{o.judged === 1 ? "" : "es"} right first time</p>
          {o.misses > 0 && <p className="text-[12px] text-amber-400 mt-0.5">{o.misses} had to be done again or failed a check</p>}
          {o.pending > 0 && <p className="text-[12px] text-stone-400 mt-0.5">{o.pending} on hold, not counted yet</p>}
          {o.perUnit.map(u => <p key={u.uom} className="text-[12px] text-stone-400 mt-1">By quantity: {fmt.weight(u.rightQty)} of {fmt.weight(u.judgedQty)} {u.uom} ({u.rftPct == null ? "—" : `${fmt.weight(u.rftPct)} %`})</p>)}
        </div>
        <div>
          <h3 className="text-[13px] font-semibold text-stone-200 mb-1">Why the others were not</h3>
          {rft.causes.length === 0 ? <p className={t.secondary}>Nothing needed doing again in this period.</p> : (
            <div className="rounded-lg border border-stone-800 overflow-x-auto">
              <table className="w-full text-[12px]">
                <thead><tr className="border-b border-stone-800"><th className={th}>Cause</th><th className={`${th} text-right`}>Batches</th><th className={`${th} text-right`}>Share of misses</th></tr></thead>
                <tbody>{rft.causes.map(c => (
                  <tr key={c.cause} className="border-b border-stone-800/60 last:border-0">
                    <td className="px-2.5 py-1.5 text-stone-200">{c.label}{c.group === "goods" ? <span className="text-stone-500"> · the goods as received</span> : null}</td>
                    <td className={`${num} text-amber-400`}>{c.loads}</td><td className={`${num} text-stone-300`}>{pct(c.sharePct)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div>
        <div className="flex flex-wrap items-center gap-1 mb-1">
          <h3 className="text-[13px] font-semibold text-stone-200 mr-2">By</h3>
          {(Object.keys(RFT_BY) as (keyof typeof RFT_BY)[]).map(k => (
            <button key={k} type="button" onClick={() => setBy(k)}
              className={`h-7 px-2.5 text-[12px] rounded-md ring-1 ${by === k ? "ring-stone-600 bg-stone-700 text-stone-100" : "ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200"}`}>
              {RFT_BY[k]}
            </button>
          ))}
        </div>
        <div className="rounded-lg border border-stone-800 overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead><tr className="border-b border-stone-800"><th className={th}>{RFT_BY[by]}</th><th className={`${th} text-right`}>First-time batches</th><th className={`${th} text-right`}>Right first time</th><th className={`${th} text-right`}>Not right</th><th className={`${th} text-right`}>On hold</th><th className={`${th} text-right`}>RFT</th></tr></thead>
            <tbody>{rows.map(r => (
              <tr key={`${r.key}|${r.label}`} className="border-b border-stone-800/60 last:border-0">
                <td className="px-2.5 py-1.5 text-stone-200">{r.label}{r.sub ? <div className="text-[11px] text-stone-500">{r.sub}</div> : null}</td>
                <td className={`${num} text-stone-300`}>{r.firstTime}</td><td className={`${num} text-stone-300`}>{r.right}</td>
                <td className={`${num} ${r.misses ? "text-amber-400" : "text-stone-600"}`}>{r.misses || "—"}</td><td className={`${num} ${r.pending ? "text-stone-300" : "text-stone-600"}`}>{r.pending || "—"}</td>
                <td className={`${num} text-stone-100 font-medium`}>{pct(r.rftPct)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </div>

      {rft.trend.length > 1 && (
        <div>
          <h3 className="text-[13px] font-semibold text-stone-200 mb-1">By month the batch finished</h3>
          <div className="rounded-lg border border-stone-800 overflow-x-auto">
            <table className="w-full text-[12px]">
              <thead><tr className="border-b border-stone-800"><th className={th}>Month</th><th className={`${th} text-right`}>Judged</th><th className={`${th} text-right`}>Right first time</th><th className={`${th} text-right`}>Not right</th><th className={`${th} text-right`}>RFT</th></tr></thead>
              <tbody>{rft.trend.map(m => (
                <tr key={m.month} className="border-b border-stone-800/60 last:border-0">
                  <td className="px-2.5 py-1.5 text-stone-200">{monthLabel(m.month)}</td><td className={`${num} text-stone-300`}>{m.judged}</td><td className={`${num} text-stone-300`}>{m.right}</td>
                  <td className={`${num} ${m.misses ? "text-amber-400" : "text-stone-600"}`}>{m.misses || "—"}</td><td className={`${num} text-stone-100 font-medium`}>{pct(m.rftPct)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function Group({ title, desc, rows, machine }: { title: string; desc: string; rows: Row[]; machine?: boolean }) {
  const { may } = useJob();
  const first = title.replace("By ", "");
  return (
    <div>
      <h2 className="text-[15px] font-semibold text-stone-100">{title}</h2>
      <p className={`${t.hint} mb-2`}>{desc}</p>
      <div className="rounded-lg border border-stone-800 overflow-x-auto">
        <table className="w-full text-[12px]">
          <thead><tr className="border-b border-stone-800">
            <th className={th}>{first[0].toUpperCase() + first.slice(1)}</th><th className={`${th} text-right`}>Batches</th><th className={`${th} text-right`}>Re-runs</th><th className={`${th} text-right`}>Went in</th><th className={`${th} text-right`}>Came out</th>
            <th className={`${th} text-right`}>Loss</th>{machine && <th className={`${th} text-right`}>Fill</th>}<th className={`${th} text-right`}>Hours run</th><th className={`${th} text-right`}>Out per hour</th>{may("bill") && <><th className={`${th} text-right`}>Ingredient cost</th><th className={`${th} text-right`}>Cost per unit out</th><th className={`${th} text-right`}>Cost to run</th><th className={`${th} text-right`}>Total per unit out</th></>}{machine && <th className={`${th} text-right`}>Stopped (min)</th>}
          </tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={`${r.key}|${r.uom}`} className="border-b border-stone-800/60 last:border-0">
                <td className="px-2.5 py-1.5 text-stone-200">{r.label}{r.sub ? <div className="text-[11px] text-stone-500">{r.sub}</div> : null}<span className="text-stone-600">{r.uom ? ` · ${r.uom}` : ""}</span></td>
                <td className={`${num} text-stone-300`}>{r.loads}</td>
                <td className={`${num} ${r.reruns ? "text-amber-400" : "text-stone-600"}`}>{r.reruns ? `${r.reruns}${r.rerunPct != null ? ` (${fmt.weight(r.rerunPct)} %)` : ""}` : "—"}</td>
                <td className={`${num} text-stone-300`}>{fmt.weight(r.inQty)}</td><td className={`${num} text-stone-200`}>{fmt.weight(r.outQty)}</td>
                <td className={`${num} text-stone-300`}>{fmt.weight(r.lossQty)}{r.lossPct != null ? <span className="text-stone-500"> ({fmt.weight(r.lossPct)} %)</span> : null}</td>
                {machine && <td className={`${num} text-stone-300`}>{pct(r.avgLoadFactor)}</td>}
                <td className={`${num} text-stone-300`}>{r.hours > 0 ? fmt.weight(r.hours) : dash}</td><td className={`${num} text-stone-200`}>{val(r.throughput)}</td>
                {may("bill") && <><td className={`${num} text-stone-300`}>{r.ingredientCost > 0 ? fmt.num2(r.ingredientCost) : dash}</td><td className={`${num} text-stone-200`}>{r.costPerUnit == null ? dash : fmt.num2(r.costPerUnit)}</td>
                <td className={`${num} text-stone-300`}>{r.serviceCost > 0 ? fmt.num2(r.serviceCost) : dash}</td><td className={`${num} text-stone-100 font-medium`}>{r.totalCostPerUnit == null ? dash : fmt.num2(r.totalCostPerUnit)}</td></>}
                {machine && <td className={`${num} ${r.downtimeMinutes ? "text-amber-400" : "text-stone-600"}`}>{r.downtimeMinutes || "—"}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
