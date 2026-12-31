"use client";

/**
 * Dyehouse dashboard: exceptions first. "Before it happens" is what is planned and can still be put right;
 * "Needs a decision" is what has already happened. Colour marks only what is wrong.
 */

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { RefreshCw } from "lucide-react";
import { th } from "@/components/form-kit";
import { LateStrip } from "@/components/late/strip";
import { ShadeDot } from "@/components/shade-name";
import { JOB_STAGES, JOB_STAGE_LABELS } from "@/lib/dyeing/job-flow";
import type { Job } from "@/lib/dyeing/job-flow-server";
import { fmt, formatDateShort, localToday } from "@/lib/format";

type B = { id: string; batchNo: string | null; machine: string; customer: string | null; qty: number; uom: string | null; day: string | null };
type Data = {
  rft: { judged: number; right: number; rftPct: number | null };
  capacity: { id: string; name: string; bookedHours: number; availableHours: number | null; usedPct: number | null; overDays: string[] }[];
  overdue: B[]; unscheduled: B[]; noFormula: B[];
  runningLong: (B & { hours: number; expected: number })[];
  quality: (B & { quality: string })[];
  overLoss: { lotId: string; lotNo: string | null; theirLotNo: string | null; customer: string | null; item: string; lossPct: number | null; tolerancePct: number | null; over: number; uom: string | null }[];
  shortages: { itemId: string; name: string; uom: string | null; needed: number; free: number; short: number; batches: string[] }[];
  expiring: { lotId: string; lotNo: string | null; name: string; uom: string | null; qty: number; expiryDate: string; risk: "expired" | "soon" }[];
  toDeliver: { key: string; customer: string; batchNo: string | null; lotNo: string | null; theirLotNo: string | null; item: string; qty: number; uom: string | null }[];
  toInvoice: { id: string; deliveryNo: string | null; date: string; customer: string | null; qty: number }[];
  promises: { lotId: string; lot: string; customer: string; item: string; shade: string | null; qty: number; uom: string | null; promisedDate: string; risk: "late" | "planned-after" | "soon"; stands: string }[];
};

type Tone = { colour?: string | null; depth?: string | null };
const RISK = { late: ["text-rose-400", "Late"], "planned-after": ["text-rose-400", "Planned after the Expected Completion Date"], soon: ["text-amber-400", "Due soon"] } as const;

const q = (n: number, uom: string | null) => `${fmt.weight(n)} ${uom ?? ""}`.trim();

