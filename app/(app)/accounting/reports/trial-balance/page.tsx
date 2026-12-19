"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, ScrollText } from "lucide-react";
import { fmt, formatDateLong } from "@/lib/format";
import { ReportShell } from "@/components/ui";
import { listTable, listCell, listNumCell } from "@/components/list-view";
import { useAsAtPeriod } from "@/components/use-report-period";
import {
  AsAtControls, CollapseButtons, ColumnsDrawer, CustomiseButton, ReportSheet, ReportTitleBlock, ReportToolbar, Spinner,
  fmtSigned, useStoredColumns,
} from "@/components/report-frame";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { AS_OF_PRESETS } from "@/lib/accounting/report-periods";
import { labelColumnIndex } from "@/lib/reports/columns";
import { pickDate, pickOption, type ViewParams } from "@/lib/reports/saved-views";
import { buildTrialBalanceModel } from "@/lib/reports/builders/trial-balance";
import {
  DEFAULT_TB_COLUMNS, TB_COLUMNS, TB_COLUMN_GROUPS, groupTb, sortTbRows, tbCell, tbColumn, type SortDir, type TbData, type TbRow,
} from "@/lib/accounting/tb-report";

const VALID_COLUMNS = new Set(TB_COLUMNS.map((c) => c.key));
// Columns whose figure or name opens the General Ledger for that account.
const DRILL_KEYS = new Set(["account", "debit", "credit", "balance"]);

