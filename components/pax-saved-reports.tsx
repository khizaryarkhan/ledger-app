"use client";

// Saved reports for the PAX Console ("just me"): the Save offer under an answer, and the list with Refresh.
// A saved report is a recipe; every Refresh runs it again under your own access and shows live figures.

import { useCallback, useEffect, useState } from "react";
import { Loader2, Mail, RefreshCw, Save, Trash2 } from "lucide-react";
import { PaxReport } from "@/components/pax/report-card";
import type { Report } from "@/lib/pax/dyeing/engine";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { ScheduleDrawer, type Schedule } from "@/components/pax/messages";
import { nextSend, sayWhen } from "@/lib/pax/messages";
import { clockIn } from "@/lib/dyeing/morning";
import { MAX_TITLE, type SavedDefinition } from "@/lib/pax/saved-reports";

export type ReportOffer = { definition: SavedDefinition; about: string };
type Listed = { id: string; title: string; about: string | null; needsAttention: boolean; lastRunAt: string | null; dates: "fixed" | "rolling" | null; schedule: Schedule | null };
const upcoming = (s: Schedule) => { const at = clockIn(s.timeZone ?? "UTC", new Date()); return at ? nextSend(s, at) : null; };
type RunResult = { title: string; about: string; dates: string; ranOn: string; result: Record<string, unknown>; dyeing?: Report };

async function call<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  try {
    const r = await fetch(url, init);
    const j = await r.json().catch(() => ({}));
    return r.ok ? { ok: true, data: j as T } : { ok: false, error: String((j as { error?: string }).error ?? "Something went wrong.") };
  } catch { return { ok: false, error: "Could not reach the server. Try again." }; }
}

/** The offer under an answer: name it, choose whether its dates move, save. */
export function SaveReportCard({ offer, onSaved }: { offer: ReportOffer; onSaved: () => void }) {
  const [title, setTitle] = useState(offer.about.slice(0, MAX_TITLE));
  const [dates, setDates] = useState<"fixed" | "rolling">(offer.definition.dates);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [err, setErr] = useState("");
  const hasDates = offer.definition.v === 2 ? !!offer.definition.report.from : offer.definition.body.dataset !== "bank";

  async function save() {
    setState("saving"); setErr("");
    const r = await call<{ id: string }>("/api/pax-console/reports", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ title, definition: { ...offer.definition, dates } }),
    });
    if (r.ok === false) { setErr(r.error); setState("idle"); return; }
    setState("saved"); onSaved();
  }

  if (state === "saved") return <p className="self-start text-[12px] text-emerald-400">Saved as “{title}”. Find it under Saved reports.</p>;
  return (
    <div className="self-start rounded-lg border border-stone-700 bg-stone-900 p-3 space-y-2 max-w-[68ch]">
      <p className="text-[12px] text-stone-400">Save this as a report you can refresh later. Only you can see it.</p>
      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Report name" value={title} maxLength={MAX_TITLE} onChange={(e) => setTitle(e.target.value)}
          className="h-8 min-w-[16rem] flex-1 rounded-lg border border-stone-700 bg-stone-950 px-2 text-[13px] text-stone-100 outline-none focus:border-primary" />
        {hasDates && (
          <select aria-label="Dates" value={dates} onChange={(e) => setDates(e.target.value as "fixed" | "rolling")}
            className="h-8 rounded-lg border border-stone-700 bg-stone-950 px-2 text-[12px] text-stone-200">
            <option value="rolling">Always up to date</option>
            <option value="fixed">Keep these exact dates</option>
          </select>
        )}
        <button type="button" onClick={save} disabled={state === "saving" || !title.trim()}
          className="h-8 px-3 rounded-lg bg-primary hover:bg-primary-hover disabled:opacity-50 text-white text-[13px] font-medium inline-flex items-center gap-2">
          {state === "saving" ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}Save report
        </button>
      </div>
      {err && <p className="text-[12px] text-red-400">{err}</p>}
    </div>
  );
}

