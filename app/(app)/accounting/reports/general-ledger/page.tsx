"use client";

import { Suspense, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, BookOpen, ChevronDown, ChevronRight } from "lucide-react";
import { fmt, formatDateLong, formatDateShort } from "@/lib/format";
import { useData } from "@/components/data-provider";
import { listTable, listCell, listNumCell } from "@/components/list-view";
import { ReportShell } from "@/components/ui";
import { SelectField } from "@/components/form-kit";
import { useRangePeriod } from "@/components/use-report-period";
import {
  ColumnsDrawer, CollapseButtons, CustomiseButton, RangeControls, ReportSheet, ReportTitleBlock, ReportToolbar, Spinner,
  fmtSigned, reportLabel, useStoredColumns,
} from "@/components/report-frame";
import { labelColumnIndex } from "@/lib/reports/columns";
import { buildGeneralLedgerModel } from "@/lib/reports/builders/general-ledger";
import {
  DEFAULT_GL_COLUMNS, GL_COLUMNS, GL_COLUMN_GROUPS, accountHeading, accountTotals, glCell, glColumn, glGrandTotals, sortGlRows,
  type GlAccount, type GlRow, type SortDir,
} from "@/lib/accounting/gl-report";
import { SavedViewsMenu } from "@/components/saved-views-menu";
import { pickOption, type ViewParams } from "@/lib/reports/saved-views";

const VALID_COLUMNS = new Set(GL_COLUMNS.map((c) => c.key));

export default function GeneralLedgerPage() {
  return <Suspense fallback={<div className="p-6 text-sm text-stone-500">Loading…</div>}><GeneralLedgerInner /></Suspense>;
}

