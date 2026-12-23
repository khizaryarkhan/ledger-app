"use client";

/**
 * Customer stock statement and goods in process. The statement is what one customer's goods did over a period, lot by lot, in quantity and
 * lot numbers only: held at the start, received, converted, handed back, lost in processing, held at the end. Goods in process is where the
 * goods still held are in the work right now. Both are read-only and come from the movements, deliveries and loads already recorded.
 */

import { useEffect, useState } from "react";
import { Printer } from "lucide-react";
import { Field, SelectField, controlInset, th, t } from "@/components/form-kit";
import { fmt, localToday } from "@/lib/format";

type Totals = { uom: string; opening: number; received: number; converted: number; other: number; delivered: number; loss: number; closing: number; rework: number; reworkLoss: number };
type Row = {
  lotId: string; lotNo: string | null; sourceLotNo: string | null; descriptor: string | null; itemName: string; uom: string | null;
  opening: number; received: number; converted: number; other: number; deliveredOut: number; loss: number; closing: number; balances: boolean; rework: number; reworkLoss: number;
};
type Statement = { customer: { id: string; name: string }; from: string; to: string; rows: Row[]; totals: Totals[]; balanced: boolean; unbalanced: number };
type WipRow = { lotId: string; lotNo: string | null; sourceLotNo: string | null; partyName: string | null; itemName: string; uom: string | null; held: number; awaiting: number; planned: number; running: number; finished: number; unexplained: number };
type WipTotal = { uom: string; held: number; awaiting: number; planned: number; running: number; finished: number; unexplained: number };

const num = "px-2.5 py-1.5 text-right tabular-nums";
const q = (n: number) => (Math.abs(n) < 1e-9 ? <span className="text-stone-600">—</span> : fmt.qty(n));

