"use client";

/** AR/AP Aging and Sales-Tax Liability reports (native, from the GL). */

import { Fragment, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { RefreshCw, Users, Building2, Receipt, ArrowLeft, ChevronDown, ChevronRight } from "lucide-react";
import { fmt, formatDateLong, localToday } from "@/lib/format";
import { useAsAtPeriod, useRangePeriod } from "@/components/use-report-period";
import { groupAging, grandTotals, SUMMARY_BUCKETS } from "@/lib/accounting/aging-summary";
import { AsAtControls, CollapseButtons, CustomiseButton, ReportTitleBlock as AgingTitle, RangeControls, ReportSheet, ReportTitleBlock, ReportToolbar } from "@/components/report-frame";
import { Drawer, SelectField, tableHead } from "@/components/form-kit";
import { ReportShell } from "@/components/ui";
import { useData } from "@/components/data-provider";
import { buildAgingModel, AGING_BUCKETS, AGING_BUCKET_LABEL } from "@/lib/reports/builders/aging";
import { buildTaxLiabilityModel } from "@/lib/reports/builders/tax-liability";
import { useListView, ListHead, listTable, listRow, listCell, listNumCell, listMoneyCell, type ListColumn } from "@/components/list-view";

const money = fmt.num2;
// Home-currency GL figures (no per-row currency) — kept on fmt.num2 exactly
// as before rather than ListColumn's `money` typing. See stock-reports.tsx
// for the fuller explanation.
const footCls = "border-t-2 border-stone-800 bg-stone-900/60 font-semibold";

// One definition, shared with the export, so the screen and the exported file label the buckets identically.
const BUCKETS = AGING_BUCKETS;
const BUCKET_LABEL = AGING_BUCKET_LABEL;

// What the Customise > Filters panel can narrow the aged report by (QuickBooks offers the same list).
const FILTER_FIELDS = [
  { key: "partyId", label: "Customer", labelAp: "Supplier" },
  { key: "classId", label: "Class" },
  { key: "locationId", label: "Location" },
  { key: "regionId", label: "Region" },
  { key: "projectId", label: "Project" },
  { key: "costCentreId", label: "Cost centre" },
] as const;
type FilterKey = (typeof FILTER_FIELDS)[number]["key"];
type FilterOptions = Record<FilterKey, { id: string; name: string }[]>;
const NO_OPTIONS: FilterOptions = { partyId: [], classId: [], locationId: [], regionId: [], projectId: [], costCentreId: [] };

/** The choices for each filter, fetched once when the panel is first opened. A list that fails is just empty. */
function useFilterOptions(side: "receivable" | "payable", open: boolean): FilterOptions {
  const [opts, setOpts] = useState<FilterOptions>(NO_OPTIONS);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!open || loaded) return;
    setLoaded(true);
    const list = (u: string) => fetch(u).then(r => r.json()).then(x => (Array.isArray(x) ? x : [])).catch(() => []);
    Promise.all([
      list(side === "receivable" ? "/api/parties/customers?native=1" : "/api/parties/suppliers?native=1"),
      list("/api/accounting/dimensions"), list("/api/regions"), list("/api/projects"),
    ]).then(([party, dims, regions, projs]) => {
      const pick = (rows: any[]) => rows.map(r => ({ id: String(r.id), name: String(r.name ?? r.code ?? "") })).filter(r => r.name).sort((a, b) => a.name.localeCompare(b.name));
      const dim = (t: string) => pick(dims.filter((d: any) => d.dimensionType === t && d.active !== false));
      setOpts({ partyId: pick(party), classId: dim("Class"), locationId: dim("Location"), regionId: pick(regions), projectId: pick(projs), costCentreId: dim("CostCentre") });
    });
  }, [open, loaded, side]);
  return opts;
}

