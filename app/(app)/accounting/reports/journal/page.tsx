"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, BookText, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Loader, SlidersHorizontal, X } from "lucide-react";
import { fmt, formatDateShort, localToday } from "@/lib/format";
import { useData } from "@/components/data-provider";
import { ReportShell } from "@/components/ui";
import { Drawer, controlCompact, controlCompactIcon, SelectField } from "@/components/form-kit";
import { listTable, listCell, listNumCell } from "@/components/list-view";
import { RANGE_PRESETS, rangeForPreset, type RangePresetKey } from "@/lib/accounting/report-periods";
import { buildJournalModel } from "@/lib/reports/builders/journal";
import {
  DEFAULT_JOURNAL_COLUMNS, JOURNAL_COLUMNS, JOURNAL_COLUMN_GROUPS, addColumn, cellValue, columnDef, groupByEntry,
  grandTotals, moveColumn, removeColumn, sanitizeColumns, sortGroups, typesPresent, type JournalLine, type SortDir,
} from "@/lib/accounting/journal-report";

const STORE_KEY = "journal-report-columns";
const RANGE_KEYS = RANGE_PRESETS.map((p) => p.value) as readonly RangePresetKey[];

interface JournalData { lines: JournalLine[]; truncated: boolean; limit: number; meta: { entity: string; currency: string } }