export function CustomerStatementPage() {
  const [tab, setTab] = useState<"statement" | "wip">("statement");
  const [parties, setParties] = useState<{ id: string; name: string }[]>([]);
  const [partyId, setPartyId] = useState("");
  const [from, setFrom] = useState(() => `${localToday().slice(0, 8)}01`);
  const [to, setTo] = useState(() => localToday());
  const [st, setSt] = useState<Statement | null>(null);
  const [wip, setWip] = useState<{ rows: WipRow[]; totals: WipTotal[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/customers").then(r => r.json()).then(d => setParties(Array.isArray(d) ? d.map((p: any) => ({ id: p.id, name: p.name })).sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name)) : [])).catch(() => {});
  }, []);

  useEffect(() => {
    if (tab !== "statement") return;
    setSt(null); setErr(null);
    if (!partyId) return;
    let live = true;
    fetch(`/api/customer-stock/statement?partyId=${partyId}&from=${from}&to=${to}`).then(async r => {
      const d = await r.json().catch(() => null);
      if (!live) return;
      if (r.ok && d?.rows) setSt(d); else setErr(d?.error || "Could not prepare the statement.");
    }).catch(() => live && setErr("Could not prepare the statement."));
    return () => { live = false; };
  }, [tab, partyId, from, to]);

  useEffect(() => {
    if (tab !== "wip") return;
    setWip(null);
    let live = true;
    fetch(`/api/customer-stock/wip${partyId ? `?partyId=${partyId}` : ""}`).then(r => r.json()).then(d => { if (live) setWip(d?.rows ? d : { rows: [], totals: [] }); }).catch(() => live && setWip({ rows: [], totals: [] }));
    return () => { live = false; };
  }, [tab, partyId]);

  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0">
        <h1 className="text-[20px] font-semibold text-white tracking-tight">Customer stock statement</h1>
        <p className="text-[13px] text-stone-400 mt-0.5">What your customers' goods did while with you, in quantity and lot numbers only. Nothing here is a value of yours.</p>
        <div className="flex flex-wrap items-end gap-4 mt-3">
          <div className="w-64"><Field label="Customer"><SelectField inset value={partyId} onChange={e => setPartyId(e.target.value)}><option value="">{tab === "wip" ? "All customers" : "Choose…"}</option>{parties.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</SelectField></Field></div>
          {tab === "statement" && <>
            <div className="w-40"><Field label="From"><input type="date" className={controlInset} value={from} onChange={e => setFrom(e.target.value)} /></Field></div>
            <div className="w-40"><Field label="To"><input type="date" className={controlInset} value={to} onChange={e => setTo(e.target.value)} /></Field></div>
            {st && <a href={`/print/customer-stock-statement?partyId=${partyId}&from=${from}&to=${to}`} target="_blank" rel="noopener noreferrer" className="h-8 inline-flex items-center gap-1.5 px-3 rounded-lg border border-stone-700 text-[12px] text-stone-300 hover:border-stone-500"><Printer size={14} /> Print</a>}
          </>}
          <div className="flex rounded-lg border border-stone-800 overflow-hidden text-[12px] ml-auto">
            <button onClick={() => setTab("statement")} className={`px-3 py-1.5 ${tab === "statement" ? "bg-stone-800 text-stone-100" : "text-stone-400 hover:text-stone-200"}`}>Statement</button>
            <button onClick={() => setTab("wip")} className={`px-3 py-1.5 ${tab === "wip" ? "bg-stone-800 text-stone-100" : "text-stone-400 hover:text-stone-200"}`}>Goods in process</button>
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4">
        {tab === "statement" ? (
          !partyId ? <p className={t.secondary}>Choose a customer to see what their goods did in the period.</p>
          : err ? <p className="text-[13px] text-rose-400">{err}</p>
          : !st ? <p className="text-[13px] text-stone-500">Preparing…</p>
          : st.rows.length === 0 ? <p className={t.secondary}>Nothing was held, received or handed back for {st.customer.name} between these dates.</p>
          : (
            <div className="space-y-3">
              {!st.balanced && <div className="rounded-lg border border-amber-700/60 px-3 py-2 text-[13px] text-amber-300">{st.unbalanced} lot{st.unbalanced === 1 ? "" : "s"} below do not add up to what the lot actually holds. The records disagree: check those lots before sending this statement.</div>}
              <div className="rounded-lg border border-stone-800 overflow-x-auto">
                <table className="w-full text-[12px]">
                  <thead><tr className="border-b border-stone-800">
                    <th className={th}>Your lot</th><th className={th}>Our lot</th><th className={th}>Item</th><th className={`${th} text-right`}>Held at start</th><th className={`${th} text-right`}>Received</th><th className={`${th} text-right`}>Returned for rework</th>
                    <th className={`${th} text-right`}>Converted</th><th className={`${th} text-right`}>Handed back</th><th className={`${th} text-right`}>Process loss</th><th className={`${th} text-right`}>Rework loss</th><th className={`${th} text-right`}>Held at end</th><th className="w-6" />
                  </tr></thead>
                  <tbody>
                    {st.rows.map(r => (
                      <tr key={r.lotId} className="border-b border-stone-800/60 last:border-0">
                        <td className="px-2.5 py-1.5 text-stone-200">{r.sourceLotNo ?? "—"}{r.descriptor ? <div className="text-[11px] text-stone-500">{r.descriptor}</div> : null}</td>
                        <td className="px-2.5 py-1.5 font-mono text-stone-400">{r.lotNo}</td>
                        <td className="px-2.5 py-1.5 text-stone-300">{r.itemName}<span className="text-stone-600"> · {r.uom}</span></td>
                        <td className={`${num} text-stone-300`}>{q(r.opening)}</td><td className={`${num} text-stone-300`}>{q(r.received)}</td><td className={`${num} text-stone-300`}>{q(r.rework)}</td>
                        <td className={`${num} text-stone-300`}>{q(r.converted + r.other)}</td><td className={`${num} text-stone-200`}>{q(r.deliveredOut)}</td>
                        <td className={`${num} text-stone-400`}>{q(r.loss)}</td><td className={`${num} text-stone-400`}>{q(r.reworkLoss)}</td><td className={`${num} text-stone-100 font-medium`}>{q(r.closing)}</td>
                        <td className="px-1 text-center">{r.balances ? null : <span title="Does not add up to what the lot holds" className="text-amber-400">!</span>}</td>
                      </tr>
                    ))}
                    {st.totals.map(tt => (
                      <tr key={tt.uom} className="border-t border-stone-700 bg-stone-900/40 font-medium">
                        <td className="px-2.5 py-1.5 text-stone-300" colSpan={3}>Total{tt.uom ? ` (${tt.uom})` : ""}</td>
                        <td className={`${num} text-stone-200`}>{q(tt.opening)}</td><td className={`${num} text-stone-200`}>{q(tt.received)}</td><td className={`${num} text-stone-200`}>{q(tt.rework)}</td><td className={`${num} text-stone-200`}>{q(tt.converted + tt.other)}</td>
                        <td className={`${num} text-stone-100`}>{q(tt.delivered)}</td><td className={`${num} text-stone-300`}>{q(tt.loss)}</td><td className={`${num} text-stone-300`}>{q(tt.reworkLoss)}</td><td className={`${num} text-stone-100`}>{q(tt.closing)}</td><td />
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className={t.hint}>Held at end = held at start + received + returned for rework + converted − handed back − process loss − rework loss. Process loss is the share of the loss released with the goods handed back. Converted is goods moved between lots by re-lotting or merging.</p>
            </div>
          )
        ) : !wip ? <p className="text-[13px] text-stone-500">Loading…</p> : wip.rows.length === 0 ? <p className={t.secondary}>No customer goods are held right now.</p> : (
          <div className="space-y-3">
            <div className="rounded-lg border border-stone-800 overflow-x-auto">
              <table className="w-full text-[12px]">
                <thead><tr className="border-b border-stone-800">
                  <th className={th}>Customer</th><th className={th}>Your lot</th><th className={th}>Our lot</th><th className={th}>Item</th><th className={`${th} text-right`}>Held</th>
                  <th className={`${th} text-right`}>Awaiting processing</th><th className={`${th} text-right`}>Planned</th><th className={`${th} text-right`}>Running</th><th className={`${th} text-right`}>Finished, waiting to hand back</th>
                </tr></thead>
                <tbody>
                  {wip.rows.map(r => (
                    <tr key={r.lotId} className="border-b border-stone-800/60 last:border-0">
                      <td className="px-2.5 py-1.5 text-stone-200">{r.partyName}</td><td className="px-2.5 py-1.5 text-stone-300">{r.sourceLotNo ?? "—"}</td><td className="px-2.5 py-1.5 font-mono text-stone-400">{r.lotNo}</td>
                      <td className="px-2.5 py-1.5 text-stone-300">{r.itemName}<span className="text-stone-600"> · {r.uom}</span></td>
                      <td className={`${num} text-stone-100 font-medium`}>{q(r.held)}</td><td className={`${num} text-stone-300`}>{q(r.awaiting)}</td><td className={`${num} text-stone-300`}>{q(r.planned)}</td>
                      <td className={`${num} text-sky-400`}>{q(r.running)}</td><td className={`${num} text-emerald-400`}>{q(r.finished)}{r.unexplained > 0 ? <div className="text-[11px] text-amber-400">records disagree by {fmt.qty(r.unexplained)}</div> : null}</td>
                    </tr>
                  ))}
                  {wip.totals.map(tt => (
                    <tr key={tt.uom} className="border-t border-stone-700 bg-stone-900/40 font-medium">
                      <td className="px-2.5 py-1.5 text-stone-300" colSpan={4}>Total{tt.uom ? ` (${tt.uom})` : ""}</td>
                      <td className={`${num} text-stone-100`}>{q(tt.held)}</td><td className={`${num} text-stone-200`}>{q(tt.awaiting)}</td><td className={`${num} text-stone-200`}>{q(tt.planned)}</td><td className={`${num} text-stone-200`}>{q(tt.running)}</td><td className={`${num} text-stone-200`}>{q(tt.finished)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className={t.hint}>Right now, not as at a date. Finished goods include their share of the process loss until they are handed back. A lot with a batch planned or running is held for it, so it cannot be used for anything else.</p>
          </div>
        )}
      </div>
    </div>
  );
}
