"use client";

/** On-time delivery: the score, by customer, then every dye lot with the exceptions first in colour. */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { openRow } from "@/components/row-actions";
import { controlCompact, t, th } from "@/components/form-kit";
import { fmt, formatDate, localToday } from "@/lib/format";
import { ON_TIME_LABELS, type OnTimeScore, type OnTimeStatus } from "@/lib/dyeing/on-time";

type Lot = { id: string; dyeLotNo: string; customer: string; shade: string; expectedDate: string | null; finalDate: string | null; status: OnTimeStatus; daysLate: number };
type Data = { overall: OnTimeScore; customers: (OnTimeScore & { customerId: string; customer: string })[]; lots: Lot[] };

const TONE: Partial<Record<OnTimeStatus, string>> = { late: "text-rose-400", overdue: "text-rose-400", held: "text-amber-400" };
const pct = (v: number | null) => (v == null ? "—" : `${fmt.qty(v)}%`);

export function OnTimeReport() {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [data, setData] = useState<Data | null>(null);
  const [customer, setCustomer] = useState<string | null>(null);   // showing one customer's lots
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setData(null); setErr(null);
    fetch(`/api/customer-stock/on-time?${new URLSearchParams({ today: localToday(), from, to })}`)
      .then(async r => { const d = await r.json().catch(() => ({})); if (!live) return; if (r.ok) setData(d); else setErr(d?.error || "Could not load the report"); })
      .catch(() => live && setErr("Could not load the report"));
    return () => { live = false; };
  }, [from, to]);

  const head = (label: string, right?: boolean) => <th className={`${th}${right ? " text-right" : ""}`}>{label}</th>;
  const cell = "px-2.5 py-2";
  const o = data?.overall;
  // A customer outside the new dates is not a filter any more.
  const only = data?.customers.some(c => c.customer === customer) ? customer : null;
  const lots = (data?.lots ?? []).filter(l => !only || l.customer === only);

  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold text-white tracking-tight">On-Time Delivery</h1>
          <p className="text-[13px] text-stone-400 mt-0.5">A dye lot is on time when its last delivery is on or before the Expected Completion Date.</p>
        </div>
        <div className="flex gap-2 text-[12px] text-stone-400">
          <label>Due from<input type="date" className={`${controlCompact} block mt-1`} value={from} onChange={e => setFrom(e.target.value)} /></label>
          <label>Due to<input type="date" className={`${controlCompact} block mt-1`} value={to} onChange={e => setTo(e.target.value)} /></label>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto px-6 py-4 space-y-5">
        {err && <p className="text-[13px] text-rose-400">{err}</p>}
        {!data && !err && <p className="text-[13px] text-stone-500">Loading…</p>}
        {data && o && (
          <>
            <div>
              <p className="text-[20px] font-semibold text-white tabular-nums">{pct(o.pct)}</p>
              <p className={t.secondary}>{o.on_time} of {o.judged} on time · {o.late} late · {o.overdue} overdue</p>
              <p className="text-[12px] text-stone-500">Not scored: {o.open} not yet due · {o.held} held for lab dip (still pending on the due date) · {o.no_date} with no date</p>
            </div>
            {data.customers.length > 0 && (
              <table className="w-full text-[13px]">
                <thead><tr className="border-b border-stone-800">{head("Customer")}{head("On time", true)}{head("Late", true)}{head("Overdue", true)}{head("Held", true)}{head("Score", true)}</tr></thead>
                <tbody>
                  {data.customers.map(c => (
                    <tr key={c.customerId} className={`border-b border-stone-800/60 cursor-pointer hover:bg-stone-800/50 ${only === c.customer ? "bg-emerald-500/10" : ""}`} onClick={e => openRow(e, () => setCustomer(only === c.customer ? null : c.customer))}>
                      <td className={`${cell} text-stone-200`}><button type="button" aria-pressed={only === c.customer} onClick={() => setCustomer(only === c.customer ? null : c.customer)} className="text-left hover:text-sky-400 hover:underline">{c.customer}</button></td>
                      {[c.on_time, c.late, c.overdue, c.held].map((v, i) => <td key={i} className={`${cell} text-right tabular-nums text-stone-300`}>{v}</td>)}
                      <td className={`${cell} text-right tabular-nums text-stone-200`}>{pct(c.pct)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {only && <p className="text-[12px] text-stone-300">Showing the dye lots of {only}. <button type="button" onClick={() => setCustomer(null)} className="text-sky-400 hover:underline">Show all customers</button></p>}
            {lots.length === 0 ? <p className={t.secondary}>No dye lots in this period.</p> : (
              <table className="w-full text-[13px]">
                <thead><tr className="border-b border-stone-800">{head("Dye lot")}{head("Customer")}{head("Colour")}{head("Due")}{head("Delivered")}{head("Status")}{head("Days late", true)}</tr></thead>
                <tbody>
                  {lots.map(l => (
                    <tr key={l.id} className="border-b border-stone-800/60 cursor-pointer hover:bg-stone-800/50" onClick={e => openRow(e, () => router.push(`/supply-chain/dye-lots/${l.id}`))}>
                      <td className={cell}><Link href={`/supply-chain/dye-lots/${l.id}`} className="font-mono text-stone-200 hover:underline">{l.dyeLotNo}</Link></td>
                      <td className={`${cell} text-stone-300`}>{l.customer}</td>
                      <td className={`${cell} text-stone-300`}>{l.shade}</td>
                      <td className={`${cell} text-stone-300`}>{l.expectedDate ? formatDate(l.expectedDate) : "—"}</td>
                      <td className={`${cell} text-stone-300`}>{l.finalDate ? formatDate(l.finalDate) : "—"}</td>
                      <td className={`${cell} ${TONE[l.status] ?? "text-stone-400"}`}>{ON_TIME_LABELS[l.status]}</td>
                      <td className={`${cell} text-right tabular-nums text-stone-300`}>{l.daysLate && l.status !== "on_time" ? l.daysLate : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </div>
    </div>
  );
}
