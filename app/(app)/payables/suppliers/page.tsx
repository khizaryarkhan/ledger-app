"use client";

import { useState, useEffect, useMemo, useCallback, memo } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  Search,
  Plus,
  Users,
  AlertCircle,
  LayoutGrid,
  List,
} from "lucide-react";
import { Card, Badge, Button, Input, Select, Modal } from "@/components/ui";
import { fmt } from "@/lib/format";
import { SelectField, control } from "@/components/form-kit";
import { PartyDrawer } from "@/components/party-drawer";
import { TxnPeek, isRowClickOnControl } from "@/components/txn-peek";
import { ListExportButton, exportRowsToExcel, type ExportColumn } from "@/components/list-chrome";
import {
  useListView, ListPage, ListPageHeader, ListDivider, ListToolbar, ListChips, ListScroll, ListHead, ListFoot,
  listTable, listRow, listCheckCell, listCheckbox, listMoneyCell, listNumCell, type ListColumn,
} from "@/components/list-view";

// ── Supplier card (grid view) — mirrors AR CustomerCard ────────────────────────
const SupplierCard = memo(function SupplierCard({
  s, isSelected, onToggle,
}: { s: any; isSelected: boolean; onToggle: (id: string) => void }) {
  return (
    <div className={`relative rounded-lg ring-1 transition-colors ${isSelected ? "ring-violet-500 ring-2" : "ring-stone-700 hover:ring-stone-600"}`}>
      <div className="absolute top-3 left-3 z-10">
        <input type="checkbox" checked={isSelected} onChange={() => onToggle(s.id)}
          className="rounded border-stone-600 cursor-pointer" onClick={(e) => e.stopPropagation()} />
      </div>
      <Link href={`/payables/suppliers/${s.id}`}>
        <Card className="cursor-pointer h-full ring-0 hover:ring-0">
          <div className="flex items-start gap-3 mb-3 pl-5">
            <div className="w-10 h-10 rounded-md bg-gradient-to-br from-stone-700 to-stone-800 flex items-center justify-center text-stone-300 text-sm font-semibold flex-shrink-0">
              {(s.name || "?").split(" ").slice(0, 2).map((w: string) => w[0]).join("")}
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-sm font-semibold text-white truncate">{s.name}</div>
              <div className="text-[11px] text-stone-500 mt-0.5">
                {s.code ? `${s.code} · ` : ""}{s.country || "—"}
              </div>
              <div className="flex items-center gap-1.5 mt-1 flex-wrap">
                <span className="text-[10px] bg-stone-800 text-stone-400 px-1.5 py-0.5 rounded font-medium">{normalizeSource(s.source)}</span>
              </div>
            </div>
            <div className="flex flex-col gap-1 items-end">
              {s.riskRating === "High" && <Badge variant="red" size="sm">High</Badge>}
              {s.riskRating === "Medium" && <Badge variant="yellow" size="sm">Med</Badge>}
              {s.status !== "Active" && <Badge variant="orange" size="sm">{s.status}</Badge>}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2 pt-3 border-t border-stone-800">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-stone-500 font-semibold">Outstanding</div>
              <div className="text-sm font-semibold text-white tabular-nums mt-0.5">{fmt.money(s.totalOutstanding, s.currency)}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-stone-500 font-semibold">Overdue</div>
              <div className={`text-sm font-semibold tabular-nums mt-0.5 ${s.overdueCount > 0 ? "text-rose-400" : "text-white"}`}>{s.overdueCount || 0}</div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-stone-500 font-semibold">Open bills</div>
              <div className="text-sm font-semibold text-white tabular-nums mt-0.5">{s.openBillsCount}</div>
            </div>
          </div>
        </Card>
      </Link>
    </div>
  );
});

// ── Types ────────────────────────────────────────────────────────────────────

type SupplierStatus = "Active" | "Inactive" | "Suspended";
type SupplierSource = "qbo" | "xero" | "manual";