export function DyehouseDashboard() {
  const [data, setData] = useState<Data | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [jobs, setJobs] = useState<{ jobs: Job[]; waiting: ({ freeKg: number } & Tone)[]; ordered?: ({ toCome: number } & Tone)[] } | null>(null);

  useEffect(() => {
    let live = true;
    setData(null); setErr(null);
    fetch(`/api/production/dyehouse?today=${localToday()}&tz=${new Date().getTimezoneOffset()}`).then(async r => {
      const d = await r.json().catch(() => null);
      if (!live) return;
      if (r.ok && d?.capacity) setData(d); else setErr(d?.error || "Could not prepare the dashboard.");
    }).catch(() => live && setErr("Could not prepare the dashboard."));
    // The stage strip is extra: without it the exceptions below still stand.
    fetch("/api/customer-stock/jobs").then(r => (r.ok ? r.json() : null)).then(d => { if (live && d?.jobs) setJobs(d); }).catch(() => {});
    return () => { live = false; };
  }, [tick]);

  const booked = data?.capacity.reduce((s, c) => s + (c.availableHours == null ? 0 : c.bookedHours), 0) ?? 0;
  const available = data?.capacity.reduce((s, c) => s + (c.availableHours ?? 0), 0) ?? 0;
  const overDays = data?.capacity.reduce((s, c) => s + c.overDays.length, 0) ?? 0;

  const decisions = !!data && [data.runningLong, data.quality, data.overLoss, data.toDeliver, data.toInvoice].some(x => x.length > 0);

  const batchRows = (rows: B[]) => rows.map(b => [<span key="n" className="font-mono text-stone-200">{b.batchNo}</span>, b.machine, b.customer ?? "Our own stock", q(b.qty, b.uom), b.day ? formatDateShort(b.day) : "—"]);
  const BATCH = ["Batch", "Machine", "Customer", "Quantity", "Planned day"];

  return (
    <div className="flex flex-col h-[calc(100vh-44px)]">
      <div className="px-6 py-4 border-b border-stone-800 bg-stone-950 flex-shrink-0 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-[20px] font-semibold text-white tracking-tight">Dyehouse dashboard</h1>
          <p className="text-[13px] text-stone-400 mt-0.5">What needs someone: first what can still be put right, then what has already happened.</p>
        </div>
        <button onClick={() => setTick(x => x + 1)} title="Refresh" className="p-2 rounded-lg hover:bg-stone-800 text-stone-500"><RefreshCw size={15} className={!data && !err ? "animate-spin" : ""} /></button>
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-4">
        <div className="mx-auto w-full max-w-[1400px] space-y-6">
          {err ? <p className="text-[13px] text-rose-400">{err}</p> : !data ? <p className="text-[13px] text-stone-500">Preparing…</p> : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <Tile label="Machine time taken, next 7 days" value={available ? `${Math.round((booked / available) * 100)} %` : "—"}
                  sub={available ? `${fmt.qty(booked)} of ${fmt.qty(available)} hours` : "Set the hours each machine runs under Machines"} share={available ? booked / available : null} />
                <Tile label="Over-booked machine days" value={String(overDays)} sub="In the next 7 days" bad={overDays > 0} />
                <Tile label="Right first time, last 30 days" value={data.rft.rftPct == null ? "—" : `${Math.round(data.rft.rftPct)} %`} sub={`${data.rft.right} of ${data.rft.judged} batches`} share={data.rft.rftPct == null ? null : data.rft.rftPct / 100} />
                <Tile label="Delivered, not yet invoiced" value={String(data.toInvoice.length)} sub="Deliveries" bad={data.toInvoice.length > 0} />
              </div>

              <LateStrip />
              {jobs && <Stages jobs={jobs.jobs} waiting={jobs.waiting} ordered={jobs.ordered ?? []} />}

              <h2 className="text-[13px] font-semibold uppercase tracking-wider text-stone-500">Can still be put right</h2>
              <Section title="Expected Completion Date: late or at risk" href="/supply-chain/customer-stock" link="Job cards" count={data.promises.length}
                head={["Customer", "Lot", "Colour", "Still here", "Expected Completion Date", "Where it stands", "Risk"]}
                rows={data.promises.map(p => [p.customer, p.lot, p.shade ?? "—", q(p.qty, p.uom), formatDateShort(p.promisedDate), p.stands,
                  <span key="r" className={RISK[p.risk][0]}>{RISK[p.risk][1]}</span>])} />
              <Section title="Machine capacity, next 7 days" href="/supply-chain/schedule" link="Open schedule" head={["Machine", "Hours planned", "Hours available", "Taken", "Over-booked days"]}
                rows={data.capacity.map(c => [c.name, fmt.qty(c.bookedHours), c.availableHours == null ? "not set" : fmt.qty(c.availableHours), c.usedPct == null ? "—" : <span key="u" className="inline-flex w-36 items-center justify-end gap-2"><Bar share={c.usedPct / 100} over={c.overDays.length > 0} /><span className="w-12 shrink-0">{c.usedPct} %</span></span>,
                  c.overDays.length ? <span key="o" className="text-rose-400">{c.overDays.map(d => formatDateShort(d)).join(", ")}</span> : "—"])} />
              <Section title="Dyes and chemicals short for planned batches" href="/supply-chain/my-work?role=buyer" link="Order what is short" count={data.shortages.length}
                head={["Ingredient", "Needed (7 days)", "Free", "Short by", "Batches"]}
                rows={data.shortages.map(s => [s.name, q(s.needed, s.uom), q(s.free, s.uom), <span key="s" className="text-rose-400">{q(s.short, s.uom)}</span>, s.batches.join(", ")])} />
              <Section title="Dyes and chemicals expired or expiring within 30 days" href="/supply-chain/adjustments" link="Stock adjustments" count={data.expiring.length}
                head={["Ingredient", "Lot", "In stock", "Expiry date", "State"]}
                rows={data.expiring.map(x => [x.name, <span key="l" className="font-mono">{x.lotNo}</span>, q(x.qty, x.uom), formatDateShort(x.expiryDate),
                  <span key="s" className={x.risk === "expired" ? "text-rose-400" : "text-amber-400"}>{x.risk === "expired" ? "Expired" : "Expiring soon"}</span>])} />
              <Section title="Planned day has passed" href="/supply-chain/schedule" link="Re-plan" count={data.overdue.length} head={BATCH} rows={batchRows(data.overdue)} />
              <Section title="No formula chosen yet" href="/supply-chain/loads" link="Machine batches" count={data.noFormula.length} head={BATCH} rows={batchRows(data.noFormula)} />
              <Section title="No day set" href="/supply-chain/schedule" link="Plan them" count={data.unscheduled.length} head={BATCH} rows={batchRows(data.unscheduled)} />

              {decisions && <h2 className="text-[13px] font-semibold uppercase tracking-wider text-stone-500">Needs a decision</h2>}
              <Section title="Running longer than the usual time" href="/supply-chain/loads" link="Machine batches" count={data.runningLong.length}
                head={["Batch", "Machine", "Customer", "Running", "Usual"]}
                rows={data.runningLong.map(b => [b.batchNo, b.machine, b.customer ?? "Our own stock", <span key="h" className="text-amber-400">{fmt.qty(b.hours)} h</span>, `${fmt.qty(b.expected)} h`])} />
              <Section title="Held or failed on quality, not run again" href="/supply-chain/loads" link="Machine batches" count={data.quality.length}
                head={["Batch", "Machine", "Customer", "Quantity", "Result"]}
                rows={data.quality.map(b => [b.batchNo, b.machine, b.customer ?? "Our own stock", q(b.qty, b.uom), <span key="r" className="text-rose-400">{b.quality}</span>])} />
              <Section title="Loss above tolerance, no claim recorded" href="/supply-chain/loss-claims" link="Loss claims" count={data.overLoss.length}
                head={["Lot", "Customer", "Goods", "Loss", "Over tolerance by"]}
                rows={data.overLoss.map(r => [`${r.lotNo ?? ""}${r.theirLotNo ? ` (${r.theirLotNo})` : ""}`, r.customer ?? "Our own stock", r.item, `${fmt.qty(r.lossPct ?? 0)} % (allowed ${fmt.qty(r.tolerancePct ?? 0)} %)`, <span key="o" className="text-amber-400">{q(r.over, r.uom)}</span>])} />
              <Section title="Finished and ready to deliver" href="/supply-chain/customer-deliveries" link="Deliveries" count={data.toDeliver.length}
                head={["Customer", "Lot", "Batch", "Goods", "Ready"]}
                rows={data.toDeliver.map(r => [r.customer, `${r.lotNo ?? ""}${r.theirLotNo ? ` (${r.theirLotNo})` : ""}`, r.batchNo, r.item, q(r.qty, r.uom)])} />
              <Section title="Delivered, not yet invoiced" href="/supply-chain/customer-deliveries" link="Create invoices" count={data.toInvoice.length}
                head={["Delivery", "Customer", "Date", "Quantity"]}
                rows={data.toInvoice.map(d => [d.deliveryNo, d.customer, formatDateShort(d.date), fmt.weight(d.qty)])} />
              <Clear checks={[
                [data.promises, "completion dates"], [data.shortages, "dye and chemical stock"], [data.expiring, "expiry dates"], [data.overdue, "planned days"],
                [data.noFormula, "formulas"], [data.unscheduled, "scheduling"], [data.runningLong, "running time"], [data.quality, "quality holds"],
                [data.overLoss, "process loss"], [data.toDeliver, "deliveries"], [data.toInvoice, "invoicing"],
              ]} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** `share` = the figure as a part of a whole, drawn as a bar under it. */
function Tile({ label, value, sub, bad, share }: { label: string; value: string; sub: string; bad?: boolean; share?: number | null }) {
  return (
    <div className="rounded-lg border border-stone-800 bg-card px-4 py-3">
      <p className="text-[12px] text-stone-400">{label}</p>
      <p className={`text-[28px] leading-tight font-semibold tabular-nums ${bad ? "text-amber-400" : "text-stone-100"}`}>{value}</p>
      {share != null && <Bar share={share} />}
      <p className="text-[12px] text-stone-500">{sub}</p>
    </div>
  );
}

function Bar({ share, over }: { share: number; over?: boolean }) {
  return <span aria-hidden className="my-1.5 block h-1.5 w-full overflow-hidden rounded-full bg-stone-800"><span className={`block h-full rounded-full ${over || share > 1 ? "bg-rose-500" : "bg-sky-500"}`} style={{ width: `${Math.min(100, Math.max(0, share * 100))}%` }} /></span>;
}

/** How many jobs stand at each stage; opens the Job Board. */
function Stages({ jobs, waiting, ordered }: { jobs: Job[]; waiting: ({ freeKg: number } & Tone)[]; ordered: ({ toCome: number } & Tone)[] }) {
  return (
    <section>
      <div className="flex items-baseline justify-between gap-3 mb-1">
        <h2 className="text-[15px] font-semibold text-stone-100">Where the work is</h2>
        <Link href="/supply-chain/jobs" className="text-[12px] text-sky-400 hover:underline shrink-0">Open the job board</Link>
      </div>
      <Link href="/supply-chain/jobs" className="flex overflow-x-auto rounded-lg border border-stone-800 bg-card divide-x divide-stone-800 hover:border-stone-700">
        {JOB_STAGES.filter(s => s !== "closed").map(s => {
          const here = jobs.filter(j => j.flow.stage === s), count = s === "ordered" ? ordered.length : s === "waiting" ? waiting.length : here.length;
          const kg = s === "ordered" ? ordered.reduce((t, o) => t + o.toCome, 0) : s === "waiting" ? waiting.reduce((t, l) => t + l.freeKg, 0) : here.reduce((t, j) => t + j.kg, 0);
          const tones: Tone[] = s === "ordered" ? ordered : s === "waiting" ? waiting : here;
          const dots = [...new Map(tones.filter(x => x.colour).map(x => [`${x.depth} ${x.colour}`, x])).entries()].slice(0, 7);
          return (
            <span key={s} className="flex-1 min-w-[104px] px-3 py-2.5">
              <span className="block text-[12px] text-stone-400">{JOB_STAGE_LABELS[s]}</span>
              <span className={`block text-[20px] leading-tight font-semibold tabular-nums ${count ? "text-stone-100" : "text-stone-500"}`}>{count}</span>
              <span className="block text-[11px] text-stone-500 tabular-nums">{count ? `${fmt.weight(kg)} kg` : "\u00a0"}</span>
              {dots.length > 0 && <span className="mt-1 flex -space-x-1">{dots.map(([k, x]) => <ShadeDot key={k} colour={x.colour} depth={x.depth} size={14} />)}</span>}
            </span>
          );
        })}
      </Link>
    </section>
  );
}

function Clear({ checks }: { checks: [unknown[], string][] }) {
  const fine = checks.filter(([rows]) => !rows.length).map(([, name]) => name);
  return fine.length ? <p className="text-[13px] text-stone-400"><span className="text-emerald-400 font-semibold">All clear:</span> {fine.join(", ")}.</p> : null;
}

/** Draws nothing when there is nothing to say: <Clear> says in one place what is fine. */
function Section({ title, head, rows, href, link, count }: { title: string; head: string[]; rows: ReactNode[][]; href: string; link: string; count?: number }) {
  if (!rows.length) return null;
  return (
    <section>
      <div className="flex items-baseline justify-between gap-3 mb-1">
        <h3 className="text-[15px] font-semibold text-stone-100">{title}{count ? <span className="ml-2 text-[13px] text-amber-400 tabular-nums">{count}</span> : null}</h3>
        <Link href={href} className="text-[12px] text-sky-400 hover:underline shrink-0">{link}</Link>
      </div>
      <div className="rounded-lg border border-stone-800 overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead><tr className="border-b border-stone-800">{head.map((h, i) => <th key={h} className={`${th} ${i >= 3 ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={i} className="border-b border-stone-800/60 last:border-0">{r.map((c, j) => <td key={j} className={`px-2.5 py-1.5 text-stone-300 ${j >= 3 ? "text-right tabular-nums" : ""}`}>{c}</td>)}</tr>
            ))}</tbody>
          </table>
      </div>
    </section>
  );
}