export function AgingReport({ side }: { side: "receivable" | "payable" }) {
  const [data, setData] = useState<any>(null);
  const [filters, setFilters] = useState<Partial<Record<FilterKey, string>>>({});
  const [filterOpen, setFilterOpen] = useState(false);
  const [view, setView] = useState<"summary" | "detail">("summary");
  const [shut, setShut] = useState<Set<string>>(new Set());
  const filterOptions = useFilterOptions(side, filterOpen);
  const activeFilters = FILTER_FIELDS.filter(f => filters[f.key]);
  const filterQuery = activeFilters.map(f => `&${f.key}=${encodeURIComponent(filters[f.key]!)}`).join("");
  const asAtPeriod = useAsAtPeriod();
  const { asOf } = asAtPeriod;
  const isAR = side === "receivable";
  // Clear first so a new "As of" date is never exported over the previous date's figures; a failed request is flagged so it is never exported as "nothing outstanding".
  async function load() { setData(null); setData(await fetch(`/api/accounting/aging?side=${side}&asOf=${asOf}${filterQuery}`).then(r => r.json()).catch(() => ({ rows: [], buckets: {}, total: 0, failed: true }))); }
  useEffect(() => { load(); }, [asOf, filterQuery]);
  const rows = data?.rows ?? [];
  const groups = useMemo(() => groupAging(rows), [rows]);
  const grand = useMemo(() => grandTotals(groups), [groups]);

  const COLS = useMemo<ListColumn<any>[]>(() => [
    { key: "doc",    label: "Doc",  sort: r => r.docNumber, filter: { kind: "text", value: r => r.docNumber } },
    { key: "party",  label: isAR ? "Customer" : "Supplier", sort: r => r.party, filter: { kind: "text", value: r => r.party } },
    { key: "due",    label: "Due",  sort: r => r.dueDate },
    { key: "age",    label: "Age",  sort: r => r.bucket, filter: { kind: "multi", value: r => BUCKET_LABEL[r.bucket] ?? r.bucket } },
    { key: "total",  label: "Total", align: "right", sort: r => Number(r.total) || 0, descFirst: true },
    { key: "open",   label: "Open",  align: "right", sort: r => Number(r.open) || 0, descFirst: true },
  ], [isAR]);
  const lv = useListView(rows, COLS, { storageKey: `finance-aging-${side}` });

  // Export / Print / PDF: the buckets, and the documents the list is showing right now (after the user's sort and filters).
  let org: { name: string; displayName: string | null; currency: string } | null = null;
  try { org = useData().orgSettings; } catch { org = null; }
  const exportModel = useMemo(() => {
    if (data === null || data.failed || data.error) return null;
    try {
      return buildAgingModel(data, lv.rows, {
        side, asOf,
        entity: org ? (org.displayName || org.name) : "",
        currency: org?.currency ?? null,
        asOfLine: `As at ${fmt.shortDate(asOf)}`,
      });
    } catch (e) {
      console.error("Could not build the export model", e);
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, lv.rows, side, asOf, org?.name, org?.displayName, org?.currency]);

  return (
    <ReportShell title={isAR ? "Aged Receivables" : "Aged Payables"} sub={isAR ? "Open customer invoices bucketed by how overdue they are." : "Open supplier bills bucketed by how overdue they are."} icon={isAR ? Users : Building2} onRefresh={load} loading={data === null} exportModel={exportModel}>
      <ReportToolbar actions={<CustomiseButton onClick={() => setFilterOpen(true)} />}><AsAtControls period={asAtPeriod} /></ReportToolbar>
      {activeFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 mb-3 text-[12px]">
          <span className="text-stone-500">Filtered by</span>
          {activeFilters.map(f => (
            <button key={f.key} onClick={() => setFilters(x => ({ ...x, [f.key]: "" }))} className="h-6 inline-flex items-center gap-1 rounded-md bg-stone-800 ring-1 ring-stone-700 px-2 text-stone-200 hover:text-white" title="Remove this filter">
              {(!isAR && "labelAp" in f ? f.labelAp : f.label)}: {filterOptions[f.key].find(o => o.id === filters[f.key])?.name ?? "selected"} ✕
            </button>
          ))}
          <button onClick={() => setFilters({})} className="text-teal-400 hover:underline ml-1">Clear all</button>
        </div>
      )}
      {filterOpen && (
        <Drawer title="Customise" subtitle="Filters" size="md" onClose={() => setFilterOpen(false)}
          footer={<div className="flex justify-between gap-2"><button onClick={() => setFilters({})} className="h-8 px-3 text-[12px] text-stone-300 hover:text-white">Clear all</button><button onClick={() => setFilterOpen(false)} className="h-8 rounded-lg bg-brand-600 px-4 text-[12px] font-medium text-white">Done</button></div>}>
          <p className="text-[12px] text-stone-400 mb-3">Show only {isAR ? "receivables" : "payables"} that match every filter you set. Filters apply to the screen and to the Excel, PDF and Print export.</p>
          <div className="space-y-3">
            {FILTER_FIELDS.map(f => (
              <div key={f.key}>
                <label className="block text-[11px] font-medium text-stone-400 mb-1">{!isAR && "labelAp" in f ? f.labelAp : f.label}</label>
                <SelectField value={filters[f.key] ?? ""} onChange={e => setFilters(x => ({ ...x, [f.key]: e.target.value }))} className="h-8 w-full text-[12px]">
                  <option value="">All</option>
                  {filterOptions[f.key].map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
                </SelectField>
              </div>
            ))}
          </div>
        </Drawer>
      )}
      <div className="flex items-center gap-2 mb-3">
        {(["summary", "detail"] as const).map(v => (
          <button key={v} onClick={() => setView(v)} className={`h-8 px-3 rounded-md text-[12px] ring-1 ${view === v ? "ring-stone-600 bg-stone-700 text-stone-100" : "ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200"}`}>{v === "summary" ? "Summary" : "Detail"}</button>
        ))}
        {view === "summary" && <CollapseButtons onCollapse={() => setShut(new Set(groups.map(g => g.key)))} onExpand={() => setShut(new Set())} />}
      </div>
      {view === "summary" && (
        <ReportSheet>
          <AgingTitle entity={org ? (org.displayName || org.name) : ""} title={isAR ? "A/R Ageing Summary Report" : "A/P Ageing Summary Report"} periodLine={`As at ${formatDateLong(asOf)}`} note={org ? `All amounts in ${org.currency}` : undefined} />
          <div className="overflow-x-auto border-t border-stone-800">
            <table className={`${listTable} min-w-[760px]`}>
              <thead>
                <tr className={tableHead}>
                  <th className="px-2 py-2 text-left" />
                  {SUMMARY_BUCKETS.map(b => <th key={b} className="px-2 py-2 text-right uppercase">{BUCKET_LABEL[b]}</th>)}
                  <th className="px-2 py-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {data === null && <tr><td colSpan={7} className="px-4 py-8 text-center text-stone-500">Loading…</td></tr>}
                {data !== null && groups.length === 0 && <tr><td colSpan={7} className="px-4 py-8 text-center text-stone-500">Nothing outstanding.</td></tr>}
                {groups.map(g => {
                  const closed = shut.has(g.key);
                  return (
                    <Fragment key={g.key}>
                      <tr className="bg-stone-950/60 border-b border-stone-800 cursor-pointer hover:bg-stone-950" onClick={() => setShut(x => { const n = new Set(x); if (n.has(g.key)) n.delete(g.key); else n.add(g.key); return n; })}>
                        <td className="px-2 py-1.5 font-semibold text-stone-100" colSpan={closed ? 1 : 7}>
                          <span className="inline-flex items-center gap-1.5">{closed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}{g.name}</span>
                        </td>
                        {closed && <>{SUMMARY_BUCKETS.map(b => <td key={b} className={`${listNumCell} font-semibold text-stone-200`}>{g.totals[b] ? money(g.totals[b]) : ""}</td>)}<td className={`${listNumCell} font-semibold text-stone-100`}>{money(g.totals.total)}</td></>}
                      </tr>
                      {!closed && g.lines.map(l => (
                        <tr key={l.key} className="border-b border-stone-800/50 hover:bg-stone-800/30">
                          <td className={`${listCell} pl-7 text-stone-300`}>{l.label}</td>
                          {SUMMARY_BUCKETS.map(b => <td key={b} className={`${listNumCell} text-stone-300`}>{l.amounts[b] ? money(l.amounts[b]) : ""}</td>)}
                          <td className={`${listNumCell} text-stone-200`}>{money(l.amounts.total)}</td>
                        </tr>
                      ))}
                      {!closed && (
                        <tr className="border-b border-stone-800 font-semibold text-stone-100">
                          <td className={listCell}>Total for {g.name}</td>
                          {SUMMARY_BUCKETS.map(b => <td key={b} className={listNumCell}>{g.totals[b] ? money(g.totals[b]) : ""}</td>)}
                          <td className={listNumCell}>{money(g.totals.total)}</td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
              {groups.length > 0 && (
                <tfoot><tr className={`${footCls} text-white`}>
                  <td className={listCell}>Total</td>
                  {SUMMARY_BUCKETS.map(b => <td key={b} className={listNumCell}>{money(grand[b])}</td>)}
                  <td className={listNumCell}>{money(grand.total)}</td>
                </tr></tfoot>
              )}
            </table>
          </div>
        </ReportSheet>
      )}
      {view === "detail" && <>
      <div className="grid grid-cols-5 gap-2 mb-4">
        {BUCKETS.map(b => (
          <div key={b} className={`rounded-lg border p-3 ${b === "90+" ? "border-rose-800/50 bg-rose-500/5" : "border-stone-800 bg-stone-900"}`}>
            <div className="text-[10px] uppercase tracking-wide text-stone-500">{BUCKET_LABEL[b]}{b !== "current" ? " days" : ""}</div>
            <div className={`text-[15px] font-semibold tabular-nums ${b === "90+" ? "text-rose-400" : "text-stone-100"}`}>{money(data?.buckets?.[b])}</div>
          </div>
        ))}
      </div>
      <div className="rounded-lg bg-stone-900 border border-stone-800 overflow-hidden"><div className="overflow-x-auto">
        <table className={`${listTable} min-w-[680px]`}>
          <ListHead lv={lv} />
          <tbody>
            {data === null && <tr><td colSpan={6} className="px-4 py-8 text-center text-stone-500">Loading…</td></tr>}
            {data !== null && lv.rows.length === 0 && <tr><td colSpan={6} className="px-4 py-8 text-center text-stone-500">Nothing outstanding.</td></tr>}
            {lv.rows.map((r: any) => (
              <tr key={r.id} className={listRow()}>
                <td className={`${listCell} font-mono text-[12px]`}><Link href={`/accounting/transactions/${r.id}`} className="text-emerald-400 hover:text-emerald-300 hover:underline">{r.docNumber}</Link></td>
                <td className={`${listCell} text-stone-200`}>{r.party}</td>
                <td className={`${listCell} text-stone-400`}>{fmt.shortDate(r.dueDate)}</td>
                <td className={listCell}><span className={`text-[11px] ${r.bucket === "90+" ? "text-rose-400" : r.bucket === "current" ? "text-stone-500" : "text-amber-400"}`}>{BUCKET_LABEL[r.bucket]}</span></td>
                <td className={`${listNumCell} text-stone-400`}>{money(r.total)}</td>
                <td className={`${listMoneyCell} text-stone-200`}>{money(r.open)}</td>
              </tr>
            ))}
          </tbody>
          {data !== null && lv.rows.length > 0 && <tfoot><tr className={footCls}><td className="px-2 py-2.5 text-stone-200" colSpan={5}>Total {isAR ? "receivable" : "payable"}</td><td className={listMoneyCell}><span className="text-white">{money(data.total)}</span></td></tr></tfoot>}
        </table>
      </div></div>
      </>}
    </ReportShell>
  );
}

export function TaxLiabilityReport() {
  const [data, setData] = useState<any>(null);
  const period = useRangePeriod();
  const { from, to } = period;
  // The period the figures on screen were fetched for: the export is held back unless it matches the dates selected now.
  const [loadedKey, setLoadedKey] = useState("");
  async function load() {
    const key = `${from}|${to}`;
    setData(null);
    setData(await fetch(`/api/accounting/tax-liability?from=${from}&to=${to}`).then(r => r.json()).catch(() => null));
    setLoadedKey(key);
  }
  useEffect(() => { load(); }, [from, to]);
  let taxOrg: { name: string; displayName: string | null; currency: string } | null = null;
  try { taxOrg = useData().orgSettings; } catch { taxOrg = null; }
  const exportModel = useMemo(() => {
    if (data === null || data.error || data.closingBalance == null || loadedKey !== `${from}|${to}`) return null;
    try {
      return buildTaxLiabilityModel(data, {
        entity: taxOrg ? (taxOrg.displayName || taxOrg.name) : "",
        currency: taxOrg?.currency ?? null,
        periodLine: `For the period ${fmt.shortDate(from)} to ${fmt.shortDate(to)}`,
        from, to,
      });
    } catch (e) {
      console.error("Could not build the export model", e);
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, loadedKey, from, to, taxOrg?.name, taxOrg?.displayName, taxOrg?.currency]);
  const Row = ({ label, value, strong, hint }: { label: string; value: number; strong?: boolean; hint?: string }) => (
    <div className={`flex items-center justify-between px-4 py-2.5 border-b border-stone-800/60 ${strong ? "bg-stone-950/40" : ""}`}>
      <div><span className={strong ? "font-semibold text-stone-100" : "text-stone-300"}>{label}</span>{hint && <span className="text-[11px] text-stone-500 ml-2">{hint}</span>}</div>
      <span className={`tabular-nums ${strong ? "font-semibold text-stone-100" : "text-stone-300"}`}>{money(value)}</span>
    </div>
  );
  return (
    <ReportShell title="Sales Tax Liability" sub="Output tax collected on sales, less input tax reclaimed on purchases, for the period." icon={Receipt} onRefresh={load} loading={data === null} exportModel={exportModel}>
      <ReportToolbar><RangeControls period={period} /></ReportToolbar>
      <ReportSheet narrow>
        <ReportTitleBlock entity={taxOrg ? (taxOrg.displayName || taxOrg.name) : ""} title="Sales Tax Liability" periodLine={`For the period ${fmt.shortDate(from)} to ${fmt.shortDate(to)}`} note={taxOrg ? `All amounts in ${taxOrg.currency}` : undefined} />
        {data === null ? <div className="px-4 py-8 text-center text-stone-500 border-t border-stone-800">Loading…</div> : (<div className="border-t border-stone-800">
          <Row label="Opening balance" value={data.openingBalance} hint="owed at period start" />
          <Row label="Output tax (on sales)" value={data.outputTax} />
          <Row label="Input tax (on purchases)" value={data.inputTax ? -data.inputTax : 0} />
          {data.adjustments !== 0 && <Row label="Adjustments / payments" value={data.adjustments} />}
          <Row label="Net for period" value={data.netLiability} strong />
          <Row label="Closing balance (payable)" value={data.closingBalance} strong hint="owed to tax authority" />
        </div>)}
      </ReportSheet>
    </ReportShell>
  );
}