export default function JournalReportPage() {
  const { orgSettings } = useData();
  const fym = orgSettings.fiscalYearStartMonth || 1;

  const [preset, setPreset] = useState<RangePresetKey>("this_fy_to_date");
  const initial = rangeForPreset("this_fy_to_date", localToday(), fym);
  const [from, setFrom] = useState(initial?.from ?? localToday());
  const [to, setTo] = useState(initial?.to ?? localToday());
  const [data, setData] = useState<JournalData | null>(null);
  const [dataKey, setDataKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [columns, setColumns] = useState<string[]>([...DEFAULT_JOURNAL_COLUMNS]);
  const [typeFilter, setTypeFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<{ key: string; dir: SortDir } | null>(null);
  const [customise, setCustomise] = useState(false);

  // The columns a person chose are theirs to keep, per browser. What was stored is untrusted, so it is re-checked.
  useEffect(() => {
    try { const raw = localStorage.getItem(STORE_KEY); if (raw) setColumns(sanitizeColumns(JSON.parse(raw))); } catch { /* unreadable: keep the default */ }
  }, []);
  function changeColumns(next: string[]) {
    const clean = sanitizeColumns(next);
    setColumns(clean);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(clean)); } catch { /* storage full or blocked: the choice still applies this visit */ }
  }

  // A preset follows the organisation's fiscal year; "Custom" leaves whatever dates are in the boxes.
  useEffect(() => {
    if (preset === "custom") return;
    const r = rangeForPreset(preset, localToday(), fym);
    if (r) { setFrom(r.from); setTo(r.to); }
  }, [preset, fym]);

  const queryKey = `${from}|${to}`;
  async function run() {
    setLoading(true); setErr(null);
    const key = queryKey;
    try {
      const res = await fetch(`/api/accounting/journal-report?from=${from}&to=${to}`);
      const j = await res.json();
      if (!res.ok || j?.error) throw new Error(j?.error || "Could not load the Journal.");
      setData(j); setDataKey(key); setCollapsed(new Set());
    } catch (e: any) {
      setErr(e?.message || "Could not load the Journal.");
    } finally { setLoading(false); }
  }
  useEffect(() => { if (from <= to) run(); /* eslint-disable-next-line */ }, [from, to]);

  const lines = useMemo(() => (data?.lines ?? []).filter((l) => !typeFilter || l.sourceType === typeFilter), [data, typeFilter]);
  const types = useMemo(() => typesPresent(data?.lines ?? []), [data]);
  const groups = useMemo(() => {
    const g = groupByEntry(lines);
    return sort ? sortGroups(g, sort.key, sort.dir) : g;
  }, [lines, sort]);
  const totals = useMemo(() => grandTotals(groups), [groups]);

  const exportModel = useMemo(() => {
    if (!data || err || loading || dataKey !== queryKey) return null;
    try {
      return buildJournalModel(lines, {
        periodLine: `For the period ${formatDateShort(from)} to ${formatDateShort(to)}`,
        params: typeFilter ? [{ label: "Transaction type", value: types.find((t) => t.value === typeFilter)?.label ?? typeFilter }] : [],
        columns, entity: data.meta.entity, currency: data.meta.currency, truncated: data.truncated, limit: data.limit,
      });
    } catch (e) {
      console.error("Could not build the Journal export", e);
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, err, loading, dataKey, queryKey, lines, columns, typeFilter, types, from, to]);

  const defs = columns.map((k) => columnDef(k)!).filter(Boolean);
  const labelAt = Math.max(0, defs.findIndex((d) => d.kind !== "money"));
  const debitAt = columns.indexOf("debit");
  const creditAt = columns.indexOf("credit");

  const toggleGroup = (id: string) => setCollapsed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const sortBy = (key: string) => setSort((s) => (s?.key === key ? (s.dir === "asc" ? { key, dir: "desc" } : null) : { key, dir: "asc" }));

  function cell(l: JournalLine, key: string) {
    const d = columnDef(key)!;
    const v = cellValue(l, key);
    if (v == null) return null;
    if (d.kind === "money") return fmt.num2(v as number);
    if (d.kind === "date") return formatDateShort(String(v));
    if (key === "no") return <Link href={`/accounting/transactions/${l.entryId}`} className="text-teal-400 hover:underline">{String(v)}</Link>;
    return String(v);
  }

  return (
    <ReportShell title="Journal" sub={`${data?.meta?.entity ?? ""} — every line of every posted transaction, grouped by transaction.`} icon={BookText} onRefresh={run} loading={loading} exportModel={exportModel}>
      <div className="flex flex-wrap items-end gap-3 mb-4">
        <div><label className="block text-[11px] uppercase tracking-wider text-stone-500 mb-1">Report period</label>
          <SelectField value={preset} onChange={(e) => setPreset((RANGE_KEYS.includes(e.target.value as RangePresetKey) ? e.target.value : "custom") as RangePresetKey)} className="h-8 min-w-[200px] text-[12px]">
            {RANGE_PRESETS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </SelectField>
        </div>
        <div><label className="block text-[11px] uppercase tracking-wider text-stone-500 mb-1">From</label>
          <input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPreset("custom"); }} className={controlCompact} /></div>
        <div><label className="block text-[11px] uppercase tracking-wider text-stone-500 mb-1">To</label>
          <input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPreset("custom"); }} className={controlCompact} /></div>
        <div><label className="block text-[11px] uppercase tracking-wider text-stone-500 mb-1">Transaction type</label>
          <SelectField value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="h-8 min-w-[180px] text-[12px]">
            <option value="">All transaction types</option>
            {types.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </SelectField>
        </div>
        <div className="flex items-center gap-2 ml-auto">
          <button onClick={() => setCollapsed(new Set(groups.map((g) => g.entryId)))} title="Collapse all transactions" className="h-8 w-8 grid place-items-center rounded-lg border border-stone-700 text-stone-400 hover:text-stone-200 hover:bg-stone-800"><ChevronsDownUp size={14} /></button>
          <button onClick={() => setCollapsed(new Set())} title="Expand all transactions" className="h-8 w-8 grid place-items-center rounded-lg border border-stone-700 text-stone-400 hover:text-stone-200 hover:bg-stone-800"><ChevronsUpDown size={14} /></button>
          <button onClick={() => setCustomise(true)} className="h-8 inline-flex items-center gap-1.5 rounded-lg border border-stone-600 bg-stone-800 px-3 text-[12px] font-medium text-stone-100 hover:bg-stone-700">
            <SlidersHorizontal size={13} /> Customise
          </button>
          {loading && <Loader size={16} className="animate-spin text-stone-500" />}
        </div>
      </div>

      {from > to && <div className="rounded-lg bg-amber-950/30 border border-amber-800/40 text-amber-300 text-[12px] px-3 py-2 mb-3">The start date is after the end date.</div>}
      {err && <div className="rounded-lg bg-rose-950/30 border border-rose-800/40 text-rose-300 text-[12px] px-3 py-2 mb-3">{err}</div>}
      {data?.truncated && <div className="rounded-lg bg-amber-950/30 border border-amber-800/40 text-amber-300 text-[12px] px-3 py-2 mb-3">Only the first {data.limit.toLocaleString("en")} lines are shown. Narrow the period to see the rest.</div>}

      <div className="text-center mb-3">
        <div className="text-[15px] font-semibold text-white">{data?.meta?.entity ?? ""}</div>
        <div className="text-[13px] text-stone-300">Journal</div>
        <div className="text-[12px] text-stone-500">{formatDateShort(from)} – {formatDateShort(to)}</div>
      </div>

      {!data ? null : groups.length === 0 ? (
        <div className="rounded-lg bg-stone-900 border border-stone-800 p-8 text-center text-stone-500 text-sm">No postings in this period.</div>
      ) : (
        <div className="rounded-lg bg-stone-900 border border-stone-800 overflow-x-auto">
          <table className={`${listTable} min-w-[760px]`}>
            <thead>
              <tr className="text-[11px] font-medium text-stone-500 border-b border-stone-800">
                {defs.map((d) => (
                  <th key={d.key} className={`px-2 py-2 ${d.kind === "money" ? "text-right" : "text-left"}`}>
                    <button onClick={() => sortBy(d.key)} className="inline-flex items-center gap-1 hover:text-stone-300">
                      {d.label}
                      {sort?.key === d.key && (sort.dir === "asc" ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const shut = collapsed.has(g.entryId);
                return (
                  <GroupRows key={g.entryId}>
                    <tr className="bg-stone-950/60 border-b border-stone-800 cursor-pointer hover:bg-stone-950" onClick={() => toggleGroup(g.entryId)}>
                      <td colSpan={defs.length} className="px-2 py-1.5 font-semibold text-stone-100">
                        <span className="inline-flex items-center gap-1.5">
                          {shut ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                          {g.heading} <span className="font-normal text-stone-500">({g.lines.length})</span>
                          {shut && <span className="ml-3 font-normal text-stone-400 tabular-nums">Dr {fmt.num2(g.debit)} · Cr {fmt.num2(g.credit)}</span>}
                        </span>
                      </td>
                    </tr>
                    {!shut && g.lines.map((l, i) => (
                      <tr key={i} className="border-b border-stone-800/50 hover:bg-stone-800/30">
                        {defs.map((d) => (
                          <td key={d.key} className={`${d.kind === "money" ? listNumCell : listCell} text-stone-300 ${d.key === "description" ? "max-w-[280px] truncate" : "whitespace-nowrap"}`}>{cell(l, d.key)}</td>
                        ))}
                      </tr>
                    ))}
                    {!shut && (
                      <tr className="border-b border-stone-800 font-semibold text-stone-100">
                        {defs.map((d, i) => (
                          <td key={d.key} className={`${d.kind === "money" ? listNumCell : listCell}`}>
                            {i === labelAt ? `Total for ${g.heading}` : i === debitAt ? fmt.num2(g.debit) : i === creditAt ? fmt.num2(g.credit) : null}
                          </td>
                        ))}
                      </tr>
                    )}
                  </GroupRows>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="font-semibold text-white border-t border-stone-700">
                {defs.map((d, i) => (
                  <td key={d.key} className={`${d.kind === "money" ? listNumCell : listCell}`}>
                    {i === labelAt ? "TOTAL" : i === debitAt ? fmt.num2(totals.debit) : i === creditAt ? fmt.num2(totals.credit) : null}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      )}

      {customise && <CustomisePanel columns={columns} onChange={changeColumns} onClose={() => setCustomise(false)} />}
    </ReportShell>
  );
}

/** Fragment wrapper so a transaction's rows can share one key inside <tbody>. */
function GroupRows({ children }: { children: React.ReactNode }) { return <>{children}</>; }

/** Customise → Columns: reorder what is shown, or add and remove columns from the full list (QuickBooks' "More columns"). */
function CustomisePanel({ columns, onChange, onClose }: { columns: string[]; onChange: (c: string[]) => void; onClose: () => void }) {
  const [tab, setTab] = useState<"reorder" | "more">("reorder");
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();

  return (
    <Drawer
      title="Customise"
      subtitle="Choose the columns this report shows. Your choice is kept in this browser and used for the export."
      onClose={onClose}
      footer={
        <div className="flex items-center gap-2">
          <button onClick={() => onChange([...DEFAULT_JOURNAL_COLUMNS])} className="text-[12px] text-stone-400 hover:text-stone-200 px-2 py-2">Reset to default</button>
          <div className="flex-1" />
          <button onClick={onClose} className="text-[13px] font-semibold bg-stone-800 text-stone-100 rounded-lg px-4 py-2 hover:bg-stone-700">Done</button>
        </div>
      }
    >
      <div className="text-[12px] font-semibold text-stone-300 mb-2">Columns</div>
      <div className="flex border-b border-stone-800 mb-3">
        {([["reorder", "Reorder"], ["more", "More columns"]] as const).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} className={`px-3 py-2 text-[13px] border-b-2 -mb-px ${tab === k ? "border-teal-500 text-white font-medium" : "border-transparent text-stone-500 hover:text-stone-300"}`}>{label}</button>
        ))}
      </div>

      {tab === "reorder" ? (
        <ul className="space-y-1.5">
          {columns.map((k, i) => (
            <li key={k} className="flex items-center gap-1 rounded-lg bg-stone-950 border border-stone-800 px-3 py-1.5">
              <span className="flex-1 text-[13px] text-stone-200">{columnDef(k)?.label ?? k}</span>
              <button disabled={i === 0} onClick={() => onChange(moveColumn(columns, k, -1))} title="Move up" className="p-1 text-stone-400 hover:text-white disabled:opacity-25"><ArrowUp size={14} /></button>
              <button disabled={i === columns.length - 1} onClick={() => onChange(moveColumn(columns, k, 1))} title="Move down" className="p-1 text-stone-400 hover:text-white disabled:opacity-25"><ArrowDown size={14} /></button>
              <button disabled={columns.length <= 1} onClick={() => onChange(removeColumn(columns, k))} title="Remove column" className="p-1 text-stone-400 hover:text-rose-400 disabled:opacity-25"><X size={14} /></button>
            </li>
          ))}
        </ul>
      ) : (
        <div>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search columns…" className={`${controlCompactIcon} w-full mb-3`} />
          {JOURNAL_COLUMN_GROUPS.map((group) => {
            const defs = JOURNAL_COLUMNS.filter((c) => c.group === group && (!needle || c.label.toLowerCase().includes(needle)));
            if (!defs.length) return null;
            return (
              <div key={group} className="mb-3">
                <div className="text-[11px] uppercase tracking-wider text-stone-500 mb-1.5">{group}</div>
                {defs.map((c) => {
                  const on = columns.includes(c.key);
                  return (
                    <label key={c.key} className="flex items-center gap-2 py-1 text-[13px] text-stone-200 cursor-pointer">
                      <input type="checkbox" checked={on} disabled={on && columns.length <= 1}
                        onChange={() => onChange(on ? removeColumn(columns, c.key) : addColumn(columns, c.key))}
                        className="accent-emerald-600" />
                      {c.label}
                    </label>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </Drawer>
  );
}