function GeneralLedgerInner() {
  // Drilled into from a report number: ?accountId=&from=&to=
  const sp = useSearchParams();
  const { customers, projects } = useData() as { customers: any[]; projects: any[] };
  const period = useRangePeriod();
  const { from, to } = period;
  const [accounts, setAccounts] = useState<any[]>([]);
  const [suppliers, setSuppliers] = useState<any[]>([]);
  const [accountId, setAccountId] = useState(sp.get("accountId") || "");
  const [customerId, setCustomerId] = useState(sp.get("customerId") || "");
  const [projectId, setProjectId] = useState(sp.get("projectId") || "");
  const [nameId, setNameId] = useState(sp.get("nameId") || "");
  const [data, setData] = useState<{ accounts: GlAccount[]; meta: { entity: string; currency: string } } | null>(null);
  const [dataKey, setDataKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [columns, setColumns] = useStoredColumns("general-ledger-columns", VALID_COLUMNS, DEFAULT_GL_COLUMNS);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<{ key: string; dir: SortDir } | null>(null);
  const [customise, setCustomise] = useState(false);

  // A link from a statement carries its own window; apply it once, before the first load.
  useEffect(() => {
    const f = sp.get("from"), t = sp.get("to");
    if (f && t) period.setRange(f, t);
    else if (t) period.setTo(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { fetch("/api/accounting/accounts").then(r => r.json()).then(a => setAccounts(Array.isArray(a) ? a : [])).catch(() => {}); }, []);
  useEffect(() => { fetch("/api/payables/suppliers").then(r => r.json()).then(d => setSuppliers(Array.isArray(d) ? d : (d?.suppliers ?? []))).catch(() => {}); }, []);

  // The filters that produce a view, as one string: stored with the data so an export is only offered when what is
  // on screen was fetched with exactly the filters now selected (overlapping requests can otherwise cross over).
  const queryString = () => {
    const qs = new URLSearchParams({ statement: "general-ledger", from, to });
    if (accountId) qs.set("accountId", accountId);
    if (customerId) qs.set("customerId", customerId);
    if (projectId) qs.set("projectId", projectId);
    if (nameId) qs.set("nameId", nameId);
    return qs.toString();
  };

  async function run() {
    setLoading(true); setErr(null);
    const key = queryString();
    try {
      const res = await fetch(`/api/financials?${key}`);
      const d = await res.json();
      if (!res.ok || d?.error) throw new Error(d?.error || "Could not load the General Ledger.");
      setData(d); setDataKey(key); setCollapsed(new Set());
    } catch (e: any) {
      setErr(e?.message || "Could not load the General Ledger.");
    } finally { setLoading(false); }
  }
  useEffect(() => { if (from <= to) run(); /* eslint-disable-next-line */ }, [accountId, customerId, projectId, nameId, from, to]);

  // What is shown: each account's postings, ordered by the clicked column when one is chosen.
  const shown = useMemo<GlAccount[]>(
    () => (data?.accounts ?? []).map((a) => (sort ? { ...a, rows: sortGlRows(a.rows, sort.key, sort.dir) } : a)),
    [data, sort],
  );
  const totals = useMemo(() => glGrandTotals(shown), [shown]);

  const exportModel = useMemo(() => {
    // Not while refreshing, not for a failed response, and not when the data on screen was fetched with other filters.
    if (!data || err || loading || dataKey !== queryString()) return null;
    const params: { label: string; value: string }[] = [];
    // A filter is always stated, even when its name is not in the lookup list (e.g. a drill-in for an inactive account).
    const named = (id: string, label: string, name: string | undefined) => { if (id) params.push({ label, value: name ?? "(filtered — name unavailable)" }); };
    const acct = accounts.find((a) => a.id === accountId);
    named(accountId, "Account", acct ? `${acct.code ? `${acct.code} · ` : ""}${acct.name}` : undefined);
    named(customerId, "Customer", customers.find((c: any) => c.id === customerId)?.name);
    const sup = suppliers.find((s: any) => s.id === nameId);
    named(nameId, "Supplier", sup ? (sup.displayName || sup.name) : undefined);
    named(projectId, "Project", projects.find((p: any) => p.id === projectId)?.name);
    try {
      return buildGeneralLedgerModel(shown, {
        title: "General Ledger",
        periodLine: `For the period ${formatDateLong(from)} to ${formatDateLong(to)}`,
        params, columns, entity: data.meta?.entity ?? "", currency: data.meta?.currency ?? null,
      });
    } catch (e) {
      console.error("Could not build the export model", e);
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, err, loading, dataKey, shown, columns, accounts, accountId, customers, customerId, suppliers, nameId, projects, projectId, from, to]);

  // Saved views remember the FILTERS (not the dates: an absolute date goes stale). A stored id is applied only if it
  // is still in the list the screen loaded, so a deleted account or project falls back to "All".
  const currentView: ViewParams = { accountId, customerId, nameId, projectId };
  function applyView(v: ViewParams) {
    const ids = (list: any[]) => ["", ...list.map((x) => String(x.id))];
    setAccountId(pickOption(v.accountId, ids(accounts), ""));
    setCustomerId(pickOption(v.customerId, ids(customers), ""));
    setNameId(pickOption(v.nameId, ids(suppliers), ""));
    setProjectId(pickOption(v.projectId, ids(projects), ""));
  }

  const defs = columns.map((k) => glColumn(k)!).filter(Boolean);
  const labelAt = labelColumnIndex(defs);
  const at = (k: string) => columns.indexOf(k);
  const toggleGroup = (id: string) => setCollapsed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const sortBy = (key: string) => setSort((s) => (s?.key === key ? (s.dir === "asc" ? { key, dir: "desc" } : null) : { key, dir: "asc" }));

  function cell(r: GlRow, key: string) {
    const d = glColumn(key)!;
    const v = glCell(r, key);
    if (v == null) return null;
    if (key === "balance") return fmtSigned(v as number);
    if (d.kind === "money") return fmt.num2(v as number);
    if (d.kind === "date") return formatDateShort(String(v));
    if (key === "no") return <Link href={`/accounting/transactions/${r.entryId}`} className="text-teal-400 hover:underline">{String(v)}</Link>;
    return String(v);
  }
  // A row of figures under the same columns: the label sits in the first text column, never over a figure.
  const summaryCells = (label: string, vals: { debit?: number; credit?: number; balance?: number }, bold = true) => (
    <tr className={`border-b border-stone-800 ${bold ? "font-semibold text-stone-100" : "text-stone-400"}`}>
      {defs.map((d, i) => (
        <td key={d.key} className={d.kind === "money" ? listNumCell : listCell}>
          {i === labelAt ? label
            : i === at("debit") && vals.debit != null ? fmt.num2(vals.debit)
            : i === at("credit") && vals.credit != null ? fmt.num2(vals.credit)
            : i === at("balance") && vals.balance != null ? fmtSigned(vals.balance) : null}
        </td>
      ))}
    </tr>
  );

  return (
    <ReportShell title="General Ledger" sub={`${data?.meta?.entity ?? ""} — every posting to every account, with its running balance.`} icon={BookOpen} onRefresh={run} loading={loading} exportModel={exportModel}>
      <ReportToolbar actions={<>
        <SavedViewsMenu reportKey="general-ledger" current={currentView} onApply={applyView} />
        <CollapseButtons onCollapse={() => setCollapsed(new Set(shown.map((a) => a.account.id)))} onExpand={() => setCollapsed(new Set())} />
        <CustomiseButton onClick={() => setCustomise(true)} />
        <Spinner show={loading} />
      </>}>
        <RangeControls period={period} />
        <div><label className={reportLabel}>Account</label>
          <SelectField value={accountId} onChange={e => setAccountId(e.target.value)} className="h-8 min-w-[220px] text-[12px]">
            <option value="">All accounts</option>
            {accounts.map(a => <option key={a.id} value={a.id}>{a.code ? `${a.code} · ` : ""}{a.name}</option>)}
          </SelectField>
        </div>
        <div><label className={reportLabel}>Customer</label>
          <SelectField value={customerId} onChange={e => setCustomerId(e.target.value)} className="h-8 min-w-[180px] text-[12px]">
            <option value="">All customers</option>
            {customers.map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
        </div>
        <div><label className={reportLabel}>Supplier</label>
          <SelectField value={nameId} onChange={e => setNameId(e.target.value)} className="h-8 min-w-[180px] text-[12px]">
            <option value="">All suppliers</option>
            {suppliers.map((s: any) => <option key={s.id} value={s.id}>{s.displayName || s.name}</option>)}
          </SelectField>
        </div>
        <div><label className={reportLabel}>Project</label>
          <SelectField value={projectId} onChange={e => setProjectId(e.target.value)} className="h-8 min-w-[180px] text-[12px]">
            <option value="">All projects</option>
            {projects.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </SelectField>
        </div>
      </ReportToolbar>

      {from > to && <div className="rounded-lg bg-amber-950/30 border border-amber-800/40 text-amber-300 text-[12px] px-3 py-2 mb-3">The start date is after the end date.</div>}
      {err && <div className="rounded-lg bg-rose-950/30 border border-rose-800/40 text-rose-300 text-[12px] px-3 py-2 mb-3">{err}</div>}

      <ReportSheet>
        <ReportTitleBlock entity={data?.meta?.entity} title="General Ledger" periodLine={`${formatDateLong(from)} – ${formatDateLong(to)}`} note={data ? `All amounts in ${data.meta.currency}` : undefined} />
        {!data ? null : shown.length === 0 ? (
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
                {shown.map((a) => {
                  const id = a.account.id;
                  const shut = collapsed.has(id);
                  const t = accountTotals(a);
                  const heading = accountHeading(a);
                  return (
                    <GroupRows key={id}>
                      <tr className="bg-stone-950/60 border-b border-stone-800 cursor-pointer hover:bg-stone-950" onClick={() => toggleGroup(id)}>
                        <td colSpan={defs.length} className="px-2 py-1.5 font-semibold text-stone-100">
                          <span className="inline-flex items-center gap-1.5">
                            {shut ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                            {heading} <span className="font-normal text-stone-500">({a.rows.length})</span>
                            {shut && <span className="ml-3 font-normal text-stone-400 tabular-nums">Balance {fmtSigned(a.closing)}</span>}
                          </span>
                        </td>
                      </tr>
                      {!shut && summaryCells("Opening balance", { balance: a.opening }, false)}
                      {!shut && a.rows.map((r, i) => (
                        <tr key={i} className="border-b border-stone-800/50 hover:bg-stone-800/30">
                          {defs.map((d) => (
                            <td key={d.key} className={`${d.kind === "money" ? listNumCell : listCell} text-stone-300 ${d.key === "description" ? "max-w-[280px] truncate" : "whitespace-nowrap"}`}>{cell(r, d.key)}</td>
                          ))}
                        </tr>
                      ))}
                      {!shut && summaryCells(`Total for ${heading}`, { debit: t.debit, credit: t.credit, balance: a.closing })}
                    </GroupRows>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="font-semibold text-white border-t border-stone-700">
                  {defs.map((d, i) => (
                    <td key={d.key} className={d.kind === "money" ? listNumCell : listCell}>
                      {i === labelAt ? "TOTAL" : i === at("debit") ? fmt.num2(totals.debit) : i === at("credit") ? fmt.num2(totals.credit) : null}
                    </td>
                  ))}
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </ReportSheet>

      {customise && <ColumnsDrawer registry={GL_COLUMNS} groups={GL_COLUMN_GROUPS} columns={columns} defaults={DEFAULT_GL_COLUMNS} onChange={setColumns} onClose={() => setCustomise(false)} />}
    </ReportShell>
  );
}

/** Fragment wrapper so an account's rows can share one key inside <tbody>. */
function GroupRows({ children }: { children: React.ReactNode }) { return <>{children}</>; }
