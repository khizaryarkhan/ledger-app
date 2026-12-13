"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Card, Badge } from "@/components/ui";
import { fmt, formatDateShort } from "@/lib/format";
import { Download, Printer, Receipt, CreditCard, FileMinus, FileX, ArrowDownLeft, ArrowUpRight, BookOpen, Landmark, WalletCards, Send, ClipboardList, Truck, ShoppingCart, PackageCheck, Banknote } from "lucide-react";
import { tableHead } from "@/components/form-kit";
import { listTable, listRow, listCell, listNumCell, listCheckCell, listCheckbox } from "@/components/list-view";
import { useTableSettings } from "@/components/use-table-settings";
import { CustomizeButton, TableSettingsDrawer } from "@/components/table-settings-drawer";
import { exportRowsToExcel } from "@/components/list-chrome";
import { isDefaultSettings, pageOf, sortRows, visibleColumns, type SettingsSchema } from "@/lib/table-settings";

type Txn = {
  id: string;
  refId: string;
  txnDate: string;
  type: "Invoice" | "Credit Memo" | "Payment" | "Refund Receipt" | "Journal Entry" | "Deposit" | "Cheque Expense" | "Estimate"
      | "Sales Order" | "Shipment"
      | "Bill" | "Expense" | "Vendor Credit" | "Bill Payment" | "Purchase Order" | "Goods Receipt";
  number: string | null;
  amount: number;
  balance: number;
  currency: string;
  status: string;
  memo: string | null;
  /** Confirmed detail-page link for this row, when one exists. Falls back to
   *  the legacy Invoice/Credit Memo handling below when absent, so existing
   *  customer-feed rows (which never set this) keep working unchanged. */
  viewHref?: string | null;
  /** Supplier Bills only. Other rows leave these empty and show a dash. */
  dueDate?: string | null;
  net?: number | null;
  tax?: number | null;
  approval?: string | null;
  /** All-suppliers list only: who the row is with. */
  payee?: string | null;
  meta?: Record<string, any>;
};

const CUSTOMER_FILTERS: Array<{ id: string; label: string }> = [
  { id: "Invoice", label: "Invoices" },
  { id: "Credit Memo", label: "Credit Memos" },
  { id: "Payment", label: "Payments" },
  { id: "Refund Receipt", label: "Refund Receipts" },
  { id: "Journal Entry", label: "Journal Entries" },
  { id: "Deposit", label: "Deposits" },
  { id: "Cheque Expense", label: "Cheque Expenses" },
  { id: "Estimate", label: "Estimates" },
  { id: "Sales Order", label: "Sales Orders" },
  { id: "Shipment", label: "Shipments" },
];

const SUPPLIER_FILTERS: Array<{ id: string; label: string }> = [
  { id: "Bill", label: "Bills" },
  { id: "Expense", label: "Expenses" },
  { id: "Vendor Credit", label: "Vendor Credits" },
  { id: "Bill Payment", label: "Bill Payments" },
  { id: "Purchase Order", label: "Purchase Orders" },
  { id: "Goods Receipt", label: "Goods Receipts" },
];

function typeFiltersFor(scope: "customer" | "project" | "supplier"): Array<{ id: string; label: string }> {
  const base = scope === "supplier" ? SUPPLIER_FILTERS : CUSTOMER_FILTERS;
  return [{ id: "all", label: "All transactions" }, ...base];
}

const DATE_FILTERS: Array<{ id: string; label: string }> = [
  { id: "all", label: "All time" },
  { id: "this-year", label: "This year" },
  { id: "last-12", label: "Last 12 months" },
  { id: "last-90", label: "Last 90 days" },
  { id: "last-30", label: "Last 30 days" },
];

// ── Columns ─────────────────────────────────────────────────────────────────
// The columns a viewer may show, hide, reorder and sort on (Customize panel).
// Only the first group is on by default, so the table looks exactly as it did
// before anyone customised it. The supplier-only columns hold Bill data; every
// other row shows a dash there.
type ColId = "date" | "type" | "number" | "payee" | "memo" | "dueDate" | "net" | "tax" | "total" | "balance" | "status" | "approval";