const COUNT_KEY = /count|^n$|days|invoices|bills|payments|matched/i;
const cell = (k: string, v: unknown): string => {
  if (typeof v === "number") return COUNT_KEY.test(k) ? String(v) : fmt.num2(v);
  if (v === null || v === undefined) return "";
  return typeof v === "object" ? "" : String(v);
};

function Table({ rows }: { rows: Record<string, unknown>[] }) {
  if (!rows.length) return null;
  const keys = Object.keys(rows[0]).filter((k) => rows.some((r) => typeof r[k] !== "object" || r[k] === null));
  return (
    <div className="overflow-x-auto">
      <table className="text-[12px] text-stone-200 w-full">
        <thead><tr>{keys.map((k) => <th key={k} className="text-left font-semibold text-stone-400 py-1 pr-4 capitalize">{k.replace(/([A-Z])/g, " $1").replace(/_/g, " ")}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-stone-800">{keys.map((k) => <td key={k} className="py-1 pr-4 whitespace-nowrap">{cell(k, r[k])}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

type GridLine = { key?: string; currency: string; count: number; cells: Record<string, number>; total: number };
type GridData = { columns: string[]; rows: GridLine[]; totals: GridLine[]; moreRows?: number };

/** Customers (or any group) down the side, age bands across, a Total column and a Total row per currency. */
function GridTable({ grid }: { grid: GridData }) {
  const multi = new Set([...grid.rows, ...grid.totals].map((l) => l.currency)).size > 1;
  const num = "py-1 pl-4 text-right tabular-nums whitespace-nowrap";
  const line = (l: GridLine, label: string, bold: boolean, i: number) => (
    <tr key={`${label}-${l.currency}-${i}`} className={`border-t border-stone-800 ${bold ? "font-semibold text-white" : ""}`}>
      <td className="py-1 pr-4 whitespace-nowrap">{label}{multi && !bold ? ` (${l.currency})` : ""}</td>
      {grid.columns.map((c) => <td key={c} className={num}>{fmt.num2(l.cells[c] ?? 0)}</td>)}
      <td className={`${num} font-semibold`}>{fmt.num2(l.total)}</td>
    </tr>
  );
  return (
    <div className="overflow-x-auto">
      <table className="text-[12px] text-stone-200 w-full">
        <thead><tr>
          <th className="text-left font-semibold text-stone-400 py-1 pr-4">Customer</th>
          {grid.columns.map((c) => <th key={c} className="text-right font-semibold text-stone-400 py-1 pl-4">{c}</th>)}
          <th className="text-right font-semibold text-stone-400 py-1 pl-4">Total</th>
        </tr></thead>
        <tbody>
          {grid.rows.map((r, i) => line(r, r.key ?? "", false, i))}
          {grid.totals.map((t, i) => line(t, multi ? `Total ${t.currency}` : "Total", true, i))}
        </tbody>
      </table>
      {!!grid.moreRows && <p className="text-[12px] text-stone-500 mt-1">{grid.moreRows} smaller rows are not shown; the totals include them.</p>}
    </div>
  );
}

const asRows = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object") : []);

/** The list of your saved reports, with Refresh and Delete, and the figures of the one you refreshed. */
export function SavedReportsPanel({ reloadKey }: { reloadKey: number }) {
  const [list, setList] = useState<Listed[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [shown, setShown] = useState<(RunResult & { id: string }) | null>(null);
  const [err, setErr] = useState("");
  const [sending, setSending] = useState<Listed | null>(null);

  const load = useCallback(async () => {
    const r = await call<{ reports: Listed[] }>("/api/pax-console/reports");
    if (r.ok) setList(r.data.reports);
  }, []);
  useEffect(() => { load(); }, [load, reloadKey]);

  async function run(id: string) {
    setBusyId(id); setErr("");
    const r = await call<RunResult>(`/api/pax-console/reports/${id}/run?today=${localToday()}&tz=${new Date().getTimezoneOffset()}`);
    setBusyId(null);
    if (r.ok === false) { setErr(r.error); return; }
    setShown({ ...r.data, id });
    load();
  }
  async function remove(id: string) {
    setBusyId(id); setErr("");
    const r = await call<unknown>(`/api/pax-console/reports/${id}`, { method: "DELETE" });
    setBusyId(null);
    if (r.ok === false) { setErr(r.error); return; }
    if (shown?.id === id) setShown(null);
    load();
  }

  return (
    <div className="flex-1 overflow-y-auto px-6 py-6">
      <div className="max-w-3xl mx-auto space-y-4">
        <div>
          <h2 className="text-[20px] font-semibold text-white tracking-tight">Saved reports</h2>
          <p className="text-[13px] text-stone-400 mt-1">Only you can see these. Refresh works one out again on today’s records, with your own access. Any of them can be emailed to you at set times.</p>
        </div>
        {err && <p className="text-[13px] text-red-400">{err}</p>}
        {list === null ? <Loader2 size={14} className="animate-spin text-stone-500" /> : list.length === 0 && (
          <p className="text-[13px] text-stone-500">Nothing saved yet. Ask for a report in Chat, then press Save report under the answer.</p>
        )}
        <ul className="space-y-2">
          {list?.map((r) => (
            <li key={r.id} className="rounded-lg border border-stone-800 bg-stone-900/50 px-3 py-2 flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1 basis-64">
                <p className="text-[13px] text-stone-100 truncate">{r.title}</p>
                <p className="text-[12px] text-stone-500">
                  {r.needsAttention ? "Needs attention: this report no longer matches what the app can run." : `${r.about}${r.dates === "fixed" ? " · fixed dates" : ""}`}
                </p>
                {r.schedule && <p className="text-[12px] text-sky-400">{sayWhen(r.schedule)}{upcoming(r.schedule) && <span className="text-stone-500"> · next on {formatDateShort(upcoming(r.schedule))}</span>}</p>}
                {r.schedule?.note && <p className="text-[12px] text-amber-400">{r.schedule.note}</p>}
              </div>
              <button type="button" onClick={() => run(r.id)} disabled={busyId === r.id || r.needsAttention}
                className="h-8 px-3 rounded-lg border border-stone-700 text-[12px] text-stone-200 hover:border-stone-600 disabled:opacity-50 inline-flex items-center gap-2">
                {busyId === r.id ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}Refresh
              </button>
              <button type="button" onClick={() => setSending(r)} disabled={r.needsAttention}
                className="h-8 px-3 rounded-lg border border-stone-700 text-[12px] text-stone-200 hover:border-stone-600 disabled:opacity-50 inline-flex items-center gap-2"><Mail size={12} />{r.schedule ? "Change email" : "Email it to me"}</button>
              <button type="button" aria-label={`Delete ${r.title}`} onClick={() => remove(r.id)} disabled={busyId === r.id}
                className="p-1.5 rounded-lg text-stone-500 hover:text-red-400 disabled:opacity-50"><Trash2 size={14} /></button>
            </li>
          ))}
        </ul>
        {sending && <ScheduleDrawer report={sending} onClose={() => setSending(null)} onSaved={() => { setSending(null); load(); }} />}
        {shown?.dyeing && <div className="space-y-2"><p className="text-[15px] font-medium text-white">{shown.title}</p><PaxReport key={`${shown.id}:${shown.dyeing.refreshedAt}`} request={shown.dyeing.request} report={shown.dyeing} /></div>}
        {shown && !shown.dyeing && (
          <div className="rounded-lg border border-stone-700 bg-stone-900 p-4 space-y-3">
            <div>
              <p className="text-[15px] font-medium text-white">{shown.title}</p>
              <p className="text-[12px] text-stone-500">{shown.about} · run on {shown.ranOn}</p>
            </div>
            {shown.result.grid ? <GridTable grid={shown.result.grid as GridData} /> : (
              <>
                <Table rows={asRows(shown.result.totals)} />
                <Table rows={asRows(shown.result.groups)} />
              </>
            )}
            <Table rows={asRows(shown.result.accounts)} />
            {typeof shown.result.note === "string" && <p className="text-[12px] text-stone-500 max-w-[68ch]">{shown.result.note}</p>}
          </div>
        )}
      </div>
    </div>
  );
}
