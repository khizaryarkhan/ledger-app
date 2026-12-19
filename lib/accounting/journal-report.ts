/**
 * Journal report (the QuickBooks "Journal" report): every line of every posted entry in a period, grouped by
 * transaction, with a total per transaction and a grand total. PURE and client-safe: no db, no React, no Date.
 *
 * The screen, the Excel/PDF/Print export and the Customise panel all read the same column registry below, so a
 * column a person adds on screen is the column they get in the file.
 */
import { txnTypeLabel } from "@/lib/accounting/doc-format";

export type JournalColumnKind = "text" | "date" | "money" | "qty";

export type JournalColumnGroup = "Transaction" | "Line" | "Account" | "Name & dimensions" | "Foreign currency";

export interface JournalColumnDef {
  key: string;
  label: string;
  group: JournalColumnGroup;
  kind: JournalColumnKind;
}

/** One posted line, as the API returns it: everything a column could show, already resolved to names. */
export interface JournalLine {
  entryId: string;
  date: string;                 // YYYY-MM-DD, never parsed into a Date
  sourceType: string;
  docNumber: string | null;
  txnNo: number | null;
  reference: string | null;
  entryMemo: string | null;
  status: string;               // Posted | Reversed
  lineNo: number;
  description: string | null;   // the line's own description, else the entry memo
  name: string | null;
  nameType: string | null;
  accountCode: string | null;
  accountName: string;
  accountType: string | null;
  className: string | null;
  locationName: string | null;
  costCentreName: string | null;
  customerName: string | null;
  projectName: string | null;
  currency: string | null;
  exchangeRate: number | null;
  fxDebit: number | null;
  fxCredit: number | null;
  debit: number;
  credit: number;
}

export const fmtTxnId = (n: number | null | undefined): string => (n == null ? "" : `TXN-${String(n).padStart(6, "0")}`);

/** The registry. Order here is the order the "More columns" list shows within each group. */
export const JOURNAL_COLUMNS: readonly JournalColumnDef[] = [
  { key: "date",         label: "Transaction date",   group: "Transaction", kind: "date" },
  { key: "type",         label: "Transaction type",   group: "Transaction", kind: "text" },
  { key: "no",           label: "No.",                group: "Transaction", kind: "text" },
  { key: "txnId",        label: "Transaction ID",     group: "Transaction", kind: "text" },
  { key: "reference",    label: "Reference no.",      group: "Transaction", kind: "text" },
  { key: "memo",         label: "Memo",               group: "Transaction", kind: "text" },
  { key: "status",       label: "Entry status",       group: "Transaction", kind: "text" },
  { key: "lineNo",       label: "Line no.",           group: "Line",        kind: "qty" },
  { key: "description",  label: "Description",        group: "Line",        kind: "text" },
  { key: "debit",        label: "Debit",              group: "Line",        kind: "money" },
  { key: "credit",       label: "Credit",             group: "Line",        kind: "money" },
  { key: "account",      label: "Account name",       group: "Account",     kind: "text" },
  { key: "accountCode",  label: "Account code",       group: "Account",     kind: "text" },
  { key: "accountType",  label: "Account type",       group: "Account",     kind: "text" },
  { key: "name",         label: "Name",               group: "Name & dimensions", kind: "text" },
  { key: "nameType",     label: "Name type",          group: "Name & dimensions", kind: "text" },
  { key: "customer",     label: "Customer",           group: "Name & dimensions", kind: "text" },
  { key: "project",      label: "Project",            group: "Name & dimensions", kind: "text" },
  { key: "class",        label: "Class",              group: "Name & dimensions", kind: "text" },
  { key: "location",     label: "Location",           group: "Name & dimensions", kind: "text" },
  { key: "costCentre",   label: "Cost centre",        group: "Name & dimensions", kind: "text" },
  { key: "currency",     label: "Currency",           group: "Foreign currency", kind: "text" },
  { key: "exchangeRate", label: "Exchange rate",      group: "Foreign currency", kind: "qty" },
  { key: "fxDebit",      label: "Foreign debit",      group: "Foreign currency", kind: "money" },
  { key: "fxCredit",     label: "Foreign credit",     group: "Foreign currency", kind: "money" },
];

export const JOURNAL_COLUMN_GROUPS: readonly JournalColumnGroup[] = ["Transaction", "Line", "Account", "Name & dimensions", "Foreign currency"];

/** QuickBooks' own Journal report columns, in its order. */
export const DEFAULT_JOURNAL_COLUMNS: readonly string[] = ["date", "type", "no", "name", "description", "account", "debit", "credit"];

const BY_KEY = new Map(JOURNAL_COLUMNS.map((c) => [c.key, c]));
export const columnDef = (key: string): JournalColumnDef | undefined => BY_KEY.get(key);

