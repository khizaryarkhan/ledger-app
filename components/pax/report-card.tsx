"use client";

/**
 * One dye house report in the chat: its period, filters and age said on the card, a table or chart, the records behind every row, and
 * export and save. Opened again later it is worked out afresh, so nobody reads an old figure as today's or one they may no longer see.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { BarChart3, ChevronDown, LineChart, Loader2, PieChart, RefreshCw, Table2 } from "lucide-react";
import { useData } from "@/components/data-provider";
import { ReportExportMenu } from "@/components/report-export-menu";
import { SaveReportCard } from "@/components/pax-saved-reports";
import { Bars, Line, Pie, chartsFor, openingFigure, pairOf } from "@/components/pax/charts";
import { exportOf } from "@/components/pax/export";
import { shown } from "@/components/pax/format";
import { formatDateShort, localToday } from "@/lib/format";
import { AGENTS } from "@/lib/pax/dyeing/agents";
import { describeReport, type AgentId, type ReportRequest, type View } from "@/lib/pax/dyeing/catalog";
import type { Report } from "@/lib/pax/dyeing/engine";
import { clockIn } from "@/lib/dyeing/morning";

export async function readReport(report: ReportRequest): Promise<Report> {
  const r = await fetch("/api/pax-console/dyeing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ report, today: localToday(), tz: new Date().getTimezoneOffset() }) }).catch(() => null);
  const d = await r?.json().catch(() => null);
  if (!r?.ok || !d?.columns) throw new Error(d?.error || "Could not work out this report.");
  return d;
}
const when = (iso: string) => { const d = new Date(iso); return `${formatDateShort(d)}, ${d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`; };
const ICON = { table: Table2, bar: BarChart3, line: LineChart, pie: PieChart };
const NAME = { table: "Table", bar: "Bars", line: "Trend", pie: "Shares" };
const RIGHT = new Set(["int", "qty", "hours", "percent", "money", "rate"]);

/** The day it was asked, where the person is: "so far" and "this week" are read from it when it is saved. */
const dayOf = (at?: string) => (at && clockIn(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", new Date(at))?.day) || localToday();

export function PaxReport({ request, report, askedAt, onSaved }: { request: ReportRequest; report?: Report; askedAt?: string; onSaved?: () => void }) {
  const { orgSettings } = useData();
  const [r, setR] = useState<Report | null>(report ?? null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [measure, setMeasure] = useState<string | null>(null);
  const [behind, setBehind] = useState<{ row: number; name: string; report: Report | null; err: string } | null>(null);
  const [saving, setSaving] = useState(false);

  async function load() {
    setBusy(true); setErr(""); setBehind(null);
    try { setR(await readReport(request)); } catch (e) { setErr(e instanceof Error ? e.message : "Could not work out this report."); } finally { setBusy(false); }
  }
  useEffect(() => { if (!report) load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);
  const title = describeReport(request);
  if (!r) return (
    <div className="w-full rounded-lg border border-stone-700 px-4 py-3 text-[13px] text-stone-300">
      <b className="text-stone-100">{title}</b>{err ? <p role="alert" className="mt-1 text-rose-400">{err} <button type="button" className="text-sky-400 hover:underline" onClick={load}>Try again</button></p> : <p className="mt-1 inline-flex items-center gap-2 pl-2 text-stone-400"><Loader2 size={13} className="animate-spin" /> Reading today's figures…</p>}
    </div>
  );

  const figures = r.columns.filter(c => RIGHT.has(c.kind) && !["before", "change", "change_pct"].includes(c.key)), one = figures.find(c => c.key === measure) ?? openingFigure(r, figures);
  const charts = one ? chartsFor(r, one) : [], now: View = view ?? r.view, kpi = now === "kpi" && r.rows.length === 1, pick = charts.includes(now as "bar") ? now : "table", m = one ? r.columns.indexOf(one) : 0;
  async function open(row: number) {
    const x = r!.rows[row];
    if (!x?.drill) return;
    if (behind?.row === row) return setBehind(null);
    const name = Object.values(x.drill).flat().join(", ");
    setBehind({ row, name, report: null, err: "" });
    const { groupBy: _g, view: _v, compare: _c, sort: _s, limit: _l, ...rest } = r!.request;
    try {
      const got = await readReport({ ...rest, filters: { ...rest.filters, ...x.drill }, exact: [...new Set([...(rest.exact ?? []), ...Object.keys(x.drill)])], limit: 100, view: "table" });
      setBehind(b => (b?.row === row ? { ...b, report: got } : b));
    } catch (e) { setBehind(b => (b?.row === row ? { ...b, err: e instanceof Error ? e.message : "Could not open these." } : b)); }
  }

  return (
    <section aria-label={r.title} className="w-full rounded-lg border border-stone-700 bg-card">
      <header className="flex flex-wrap items-start gap-3 border-b border-stone-800 px-4 py-3">
        <div className="min-w-0 flex-1 basis-72">
          <h3 className="text-[15px] font-semibold text-stone-100">{r.title}</h3>
          <p className="text-[12px] text-stone-400">
            {r.from && r.to ? `${formatDateShort(r.from)} to ${formatDateShort(r.to)}` : r.from ? `Due from ${formatDateShort(r.from)}` : r.to ? `Due by ${formatDateShort(r.to)}` : "As it stands now"}
            {r.previous && ` · against ${formatDateShort(r.previous.from)} to ${formatDateShort(r.previous.to)}`}
            {r.filters.map(f => ` · ${f.label}: ${f.values.join(", ")}`).join("")}
          </p>
          <p className="text-[11px] text-stone-500">Data as of {when(r.refreshedAt)} · {r.records} source record{r.records === 1 ? "" : "s"} · {AGENTS[r.agent as AgentId]?.name} agent</p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {charts.length > 0 && (["table", ...charts] as const).map(v => { const I = ICON[v]; return <button key={v} type="button" aria-pressed={(kpi ? "" : pick) === v} title={NAME[v]} aria-label={NAME[v]} onClick={() => setView(v)} className={`rounded-md p-1.5 ${(kpi ? "" : pick) === v ? "bg-stone-700 text-stone-100" : "text-stone-400 hover:bg-stone-800"}`}><I size={15} /></button>; })}
          {pick !== "table" && figures.length > 1 && <select aria-label="Figure to show" value={one?.key} onChange={e => setMeasure(e.target.value)} className="h-8 rounded-md bg-stone-800 px-2 text-[12px] text-stone-200 ring-1 ring-stone-700">{figures.filter(c => chartsFor(r, c).length).map(c => <option key={c.key} value={c.key}>{c.label}</option>)}</select>}
          <button type="button" onClick={load} disabled={busy} title="Read again" aria-label="Read again" className="rounded-md p-1.5 text-stone-400 hover:bg-stone-800"><RefreshCw size={14} className={busy ? "animate-spin" : ""} /></button>
          <ReportExportMenu model={r.rows.length ? exportOf(r, r.title, orgSettings?.displayName || "", when(r.refreshedAt)) : null} />
          {onSaved && <button type="button" onClick={() => setSaving(s => !s)} className="h-8 rounded-md px-2.5 text-[12px] text-stone-300 ring-1 ring-stone-700 hover:bg-stone-800">Save</button>}
        </div>
      </header>
      {err && <p role="alert" className="px-4 pt-3 text-[13px] text-rose-400">{err}</p>}
      {saving && onSaved && <div className="px-4 pt-3"><SaveReportCard offer={{ definition: { v: 2, report: r.request, dates: "rolling", on: dayOf(askedAt) }, about: r.title }} onSaved={onSaved} /></div>}
      <div className="px-4 py-3">
        {kpi ? <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{r.columns.map((c, i) => <div key={c.key} className="rounded-md border border-stone-800 px-3 py-2"><dt className="text-[12px] text-stone-400">{c.label}</dt><dd className="text-[20px] font-semibold tabular-nums text-stone-100">{shown(r.rows[0].cells[i], c)}</dd></div>)}</dl>
          : pick === "bar" ? <>{!pairOf(r, m) && <p className="mb-2 text-[12px] text-stone-400">{one?.label}</p>}<Bars r={r} m={m} onPick={open} /></> : pick === "line" ? <><p className="mb-2 text-[12px] text-stone-400">{one?.label}</p><Line r={r} m={m} /></> : pick === "pie" ? <><p className="mb-2 text-[12px] text-stone-400">{one?.label}</p><Pie r={r} m={m} onPick={open} /></>
          : r.rows.length > 0 && <Grid r={r} open={behind?.row ?? null} onOpen={open} />}
        {behind && (
          <div className="mt-3 rounded-md border border-stone-800 p-3">
            <p className="mb-2 text-[13px] text-stone-200"><b>Behind {behind.name}</b> <button type="button" className="ml-2 text-sky-400 hover:underline" onClick={() => setBehind(null)}>Close</button></p>
            {behind.err ? <p className="text-[13px] text-rose-400">{behind.err}</p> : behind.report ? <><Grid r={behind.report} open={null} />{behind.report.moreRows > 0 && <p className="mt-1 text-[12px] text-stone-400">{behind.report.moreRows} more are not shown.</p>}</> : <Loader2 size={14} className="animate-spin text-stone-500" />}
          </div>
        )}
        {r.notes.length > 0 && <ul className="mt-3 space-y-0.5 text-[12px] text-stone-400">{r.notes.map(n => <li key={n}>{n}</li>)}</ul>}
      </div>
    </section>
  );
}

function Grid({ r, open, onOpen }: { r: Report; open: number | null; onOpen?: (row: number) => void }) {
  const cls = (i: number) => (RIGHT.has(r.columns[i].kind) ? "text-right tabular-nums whitespace-nowrap" : r.columns[i].kind === "date" ? "whitespace-nowrap" : "");
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12px]">
        <thead><tr className="border-b border-stone-700">{r.columns.map((c, i) => <th key={c.key} className={`px-2 py-1.5 font-semibold text-stone-400 ${RIGHT.has(c.kind) ? "text-right" : "text-left"} ${cls(i)}`}>{c.label}</th>)}</tr></thead>
        <tbody>
          {r.rows.map((x, k) => (
            <tr key={k} className={`border-b border-stone-800/60 ${open === k ? "bg-stone-800" : ""}`}>{x.cells.map((v, i) => (
              <td key={i} className={`px-2 py-1.5 align-top text-stone-200 ${cls(i)}`}>
                {i === 0 && x.drill && onOpen ? <button type="button" aria-expanded={open === k} onClick={() => onOpen(k)} className="inline-flex items-center gap-1 text-left font-semibold text-stone-100 hover:underline" title="See the records behind this">{shown(v, r.columns[i])}<ChevronDown size={12} className={`text-stone-500 ${open === k ? "rotate-180" : ""}`} /></button>
                  : i === 0 && x.href ? <Link href={x.href} className="font-semibold text-sky-400 hover:underline">{shown(v, r.columns[i])}</Link>
                  : x.flag && r.columns[i].key.startsWith("variance") ? <span className={`font-semibold ${x.flag === "large" ? "text-rose-400" : "text-amber-400"}`} title={x.flag === "large" ? "More than 10 % from the standard" : "A small variance"}>{shown(v, r.columns[i])}</span> : shown(v, r.columns[i])}
              </td>
            ))}</tr>
          ))}
          {r.totals.map((x, k) => <tr key={`t${k}`} className="font-semibold text-stone-100">{x.cells.map((v, i) => <td key={i} className={`px-2 py-1.5 ${cls(i)}`}>{v == null && !RIGHT.has(r.columns[i].kind) ? "" : shown(v, r.columns[i])}</td>)}</tr>)}
        </tbody>
      </table>
    </div>
  );
}