const COLUMN_LABEL: Record<ColId, string> = {
  date: "Date", type: "Type", number: "Number", payee: "Payee", memo: "Memo", dueDate: "Due date",
  net: "Total before tax", tax: "Tax", total: "Total", balance: "Balance", status: "Status", approval: "Bill approval",
};
const ON_BY_DEFAULT = new Set<ColId>(["date", "type", "number", "payee", "memo", "total", "balance", "status"]);
const HEAD_CLASS: Record<ColId, string> = {
  date: "text-left w-28", type: "text-left w-40", number: "text-left w-28", payee: "text-left w-48", memo: "text-left",
  dueDate: "text-left w-28", net: "text-right w-32", tax: "text-right w-28", total: "text-right w-28",
  balance: "text-right w-28", status: "text-left w-28", approval: "text-left w-32",
};

function schemaFor(ids: ColId[]): SettingsSchema {
  return {
    columns: ids.map(id => ({ id, label: COLUMN_LABEL[id], defaultOn: ON_BY_DEFAULT.has(id) })),
    sortable: ids,
    defaultSort: [{ by: "date", dir: "desc" }],
  };
}
// Module-level so each schema keeps one identity (the settings hook depends on it).
const BASE_COLUMNS: ColId[] = ["date", "type", "number", "memo", "total", "balance", "status"];
const SUPPLIER_SCHEMA = schemaFor(["date", "type", "number", "memo", "dueDate", "net", "tax", "total", "balance", "status", "approval"]);
const OTHER_SCHEMA = schemaFor(BASE_COLUMNS);
const ALL_SUPPLIERS_SCHEMA = schemaFor(["date", "type", "number", "payee", "memo", "dueDate", "net", "tax", "total", "balance", "status", "approval"]);

function sortValue(r: Txn, by: string): unknown {
  switch (by) {
    case "date": return r.txnDate;
    case "type": return r.type;
    case "number": return r.number;
    case "payee": return r.payee;
    case "memo": return r.memo;
    case "dueDate": return r.dueDate;
    case "net": return r.net;
    case "tax": return r.tax;
    case "total": return r.amount;
    case "balance": return r.balance;
    case "status": return r.status;
    case "approval": return r.approval;
    default: return null;
  }
}

function typeIcon(type: string) {
  switch (type) {
    case "Invoice":         return <Receipt size={13} className="text-stone-400" />;
    case "Credit Memo":     return <FileMinus size={13} className="text-amber-400" />;
    case "Payment":         return <ArrowDownLeft size={13} className="text-emerald-400" />;
    case "Refund Receipt":  return <ArrowUpRight size={13} className="text-rose-400" />;
    case "Journal Entry":   return <BookOpen size={13} className="text-stone-400" />;
    case "Deposit":         return <Landmark size={13} className="text-sky-400" />;
    case "Cheque Expense":  return <WalletCards size={13} className="text-violet-400" />;
    case "Estimate":        return <ClipboardList size={13} className="text-sky-400" />;
    case "Sales Order":     return <ShoppingCart size={13} className="text-sky-400" />;
    case "Shipment":        return <Truck size={13} className="text-violet-400" />;
    case "Bill":            return <Receipt size={13} className="text-stone-400" />;
    case "Expense":         return <WalletCards size={13} className="text-amber-400" />;
    case "Vendor Credit":   return <CreditCard size={13} className="text-emerald-400" />;
    case "Bill Payment":    return <Banknote size={13} className="text-emerald-400" />;
    case "Purchase Order":  return <ShoppingCart size={13} className="text-sky-400" />;
    case "Goods Receipt":   return <PackageCheck size={13} className="text-cyan-400" />;
    default:                return <FileX size={13} className="text-stone-500" />;
  }
}

function statusBadge(status: string) {
  const map: Record<string, { variant: any; label: string }> = {
    "Paid":              { variant: "green",  label: "Paid" },
    "Partially Paid":    { variant: "amber",  label: "Partially Paid" },
    "Unpaid":            { variant: "neutral",label: "Unpaid" },
    "Voided":            { variant: "neutral",label: "Voided" },
    "Closed":            { variant: "green",  label: "Closed" },
    "Applied":           { variant: "green",  label: "Applied" },
    "Partially Applied": { variant: "amber",  label: "Partially Applied" },
    "Posted":            { variant: "neutral",label: "Posted" },
    "Pending":           { variant: "amber",  label: "Pending" },
    "Accepted":          { variant: "green",  label: "Accepted" },
    "Rejected":          { variant: "red",    label: "Rejected" },
  };
  const cfg = map[status] || { variant: "neutral", label: status };
  return <Badge variant={cfg.variant} size="sm">{cfg.label}</Badge>;
}

