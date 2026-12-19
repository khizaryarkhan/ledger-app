"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, BookText, ChevronDown, ChevronRight } from "lucide-react";
import { fmt, formatDateLong, formatDateShort } from "@/lib/format";
import { ReportShell } from "@/components/ui";
import { SelectField } from "@/components/form-kit";
import { listTable, listCell, listNumCell } from "@/components/list-view";
import { useRangePeriod } from "@/components/use-report-period";
import {
  ColumnsDrawer, CollapseButtons, CustomiseButton, RangeControls, ReportSheet, ReportTitleBlock, ReportToolbar, Spinner,
  reportLabel, useStoredColumns,
} from "@/components/report-frame";
import { labelColumnIndex } from "@/lib/reports/columns";
import { buildJournalModel } from "@/lib/reports/builders/journal";
import {
  DEFAULT_JOURNAL_COLUMNS, JOURNAL_COLUMNS, JOURNAL_COLUMN_GROUPS, cellValue, columnDef, groupByEntry, grandTotals,
  sortGroups, typesPresent, type JournalLine, type SortDir,
} from "@/lib/accounting/journal-report";

const VALID_COLUMNS = new Set(JOURNAL_COLUMNS.map((c) => c.key));

interface JournalData { lines: JournalLine[]; truncated: boolean; limit: number; meta: { entity: string; currency: string } }

export default function JournalReportPage() {
  const period = useRangePeriod();
  const { from, to } = period;
  const [data, setData] = useState<JournalData | null>(null);
  const [dataKey, setDataKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [columns, setColumns] = useStoredColumns("journal-report-columns", VALID_COLUMNS, DEFAULT_JOURNAL_COLUMNS);
  const [typeFilter, setTypeFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<{ key: string; dir: SortDir } | null>(null);
  const [customise, setCustomise] = useState(false);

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
        periodLine: `For the period ${formatDateLong(from)} to ${formatDateLong(to)}`,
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
  const labelAt = labelColumnIndex(defs);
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
      <ReportToolbar actions={<>
        <CollapseButtons onCollapse={() => setCollapsed(new Set(groups.map((g) => g.entryId)))} onExpand={() => setCollapsed(new Set())} />
        <CustomiseButton onClick={() => setCustomise(true)} />
        <Spinner show={loading} />
      </>}>
        <RangeControls period={period} />
        <div><label className={reportLabel}>Transaction type</label>
          <SelectField value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className="h-8 min-w-[180px] text-[12px]">
            <option value="">All transaction types</option>
            {types.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </SelectField>
        </div>
      </ReportToolbar>

      {from > to && <div className="rounded-lg bg-amber-950/30 border border-amber-800/40 text-amber-300 text-[12px] px-3 py-2 mb-3">The start date is after the end date.</div>}
      {err && <div className="rounded-lg bg-rose-950/30 border border-rose-800/40 text-rose-300 text-[12px] px-3 py-2 mb-3">{err}</div>}
      {data?.truncated && <div className="rounded-lg bg-amber-950/30 border border-amber-800/40 text-amber-300 text-[12px] px-3 py-2 mb-3">Only the first {data.limit.toLocaleString("en")} lines are shown. Narrow the period to see the rest.</div>}

      <ReportSheet>
        <ReportTitleBlock entity={data?.meta?.entity} title="Journal" periodLine={`${formatDateLong(from)} – ${formatDateLong(to)}`} note={data ? `All amounts in ${data.meta.currency}` : undefined} />
        {!data ? null : groups.length === 0 ? (
          <div className="border-t border-stone-800 p-8 text-center text-stone-500 text-sm">No postings in this period.</div>
        ) : (
          <div className="overflow-x-auto border-t border-stone-800">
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
      </ReportSheet>

      {customise && <ColumnsDrawer registry={JOURNAL_COLUMNS} groups={JOURNAL_COLUMN_GROUPS} columns={columns} defaults={DEFAULT_JOURNAL_COLUMNS} onChange={setColumns} onClose={() => setCustomise(false)} />}
    </ReportShell>
  );
}

/** Fragment wrapper so a transaction's rows can share one key inside <tbody>. */
function GroupRows({ children }: { children: React.ReactNode }) { return <>{children}</>; }