interface Supplier {
  id: string;
  name: string;
  displayName?: string;
  code?: string;
  email?: string;
  phone?: string;
  currency: string;
  paymentTerms?: number;
  status: SupplierStatus;
  source: SupplierSource | string;
  lastSynced?: string;
  country?: string;
  taxNumber?: string;
  riskRating?: string;
  totalOutstanding: number;
  overdueCount: number;
  openBillsCount: number;
  createdAt?: string;
}

type StatusFilter = "All" | "Active" | "Inactive" | "Suspended";
type SourceFilter = "All" | "QBO" | "Xero" | "Manual";

// ── Helpers ───────────────────────────────────────────────────────────────────

function normalizeSource(source: string | undefined | null): string {
  if (!source) return "Manual";
  const map: Record<string, string> = { qbo: "QBO", xero: "Xero", manual: "Manual" };
  return map[source.toLowerCase()] ?? source;
}

function sourceBadgeVariant(source: string): string {
  const normalized = normalizeSource(source);
  const map: Record<string, string> = { QBO: "blue", Xero: "purple", Manual: "neutral" };
  return map[normalized] ?? "neutral";
}

function statusBadgeVariant(status: SupplierStatus) {
  return status === "Active" ? "green" : "neutral";
}

function riskBadgeVariant(risk: string | undefined | null): string {
  const map: Record<string, string> = { Low: "green", Medium: "yellow", High: "red" };
  return (risk && map[risk]) ?? "neutral";
}

// ── Column definitions — sort + funnel filter per column, board-style ─────────
// Risk/Status/Source stay ALSO as header selects (below) because the grid view
// has no column headers to hang a funnel from; the list view adds these column
// filters on top, same split as the AR Customers list (customers/page.tsx).
const SUPPLIER_COLS: ListColumn<Supplier>[] = [
  { key: "name",             label: "Supplier", sort: r => r.name, filter: { kind: "text", value: r => r.name } },
  { key: "code",             label: "Code",     sort: r => r.code ?? "", filter: { kind: "text", value: r => r.code } },
  { key: "country",          label: "Country",  sort: r => r.country, filter: { kind: "multi", value: r => r.country } },
  { key: "email",            label: "Email",    sort: r => r.email ?? "", filter: { kind: "text", value: r => r.email } },
  { key: "phone",            label: "Phone",    sort: r => r.phone ?? "" },
  { key: "currency",         label: "Currency", sort: r => r.currency ?? "", filter: { kind: "multi", value: r => r.currency } },
  { key: "riskRating",       label: "Risk",     sort: r => r.riskRating, filter: { kind: "multi", value: r => r.riskRating } },
  { key: "status",           label: "Status",   sort: r => r.status, filter: { kind: "multi", value: r => r.status } },
  { key: "source",           label: "Source",   sort: r => normalizeSource(r.source), filter: { kind: "multi", value: r => normalizeSource(r.source) } },
  { key: "totalOutstanding", label: "Outstanding", sort: r => r.totalOutstanding ?? 0, descFirst: true, align: "right",
    money: r => ({ amount: r.totalOutstanding ?? 0, currency: r.currency }) },
  { key: "overdueCount",     label: "Overdue",    sort: r => r.overdueCount ?? 0, descFirst: true, align: "right", sum: r => r.overdueCount ?? 0 },
  { key: "openBillsCount",   label: "Open Bills", sort: r => r.openBillsCount ?? 0, descFirst: true, align: "right", sum: r => r.openBillsCount ?? 0 },
];

const SUPPLIER_EXPORT: ExportColumn<Supplier>[] = [
  { header: "Supplier", value: (s) => s.name, width: 30 },
  { header: "Code", value: (s) => s.code, width: 12 },
  { header: "Email", value: (s) => s.email, width: 30 },
  { header: "Phone", value: (s) => s.phone, width: 18 },
  { header: "Country", value: (s) => s.country, width: 16 },
  { header: "Currency", value: (s) => s.currency, width: 9 },
  { header: "Status", value: (s) => s.status, width: 11 },
  { header: "Risk", value: (s) => s.riskRating, width: 9 },
  { header: "Open balance", value: (s) => Number(s.totalOutstanding ?? 0), width: 14 },
  { header: "Overdue bills", value: (s) => Number(s.overdueCount ?? 0), width: 13 },
  { header: "Open bills", value: (s) => Number(s.openBillsCount ?? 0), width: 11 },
];