export default function TrialBalancePage() {
  const period = useAsAtPeriod();
  const { asOf } = period;
  const [data, setData] = useState<(TbData & { meta: { entity: string; currency: string; consolidated?: boolean } }) | null>(null);
  const [dataKey, setDataKey] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [columns, setColumns] = useStoredColumns("trial-balance-columns", VALID_COLUMNS, DEFAULT_TB_COLUMNS);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<{ key: string; dir: SortDir } | null>(null);
  const [customise, setCustomise] = useState(false);

  async function run() {
    setLoading(true); setErr(null);
    const key = asOf;
    try {
      const res = await fetch(`/api/financials?statement=trial-balance&asOf=${asOf}`);
      const d = await res.json();
      if (!res.ok || d?.error) throw new Error(d?.error || `HTTP ${res.status}`);
      setData(d); setDataKey(key); setCollapsed(new Set());
    } catch (e: any) {
      setErr(e?.message || "Could not load the Trial Balance.");
    } finally { setLoading(false); }
  }
  useEffect(() => { run(); /* eslint-disable-next-line */ }, [asOf]);

  const groups = useMemo(() => {
    const g = groupTb(data?.rows ?? []);
    return sort ? g.map((x) => ({ ...x, rows: sortTbRows(x.rows, sort.key, sort.dir) })) : g;
  }, [data, sort]);

  const periodLine = `As at ${formatDateLong(asOf)}`;
  const exportModel = useMemo(() => {
    if (!data || err || loading || dataKey !== asOf) return null;
    try {
      return buildTrialBalanceModel(data, {
        entity: data.meta?.entity ?? "", currency: data.meta?.currency ?? null, periodLine,
        params: data.meta?.consolidated ? [{ label: "Scope", value: "Consolidated across all branches" }] : [],
        columns,
      });
    } catch (e) {
      console.error("Could not build the Trial Balance export", e);
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, err, loading, dataKey, asOf, columns, periodLine]);

  // Saved views keep the period setting only (a custom date only when the preset is custom); a stored value is re-checked.
  const currentView: ViewParams = { asOfPreset: period.preset, ...(period.preset === "custom" ? { asOf } : {}) };
  function applyView(v: ViewParams) {
    const p = pickOption(v.asOfPreset, AS_OF_PRESETS.map((x) => x.value), "today");
    period.setPreset(p);
    if (p === "custom") period.setAsOf(pickDate(v.asOf, asOf));
  }

  const defs = columns.map((k) => tbColumn(k)!).filter(Boolean);
  const labelAt = labelColumnIndex(defs);
  const at = (k: string) => columns.indexOf(k);
  const toggleGroup = (id: string) => setCollapsed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const sortBy = (key: string) => setSort((s) => (s?.key === key ? (s.dir === "asc" ? { key, dir: "desc" } : null) : { key, dir: "asc" }));
  const drillHref = (r: TbRow) => `/accounting/reports/general-ledger?accountId=${r.accountId}&to=${asOf}`;

  function cell(r: TbRow, key: string) {
    const d = tbColumn(key)!;
    const v = tbCell(r, key);
    if (v == null) return null;
    const text = key === "balance" ? fmtSigned(v as number) : d.kind === "money" ? fmt.num2(v as number) : String(v);
    if (!DRILL_KEYS.has(key)) return text;
    return <Link href={drillHref(r)} className="text-teal-400 hover:underline">{text}</Link>;
  }
  const summaryRow = (label: string, debit: number, credit: number, strong = true) => (
    <tr className={`border-b border-stone-800 ${strong ? "font-semibold text-stone-100" : ""}`}>
      {defs.map((d, i) => (
        <td key={d.key} className={d.kind === "money" ? listNumCell : listCell}>
          {i === labelAt ? label : i === at("debit") ? fmt.num2(debit) : i === at("credit") ? fmt.num2(credit) : i === at("balance") ? fmtSigned(debit - credit) : null}
        </td>
      ))}
    </tr>
  );

  return (
    <ReportShell title="Trial Balance" sub="Every account's balance — total debits must equal total credits." icon={ScrollText} onRefresh={run} loading={loading} exportModel={exportModel}>
      <ReportToolbar actions={<>
        <SavedViewsMenu reportKey="statement:trial-balance" current={currentView} onApply={applyView} />
        <CollapseButtons onCollapse={() => setCollapsed(new Set(groups.map((g) => g.key)))} onExpand={() => setCollapsed(new Set())} />
        <CustomiseButton onClick={() => setCustomise(true)} />
        <Spinner show={loading} />
      </>}>
        <AsAtControls period={period} />
      </ReportToolbar>

      {err && <div className="rounded-lg bg-rose-950/30 border border-rose-800/40 text-rose-300 text-[12px] px-3 py-2 mb-3">{err}</div>}
      {data && !data.balanced && <div className="rounded-lg bg-rose-950/30 border border-rose-800/40 text-rose-300 text-[12px] px-3 py-2 mb-3">Out of balance by {fmtSigned(data.totalDebit - data.totalCredit)} — a ledger integrity issue.</div>}

      <ReportSheet>
        <ReportTitleBlock entity={data?.meta?.entity} title="Trial Balance" periodLine={periodLine}
          note={data ? `All amounts in ${data.meta.currency}${data.meta.consolidated ? " · consolidated across all branches" : ""}` : undefined} />
        {!data ? null : data.rows.length === 0 ? (
          <div className="border-t border-stone-800 p-8 text-center text-stone-500 text-sm">No posted ledger entries yet. Post a manual journal or a transaction and it appears here.</div>
        ) : (
          <div className="overflow-x-auto border-t border-stone-800">
            <table className={`${listTable} min-w-[560px]`}>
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
                  const shut = collapsed.has(g.key);
                  return (
                    <GroupRows key={g.key}>
                      <tr className="bg-stone-950/60 border-b border-stone-800 cursor-pointer hover:bg-stone-950" onClick={() => toggleGroup(g.key)}>
                        <td colSpan={defs.length} className="px-2 py-1.5 font-semibold text-stone-100">
                          <span className="inline-flex items-center gap-1.5">
                            {shut ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                            {g.heading} <span className="font-normal text-stone-500">({g.rows.length})</span>
                            {shut && <span className="ml-3 font-normal text-stone-400 tabular-nums">Dr {fmt.num2(g.debit)} · Cr {fmt.num2(g.credit)}</span>}
                          </span>
                        </td>
                      </tr>
                      {!shut && g.rows.map((r) => (
                        <tr key={r.accountId} className="border-b border-stone-800/50 hover:bg-stone-800/30">
                          {defs.map((d) => (
                            <td key={d.key} className={`${d.kind === "money" ? listNumCell : listCell} text-stone-300 whitespace-nowrap`}>{cell(r, d.key)}</td>
                          ))}
                        </tr>
                      ))}
                      {!shut && summaryRow(`Total for ${g.heading}`, g.debit, g.credit)}
                    </GroupRows>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="font-semibold text-white border-t border-stone-700">
                  {defs.map((d, i) => (
                    <td key={d.key} className={d.kind === "money" ? listNumCell : listCell}>
                      {i === labelAt ? "Total" : i === at("debit") ? fmt.num2(data.totalDebit) : i === at("credit") ? fmt.num2(data.totalCredit) : i === at("balance") ? fmtSigned(data.totalDebit - data.totalCredit) : null}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </ReportSheet>

      {customise && <ColumnsDrawer registry={TB_COLUMNS} groups={TB_COLUMN_GROUPS} columns={columns} defaults={DEFAULT_TB_COLUMNS} onChange={setColumns} onClose={() => setCustomise(false)} />}
    </ReportShell>
  );
}

/** Fragment wrapper so a group's rows can share one key inside <tbody>. */
function GroupRows({ children }: { children: React.ReactNode }) { return <>{children}</>; }