function withinDateRange(dateStr: string, range: string): boolean {
  if (range === "all") return true;
  const d = new Date(dateStr + "T00:00:00Z").getTime();
  const now = Date.now();
  if (range === "this-year") {
    const y = new Date(now).getUTCFullYear();
    return new Date(dateStr).getUTCFullYear() === y;
  }
  const ms = range === "last-12" ? 365*86400000
           : range === "last-90" ? 90*86400000
           : range === "last-30" ? 30*86400000 : 0;
  return d >= now - ms;
}

/** A column's value as plain text, for the Excel export and the print view. */
function cellText(id: ColId, r: Txn): string {
  switch (id) {
    case "date": return formatDateShort(r.txnDate);
    case "type": return r.type;
    case "number": return r.number ?? "";
    case "payee": return r.payee ?? "";
    case "memo": return r.memo ?? "";
    case "dueDate": return r.dueDate ? formatDateShort(r.dueDate) : "";
    case "net": return r.net == null ? "" : fmt.money(r.net, r.currency);
    case "tax": return r.tax == null ? "" : fmt.money(r.tax, r.currency);
    case "total": return fmt.money(r.amount, r.currency);
    case "balance": return r.balance > 0.005 ? fmt.money(r.balance, r.currency) : "";
    case "status": return r.status;
    case "approval": return r.approval ?? "";
  }
}

const escHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Prints a plain table in a hidden frame, so the app chrome never prints. */
function printTable(title: string, headers: string[], body: string[][]) {
  const head = headers.map((h) => `<th>${escHtml(h)}</th>`).join("");
  const rows = body.map((r) => `<tr>${r.map((c) => `<td>${escHtml(c)}</td>`).join("")}</tr>`).join("");
  const html = `<!doctype html><html><head><title>${escHtml(title)}</title><style>
    body{font-family:Arial,sans-serif;margin:24px;color:#111}
    h1{margin:0 0 12px}
    table{border-collapse:collapse;width:100%}
    th,td{border-bottom:1px solid #ccc;padding:6px 8px;text-align:left}
    th{background:#f3f3f3}
  </style></head><body><h1>${escHtml(title)}</h1><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></body></html>`;
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const doc = frame.contentWindow?.document;
  if (!doc || !frame.contentWindow) { frame.remove(); return; }
  doc.open(); doc.write(html); doc.close();
  frame.contentWindow.focus();
  frame.contentWindow.print();
  setTimeout(() => frame.remove(), 1500);
}

/** One body cell. A column with nothing to say for this row shows a dash. */
function BodyCell({ id, r }: { id: ColId; r: Txn }) {
  const dash = <span className="text-stone-600">—</span>;
  const showBalance = r.balance > 0.005;
  switch (id) {
    case "date":
      return <td className={`${listCell} text-stone-300 tabular-nums text-[12px]`}>{formatDateShort(r.txnDate)}</td>;
    case "type":
      return (
        <td className={listCell}>
          <div className="flex items-center gap-2">
            {typeIcon(r.type)}
            <span className="text-stone-200">{r.type}</span>
          </div>
        </td>
      );
    case "number":
      return <td className={`${listCell} text-stone-400 tabular-nums text-[12px]`}>{r.number || "—"}</td>;
    case "payee":
      return <td className={`${listCell} text-stone-200 truncate max-w-[220px]`} title={r.payee ?? ""}>{r.payee || dash}</td>;
    case "memo":
      return <td className={`${listCell} text-stone-500 text-[12px] truncate max-w-[300px]`}>{r.memo || ""}</td>;
    case "dueDate":
      return <td className={`${listCell} text-stone-300 tabular-nums text-[12px]`}>{r.dueDate ? formatDateShort(r.dueDate) : dash}</td>;
    case "net":
      return <td className={`${listNumCell} text-stone-300`}>{r.net == null ? dash : fmt.money(r.net, r.currency)}</td>;
    case "tax":
      return <td className={`${listNumCell} text-stone-300`}>{r.tax == null ? dash : fmt.money(r.tax, r.currency)}</td>;
    case "total":
      return (
        <td className={`${listNumCell} font-medium ${r.amount < 0 ? "text-amber-400" : "text-stone-100"}`}>
          {fmt.money(r.amount, r.currency)}
        </td>
      );
    case "balance":
      return (
        <td className={`${listNumCell} font-semibold ${
          showBalance ? (r.type === "Invoice" ? "text-rose-400" : "text-amber-400") : "text-stone-600"
        }`}>
          {showBalance ? fmt.money(r.balance, r.currency) : "—"}
        </td>
      );
    case "status":
      return <td className={listCell}>{statusBadge(r.status)}</td>;
    case "approval":
      return <td className={`${listCell} text-stone-300 text-[12px]`}>{r.approval || dash}</td>;
  }
}