/** QBO-style summary strip. Money is never added across currencies: the open
 *  balance is listed once per currency, the counts are plain totals. */
function SummaryStrip({ rows }: { rows: Supplier[] }) {
  const byCcy = new Map<string, number>();
  let overdue = 0, open = 0;
  for (const s of rows) {
    byCcy.set(s.currency || "—", (byCcy.get(s.currency || "—") ?? 0) + Number(s.totalOutstanding ?? 0));
    overdue += Number(s.overdueCount ?? 0);
    open += Number(s.openBillsCount ?? 0);
  }
  const balances = [...byCcy.entries()].filter(([, v]) => v > 0.005).sort((a, b) => b[1] - a[1]);
  const tile = "flex-1 min-w-[180px] rounded-lg ring-1 ring-stone-800 bg-stone-900 px-4 py-3";
  const label = "text-[11px] uppercase tracking-wider text-stone-500 font-semibold";
  return (
    <div className="flex gap-3 px-6 py-3 border-b border-stone-800 bg-stone-950 shrink-0 flex-wrap">
      <div className={tile}>
        <div className={label}>Open balance</div>
        <div className="text-[15px] font-semibold text-stone-100 tabular-nums mt-0.5">
          {balances.length === 0 ? "—" : balances.map(([c, v]) => <div key={c}>{fmt.money(v, c)}</div>)}
        </div>
      </div>
      <div className={tile}>
        <div className={label}>Overdue bills</div>
        <div className={`text-[15px] font-semibold tabular-nums mt-0.5 ${overdue > 0 ? "text-rose-400" : "text-stone-100"}`}>{overdue}</div>
      </div>
      <div className={tile}>
        <div className={label}>Open bills</div>
        <div className="text-[15px] font-semibold text-stone-100 tabular-nums mt-0.5">{open}</div>
      </div>
      <div className={tile}>
        <div className={label}>Suppliers</div>
        <div className="text-[15px] font-semibold text-stone-100 tabular-nums mt-0.5">{rows.length}</div>
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────────

export default function SuppliersPage() {
  const router = useRouter();
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  // Supplier whose summary panel is open (QBO opens one on a row click).
  const [peekId, setPeekId] = useState<string | null>(null);
  const [riskFilter, setRiskFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("Active");
  const [sourceFilter, setSourceFilter] = useState<SourceFilter>("All");
  const [showAdd, setShowAdd] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewMode, setViewMode] = useState<"grid" | "list">("list");
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 48;

  // "Add supplier" from the Create menu (any module) lands here with ?new=1
  // and opens the same modal the inline "Add" button uses — one real add
  // flow, not a second one on a thinner accounting-only screen.
  const searchParams = useSearchParams();
  useEffect(() => {
    if (searchParams.get("new") === "1") {
      setShowAdd(true);
      router.replace("/payables/suppliers");
    }
  }, [searchParams, router]);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/payables/suppliers");
      if (!res.ok) throw new Error(`Server error ${res.status}`);
      const json = await res.json();
      setSuppliers(Array.isArray(json) ? json : json.suppliers ?? []);
    } catch (e: any) {
      setError(e.message || "Failed to load suppliers");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const filtered = useMemo(() => {
    let rows = suppliers;
    if (search) {
      const s = search.toLowerCase();
      rows = rows.filter(
        (sup) =>
          sup.name.toLowerCase().includes(s) ||
          (sup.code ?? "").toLowerCase().includes(s) ||
          (sup.email ?? "").toLowerCase().includes(s)
      );
    }
    if (riskFilter) {
      rows = rows.filter((s) => s.riskRating === riskFilter);
    }
    if (statusFilter !== "All") {
      rows = rows.filter((s) => s.status === statusFilter);
    }
    if (sourceFilter !== "All") {
      rows = rows.filter((s) => normalizeSource(s.source) === sourceFilter);
    }
    return rows;
  }, [suppliers, search, riskFilter, statusFilter, sourceFilter]);

  const lv = useListView(filtered, SUPPLIER_COLS, { storageKey: "payables-suppliers", defaultSort: "totalOutstanding", defaultDir: "desc", summary: "totalOutstanding" });

  // Prune the selection when filters hide rows (board rule).
  useEffect(() => {
    const visibleIds = new Set(lv.rows.map((s: any) => s.id));
    setSelected(prev => [...prev].some(id => !visibleIds.has(id)) ? new Set([...prev].filter(id => visibleIds.has(id))) : prev);
  }, [lv.rows]);

  const hasFilters = !!(search || riskFilter || statusFilter !== "Active" || sourceFilter !== "All");

  const allSelected = lv.rows.length > 0 && lv.rows.every((r: any) => selected.has(r.id));
  const toggleAll = useCallback(() => {
    allSelected
      ? setSelected(new Set())
      : setSelected(new Set(lv.rows.map((r: any) => r.id)));
  }, [allSelected, lv.rows]);
  const toggleOne = useCallback((id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }, []);

  // Card view pages through the same filtered + sorted rows the list shows.
  useEffect(() => { setPage(0); }, [search, riskFilter, statusFilter, sourceFilter, lv.filters]);
  const totalPages = Math.ceil(lv.rows.length / PAGE_SIZE);
  const visible = useMemo(() => lv.rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE), [lv.rows, page]);

  const td = "px-2 py-2";
  const viewBtn = (on: boolean) =>
    `flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors ${on ? "bg-violet-600 text-white shadow-sm" : "text-stone-400 hover:text-stone-200"}`;

  return (
    <ListPage>
      <ListPageHeader title="Suppliers" subtitle={<>{loading ? "Loading…" : `${lv.rows.length} supplier${lv.rows.length !== 1 ? "s" : ""}`}</>}>
        <div className="relative">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-stone-400 pointer-events-none" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, code or email…"
            className={`${control} h-8 w-56 pl-7 pr-2 text-xs`} />
        </div>
        {/* Header filters stay because the card view has no column headers to
            put a funnel on; the list view adds per-column filters on top. */}
        <SelectField value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as StatusFilter)} aria-label="Filter by status" className="w-auto h-8 text-xs">
          <option value="All">All statuses</option>
          {["Active", "Inactive", "Suspended"].map(s => <option key={s} value={s}>{s}</option>)}
        </SelectField>
        <SelectField value={riskFilter} onChange={(e) => setRiskFilter(e.target.value)} aria-label="Filter by risk" className="w-auto h-8 text-xs">
          <option value="">All risk levels</option>
          {["Low", "Medium", "High"].map(s => <option key={s} value={s}>{s}</option>)}
        </SelectField>
        <SelectField value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value as SourceFilter)} aria-label="Filter by source" className="w-auto h-8 text-xs">
          {["All", "QBO", "Xero", "Manual"].map(s => <option key={s} value={s}>{s === "All" ? "All sources" : s}</option>)}
        </SelectField>
        {hasFilters && (
          <button onClick={() => { setSearch(""); setRiskFilter(""); setStatusFilter("Active"); setSourceFilter("All"); }}
            className="text-[11px] text-stone-500 hover:text-rose-400 font-medium px-1">Clear</button>
        )}
        <ListDivider />
        <div className="flex bg-stone-800 rounded-md p-0.5 border border-stone-700">
          <button onClick={() => setViewMode("grid")} className={viewBtn(viewMode === "grid")}><LayoutGrid size={12} /> Cards</button>
          <button onClick={() => setViewMode("list")} className={viewBtn(viewMode === "list")}><List size={12} /> List</button>
        </div>
        <Button icon={Plus} size="sm" onClick={() => setShowAdd(true)}>Add supplier</Button>
      </ListPageHeader>

      {error && (
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-stone-800 bg-rose-500/10 text-rose-400 text-sm shrink-0">
          <AlertCircle size={14} />
          {error}
          <button onClick={load} className="ml-auto underline hover:no-underline text-rose-300">Retry</button>
        </div>
      )}

      {!loading && <SummaryStrip rows={lv.rows as Supplier[]} />}

      <ListToolbar lv={lv} noun="supplier" filtered={hasFilters}>
        <ListExportButton disabled={lv.rows.length === 0} onClick={() => exportRowsToExcel({
          rows: selected.size > 0 ? (lv.rows as Supplier[]).filter((s) => selected.has(s.id)) : (lv.rows as Supplier[]),
          columns: SUPPLIER_EXPORT, sheet: "Suppliers", filename: "suppliers.xlsx",
        })} />
        {viewMode === "grid" && lv.rows.length > 0 && (
          <label className="flex items-center gap-2 text-[12px] text-stone-400 cursor-pointer">
            <input type="checkbox" checked={allSelected} onChange={toggleAll} className={listCheckbox} />
            Select all
          </label>
        )}
      </ListToolbar>
      <ListChips lv={lv} />

      {loading ? (
        <div className="flex-1 overflow-auto p-5 space-y-3">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="animate-pulse bg-stone-800 rounded h-10 w-full" />
          ))}
        </div>
      ) : viewMode === "list" ? (
        <ListScroll lv={lv} empty={suppliers.length === 0 ? "No suppliers yet — add one to get started." : "No suppliers match the current filters."}>
          <table className={listTable}>
            <ListHead lv={lv} selection={{ all: allSelected, some: selected.size > 0, onToggle: toggleAll }} />
            <tbody>
              {lv.rows.map((sup: any) => {
                const isSel = selected.has(sup.id);
                return (
                  <tr key={sup.id} onClick={(e) => { if (!isRowClickOnControl(e.target)) setPeekId(sup.id); }} className={`${listRow(isSel)} cursor-pointer`}>
                    <td className={listCheckCell} onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" checked={isSel} onChange={() => toggleOne(sup.id)} className={listCheckbox} aria-label={`Select ${sup.name}`} />
                    </td>
                    <td className={`${td} font-medium text-white text-[13px] whitespace-nowrap`}>{sup.name}</td>
                    <td className={`${td} font-mono text-[12px] text-stone-500`}>{sup.code || "—"}</td>
                    <td className={`${td} text-stone-500 text-[12px]`}>{sup.country || "—"}</td>
                    <td className={`${td} text-stone-400 text-[12px] max-w-[200px] truncate`} title={sup.email ?? ""}>{sup.email || "—"}</td>
                    <td className={`${td} text-stone-400 text-[12px] whitespace-nowrap`}>{sup.phone || "—"}</td>
                    <td className={`${td} text-stone-400 text-[12px]`}>{sup.currency || "—"}</td>
                    <td className={td}>
                      {sup.riskRating ? <Badge variant={riskBadgeVariant(sup.riskRating)} size="sm">{sup.riskRating}</Badge> : <span className="text-stone-600 text-[12px]">—</span>}
                    </td>
                    <td className={td}><Badge variant={statusBadgeVariant(sup.status)} size="sm">{sup.status}</Badge></td>
                    <td className={td}><Badge variant={sourceBadgeVariant(sup.source)} size="sm">{normalizeSource(sup.source)}</Badge></td>
                    <td className={listMoneyCell}>
                      {/* Synced suppliers are paid in QuickBooks/Xero; a local payment would double count. */}
                      {sup.totalOutstanding > 0 && !["QBO", "Xero"].includes(normalizeSource(sup.source)) && (
                        <Link href={`/accounting/new/BillPayment?party=${sup.id}`} onClick={(e) => e.stopPropagation()}
                          className="mr-3 text-[12px] font-medium text-emerald-400 hover:text-emerald-300">Make payment</Link>
                      )}
                      <span className={sup.totalOutstanding > 0 ? "font-medium text-stone-300 text-[13px]" : "text-stone-500"}>{fmt.money(sup.totalOutstanding, sup.currency)}</span>
                    </td>
                    <td className={`${listNumCell} ${sup.overdueCount > 0 ? "text-rose-400 font-medium" : "text-stone-600"}`}>{sup.overdueCount > 0 ? sup.overdueCount : "—"}</td>
                    <td className={`${listNumCell} text-stone-400 text-[12px]`}>{sup.openBillsCount}</td>
                  </tr>
                );
              })}
            </tbody>
            {lv.rows.length > 0 && <ListFoot lv={lv} noun="supplier" selectable />}
          </table>
          {(() => {
            const s: any = peekId ? lv.rows.find((r: any) => r.id === peekId) : null;
            if (!s) return null;
            const synced = ["QBO", "Xero"].includes(normalizeSource(s.source));
            return (
              <TxnPeek
                title={s.name}
                status={<Badge variant={statusBadgeVariant(s.status)} size="sm">{s.status}</Badge>}
                headlineLabel="Open balance"
                headline={fmt.money(s.totalOutstanding, s.currency)}
                fields={[
                  { label: "Open bills", value: s.openBillsCount },
                  { label: "Overdue bills", value: s.overdueCount > 0 ? s.overdueCount : "None" },
                  { label: "Email", value: s.email || "—" },
                  { label: "Phone", value: s.phone || "—" },
                  { label: "Country", value: s.country || "—" },
                  { label: "Currency", value: s.currency || "—" },
                  ...(s.paymentTerms ? [{ label: "Payment terms", value: `${s.paymentTerms} days` }] : []),
                ]}
                actions={[
                  { label: "Open supplier", href: `/payables/suppliers/${s.id}` },
                  { label: "New bill", href: `/accounting/new/Bill?party=${s.id}` },
                  ...(s.totalOutstanding > 0 && !synced ? [{ label: "Make payment", href: `/accounting/new/BillPayment?party=${s.id}` }] : []),
                ]}
                onClose={() => setPeekId(null)}
              />
            );
          })()}
        </ListScroll>
      ) : (
        /* ── CARD VIEW ── */
        <div className="flex-1 overflow-auto p-4">
          {lv.rows.length === 0 ? (
            <div className="text-center text-[13px] text-stone-400 py-16">
              {suppliers.length === 0 ? "No suppliers yet — add one to get started." : "No suppliers match the current filters."}
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-3">
              {visible.map((s: any) => (
                <SupplierCard key={s.id} s={s} isSelected={selected.has(s.id)} onToggle={toggleOne} />
              ))}
            </div>
          )}
          {totalPages > 1 && (
            <div className="flex items-center justify-between px-1 mt-4">
              <span className="text-xs text-stone-500">Showing {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, lv.rows.length)} of {lv.rows.length}</span>
              <div className="flex items-center gap-1">
                <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}
                  className="px-3 py-1.5 text-xs rounded-md border border-stone-700 text-stone-400 disabled:opacity-40 hover:bg-stone-800/50">Prev</button>
                {Array.from({ length: totalPages }, (_, i) => (
                  <button key={i} onClick={() => setPage(i)}
                    className={`px-3 py-1.5 text-xs rounded-md border ${page === i ? "bg-stone-700 text-white border-stone-600" : "border-stone-700 text-stone-400 hover:bg-stone-800/50"}`}>{i + 1}</button>
                ))}
                <button onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page === totalPages - 1}
                  className="px-3 py-1.5 text-xs rounded-md border border-stone-700 text-stone-400 disabled:opacity-40 hover:bg-stone-800/50">Next</button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* One creation path: the shared supplier drawer, not a thinner second form
          that made "manual" suppliers documents could not use. */}
      {showAdd && (
        <PartyDrawer
          type="suppliers"
          onClose={() => setShowAdd(false)}
          onCreated={() => { setShowAdd(false); load(); }}
        />
      )}
    </ListPage>
  );
}