/**
 * A stored or typed column list is untrusted: keep only known keys, once each, in the order given. An empty or
 * unreadable list falls back to the default rather than showing a report with no columns.
 */
export function sanitizeColumns(stored: unknown): string[] {
  if (!Array.isArray(stored)) return [...DEFAULT_JOURNAL_COLUMNS];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const k of stored) {
    if (typeof k !== "string" || !BY_KEY.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out.length ? out : [...DEFAULT_JOURNAL_COLUMNS];
}

export function addColumn(cols: readonly string[], key: string): string[] {
  return BY_KEY.has(key) && !cols.includes(key) ? [...cols, key] : [...cols];
}

/** The last column cannot be removed: a report with no columns says nothing. */
export function removeColumn(cols: readonly string[], key: string): string[] {
  return cols.length <= 1 ? [...cols] : cols.filter((k) => k !== key);
}

export function moveColumn(cols: readonly string[], key: string, by: -1 | 1): string[] {
  const i = cols.indexOf(key);
  const j = i + by;
  if (i < 0 || j < 0 || j >= cols.length) return [...cols];
  const next = [...cols];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** What one cell shows. Money is null when zero (the screen leaves it blank), never a formatted string. */
export function cellValue(l: JournalLine, key: string): string | number | null {
  switch (key) {
    case "date": return l.date || null;
    case "type": return txnTypeLabel(l.sourceType);
    case "no": return l.docNumber || null;
    case "txnId": return fmtTxnId(l.txnNo) || null;
    case "reference": return l.reference || null;
    case "memo": return l.entryMemo || null;
    case "status": return l.status || null;
    case "lineNo": return l.lineNo;
    case "description": return l.description || null;
    case "debit": return l.debit ? l.debit : null;
    case "credit": return l.credit ? l.credit : null;
    case "account": return l.accountName || null;
    case "accountCode": return l.accountCode || null;
    case "accountType": return l.accountType || null;
    case "name": return l.name || null;
    case "nameType": return l.nameType || null;
    case "customer": return l.customerName || null;
    case "project": return l.projectName || null;
    case "class": return l.className || null;
    case "location": return l.locationName || null;
    case "costCentre": return l.costCentreName || null;
    case "currency": return l.currency || null;
    case "exchangeRate": return l.currency && l.exchangeRate != null ? l.exchangeRate : null;
    case "fxDebit": return l.currency && l.fxDebit ? l.fxDebit : null;
    case "fxCredit": return l.currency && l.fxCredit ? l.fxCredit : null;
    default: return null;
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface JournalGroup {
  entryId: string;
  /** The heading QuickBooks shows: the transaction id. Falls back to the document number. */
  heading: string;
  lines: JournalLine[];
  debit: number;
  credit: number;
}

/** Lines of one entry become one group. Input order is kept, so the server's date/number order survives. */
export function groupByEntry(lines: readonly JournalLine[]): JournalGroup[] {
  const groups: JournalGroup[] = [];
  const index = new Map<string, JournalGroup>();
  for (const l of lines) {
    let g = index.get(l.entryId);
    if (!g) {
      g = { entryId: l.entryId, heading: fmtTxnId(l.txnNo) || l.docNumber || "Entry", lines: [], debit: 0, credit: 0 };
      index.set(l.entryId, g);
      groups.push(g);
    }
    g.lines.push(l);
    g.debit = round2(g.debit + l.debit);
    g.credit = round2(g.credit + l.credit);
  }
  return groups;
}

export function grandTotals(groups: readonly JournalGroup[]): { debit: number; credit: number } {
  let debit = 0, credit = 0;
  for (const g of groups) { debit += g.debit; credit += g.credit; }
  return { debit: round2(debit), credit: round2(credit) };
}

/** The transaction types present in the data, as labels, sorted — the filter lists only what can match. */
export function typesPresent(lines: readonly JournalLine[]): { value: string; label: string }[] {
  const m = new Map<string, string>();
  for (const l of lines) m.set(l.sourceType, txnTypeLabel(l.sourceType));
  return [...m.entries()].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));
}

export type SortDir = "asc" | "desc";

/** Sorts whole transactions by the first line's value in a column; ties keep the incoming order. */
export function sortGroups(groups: readonly JournalGroup[], key: string, dir: SortDir): JournalGroup[] {
  const sign = dir === "asc" ? 1 : -1;
  return groups
    .map((g, i) => ({ g, i, v: cellValue(g.lines[0], key) }))
    .sort((a, b) => {
      const av = a.v, bv = b.v;
      if (av == null && bv == null) return a.i - b.i;
      if (av == null) return 1;           // blanks last, whichever way it is sorted
      if (bv == null) return -1;
      const c = typeof av === "number" && typeof bv === "number" ? av - bv : String(av).localeCompare(String(bv), undefined, { numeric: true });
      return c !== 0 ? sign * c : a.i - b.i;
    })
    .map((x) => x.g);
}