export function TransactionsTab({
  fetchUrl,
  scope,
  onSendSelected,
  showPayee = false,
}: {
  fetchUrl: string;
  scope: "customer" | "project" | "supplier";
  onSendSelected?: (refIds: string[]) => void;
  /** The all-suppliers list: adds a Payee column (each row names its supplier). */
  showPayee?: boolean;
}) {
  const [rows, setRows] = useState<Txn[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [typeFilter, setTypeFilter] = useState("all");
  // Supplier pages open on the last 12 months, as QBO's do; the others show everything.
  const [dateFilter, setDateFilter] = useState(scope === "supplier" ? "last-12" : "all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showSettings, setShowSettings] = useState(false);
  const [page, setPage] = useState(1);

  const schema = scope === "supplier" ? (showPayee ? ALL_SUPPLIERS_SCHEMA : SUPPLIER_SCHEMA) : OTHER_SCHEMA;
  const { settings, update, reset } = useTableSettings(`txn-table:${scope}${showPayee ? "-all" : ""}`, schema);
  const shownColumns = useMemo(() => visibleColumns(schema.columns, settings.columns), [schema, settings.columns]);

  useEffect(() => {
    setLoading(true);
    fetch(fetchUrl)
      .then(r => r.ok ? r.json() : { rows: [], counts: {} })
      .then(data => {
        setRows(data.rows || []);
        setCounts(data.counts || {});
      })
      .finally(() => setLoading(false));
  }, [fetchUrl]);

  const filtered = useMemo(() => rows.filter(r => {
    if (typeFilter !== "all" && r.type !== typeFilter) return false;
    if (!withinDateRange(r.txnDate, dateFilter)) return false;
    return true;
  }), [rows, typeFilter, dateFilter]);

  const sorted = useMemo(() => sortRows(filtered, settings.sort, sortValue), [filtered, settings.sort]);

  // Export and print carry every filtered row (not just the page) in the columns shown.
  const exportColumns = shownColumns.map((c) => ({ header: c.label, id: c.id as ColId }));
  function exportExcel() {
    exportRowsToExcel({
      rows: sorted,
      columns: exportColumns.map((c) => ({ header: c.header, value: (r: Txn) => cellText(c.id, r), width: c.id === "memo" ? 40 : 16 })),
      sheet: "Transactions",
      filename: `${scope}-transactions.xlsx`,
    });
  }
  function printList() {
    printTable("Transaction list", exportColumns.map((c) => c.header), sorted.map((r) => exportColumns.map((c) => cellText(c.id, r))));
  }
  const paged = useMemo(() => pageOf(sorted, page, settings.rowsPerPage), [sorted, page, settings.rowsPerPage]);

  // A new filter or page size starts again from page 1.
  useEffect(() => { setPage(1); }, [typeFilter, dateFilter, settings.rowsPerPage, settings.sort]);

  // Running totals for the visible set.
  // Every row's signed amount feeds the running net so JEs and Deposits are
  // included — those types weren't being summed before and made the Net
  // footer disagree with the customer's actual AR position.
  const totals = useMemo(() => {
    let arIncrease = 0, arDecrease = 0, openBalance = 0;
    const openType = scope === "supplier" ? "Bill" : "Invoice";
    for (const r of filtered) {
      const a = r.amount;
      if (a > 0) arIncrease += a;
      else       arDecrease += Math.abs(a);
      if (r.type === openType) openBalance += r.balance;
    }
    return { arIncrease, arDecrease, net: arIncrease - arDecrease, openBalance };
  }, [filtered, scope]);

  // Invoice rows that are selectable (open/unpaid invoices only)
  const selectableRefIds = useMemo(
    () => filtered.filter(r => r.type === "Invoice" && r.balance > 0.005).map(r => r.refId),
    [filtered]
  );
  const allSelected = selectableRefIds.length > 0 && selectableRefIds.every(id => selected.has(id));
  const someSelected = selectableRefIds.some(id => selected.has(id));

  function toggleRow(refId: string) {
    setSelected(prev => {
      const next = new Set(prev);
      next.has(refId) ? next.delete(refId) : next.add(refId);
      return next;
    });
  }

  function toggleAll() {
    if (allSelected) {
      setSelected(prev => { const next = new Set(prev); selectableRefIds.forEach(id => next.delete(id)); return next; });
    } else {
      setSelected(prev => new Set([...prev, ...selectableRefIds]));
    }
  }

  const selectedIds = [...selected].filter(id => selectableRefIds.includes(id));
  const hasSelection = selectedIds.length > 0;
  const columnCount = shownColumns.length + 1 + (onSendSelected ? 1 : 0); // + the View column

  // Row height / shading are literal class strings (Tailwind only sees literals).
  const heightClass = settings.rowHeight === "compact" ? "[&>td]:py-1"
                    : settings.rowHeight === "comfortable" ? "[&>td]:py-3.5" : "";

  return (
    <div className="space-y-3">
      {/* Filter bar */}
      <Card padding="sm">
        <div className="flex items-end gap-3 flex-wrap">
          <div>
            <label className="text-[10px] font-semibold text-stone-500 uppercase tracking-wider block mb-1">Type</label>
            <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}
              className="h-8 px-2 text-[13px] rounded-md border border-stone-700 bg-stone-800/60 text-stone-200 focus:border-primary focus:outline-none">
              {typeFiltersFor(scope).map(f => {
                const n = f.id === "all" ? (counts.total ?? 0) : (counts[f.id] ?? 0);
                if (scope === "project" && f.id === "Refund Receipt") return null;
                return <option key={f.id} value={f.id}>{f.label} {n > 0 ? `(${n})` : ""}</option>;
              })}
            </select>
          </div>
          <div>
            <label className="text-[10px] font-semibold text-stone-500 uppercase tracking-wider block mb-1">Date</label>
            <select value={dateFilter} onChange={(e) => setDateFilter(e.target.value)}
              className="h-8 px-2 text-[13px] rounded-md border border-stone-700 bg-stone-800/60 text-stone-200 focus:border-primary focus:outline-none">
              {DATE_FILTERS.map(f => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </div>

          {/* Send selected action */}
          {hasSelection && onSendSelected && (
            <button
              onClick={() => onSendSelected(selectedIds)}
              className="flex items-center gap-2 h-8 px-3 text-[13px] font-medium rounded-md bg-primary hover:bg-primary-hover text-white transition-colors"
            >
              <Send size={13} />
              Send {selectedIds.length} invoice{selectedIds.length !== 1 ? "s" : ""}
            </button>
          )}

          <CustomizeButton onClick={() => setShowSettings(true)} changed={!isDefaultSettings(schema, settings)} />
          <button onClick={printList} disabled={filtered.length === 0} aria-label="Print list" title="Print"
            className="flex items-center justify-center h-8 w-8 rounded-md ring-1 ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200 disabled:opacity-50">
            <Printer size={14} />
          </button>
          <button onClick={exportExcel} disabled={filtered.length === 0} aria-label="Export to Excel" title="Export to Excel"
            className="flex items-center justify-center h-8 w-8 rounded-md ring-1 ring-stone-700 bg-stone-800 text-stone-400 hover:text-stone-200 disabled:opacity-50">
            <Download size={14} />
          </button>

          {/* Net change in visible set */}
          {filtered.length > 0 && (
            <div className="ml-auto flex items-center gap-4 text-[11px]">
              <div>
                <div className="text-stone-500 uppercase tracking-wider mb-0.5">{scope === "supplier" ? "Billed" : "Billed"}</div>
                <div className="text-stone-300 tabular-nums">{fmt.money(totals.arIncrease, filtered[0]?.currency || "EUR")}</div>
              </div>
              <div>
                <div className="text-stone-500 uppercase tracking-wider mb-0.5">{scope === "supplier" ? "Paid" : "Received"}</div>
                <div className="text-stone-300 tabular-nums">{fmt.money(totals.arDecrease, filtered[0]?.currency || "EUR")}</div>
              </div>
              <div>
                <div className="text-stone-500 uppercase tracking-wider mb-0.5">{scope === "supplier" ? "Open AP" : "Open AR"}</div>
                <div className="font-semibold tabular-nums text-rose-400">{fmt.money(totals.openBalance, filtered[0]?.currency || "EUR")}</div>
              </div>
              <div>
                <div className="text-stone-500 uppercase tracking-wider mb-0.5">Net</div>
                <div className="font-semibold tabular-nums text-stone-100">{fmt.money(totals.net, filtered[0]?.currency || "EUR")}</div>
              </div>
            </div>
          )}
        </div>
      </Card>

      {/* Table */}
      <Card padding="none">
        <table className={listTable}>
          <thead>
            <tr className={tableHead}>
              {onSendSelected && (
                <th className="px-3 py-3 w-8">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    ref={el => { if (el) el.indeterminate = someSelected && !allSelected; }}
                    onChange={toggleAll}
                    className={listCheckbox}
                    title="Select all open invoices"
                  />
                </th>
              )}
              {shownColumns.map(c => (
                <th key={c.id} className={`${HEAD_CLASS[c.id as ColId]} font-semibold px-4 py-3`}>{c.label}</th>
              ))}
              <th className="text-right font-semibold px-4 py-3 w-16"></th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr><td colSpan={columnCount} className="px-4 py-8 text-center text-stone-500 text-[13px]">Loading…</td></tr>
            )}
            {!loading && filtered.length === 0 && (
              <tr><td colSpan={columnCount} className="px-4 py-8 text-center text-stone-500 text-[13px]">No transactions found for this filter.</td></tr>
            )}
            {paged.rows.map(r => {
              const showBalance = r.balance > 0.005;
              const isSelectable = onSendSelected && r.type === "Invoice" && showBalance;
              const isSelected = selected.has(r.refId);
              return (
                <tr
                  key={r.id}
                  onClick={isSelectable ? () => toggleRow(r.refId) : undefined}
                  className={`${listRow(isSelected)} ${heightClass} ${settings.altRows && !isSelected ? "even:bg-stone-800/30" : ""} ${isSelectable ? "cursor-pointer" : ""}`}
                >
                  {onSendSelected && (
                    <td className={listCheckCell} onClick={e => e.stopPropagation()}>
                      {isSelectable && (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleRow(r.refId)}
                          className={listCheckbox}
                        />
                      )}
                    </td>
                  )}
                  {shownColumns.map(c => <BodyCell key={c.id} id={c.id as ColId} r={r} />)}
                  <td className={`${listCell} text-right`} onClick={e => e.stopPropagation()}>
                    {(() => {
                      const href = r.viewHref !== undefined
                        ? r.viewHref
                        : ((r.type === "Invoice" || r.type === "Credit Memo") ? `/invoices/${r.refId}` : null);
                      return href ? (
                        <Link href={href} className="text-[12px] text-emerald-400 hover:text-emerald-300 font-medium">
                          View
                        </Link>
                      ) : null;
                    })()}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!loading && filtered.length > 0 && (
          <div className="px-4 py-2 border-t border-stone-800 text-[11px] text-stone-500 flex items-center justify-between gap-3">
            <span>
              {hasSelection ? `${selectedIds.length} invoice${selectedIds.length !== 1 ? "s" : ""} selected · ` : ""}
              Showing {(paged.page - 1) * settings.rowsPerPage + 1}–{(paged.page - 1) * settings.rowsPerPage + paged.rows.length} of {filtered.length}
              {filtered.length !== rows.length ? ` (${rows.length} in all)` : ""} transactions
            </span>
            {paged.pages > 1 ? (
              <span className="flex items-center gap-2">
                <button
                  onClick={() => setPage(paged.page - 1)}
                  disabled={paged.page <= 1}
                  className="px-2 py-1 rounded-md ring-1 ring-stone-700 text-stone-300 hover:text-white disabled:opacity-40 disabled:hover:text-stone-300"
                >
                  Previous
                </button>
                <span className="tabular-nums">Page {paged.page} of {paged.pages}</span>
                <button
                  onClick={() => setPage(paged.page + 1)}
                  disabled={paged.page >= paged.pages}
                  className="px-2 py-1 rounded-md ring-1 ring-stone-700 text-stone-300 hover:text-white disabled:opacity-40 disabled:hover:text-stone-300"
                >
                  Next
                </button>
              </span>
            ) : (
              <span className="text-stone-600">Balance shown for unpaid invoices and partially-applied credits/payments only</span>
            )}
          </div>
        )}
      </Card>

      {showSettings && (
        <TableSettingsDrawer
          schema={schema}
          settings={settings}
          onChange={update}
          onReset={reset}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  );
}
