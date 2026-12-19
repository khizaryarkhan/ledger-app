/**
 * General Ledger report rules: what each column means, how a posting's cell is read, and how one account's postings
 * are totalled and sorted. PURE and client-safe (no db, no React, no Date), shared by the screen and the export so
 * a column added on screen is the column in the file. Built to behave like the Journal report: grouped, collapsible,
 * sortable, with the Customise columns panel.
 */
import { txnTypeLabel } from "@/lib/accounting/doc-format";
import { fmtTxnId } from "@/lib/accounting/journal-report";
import { addColumnKey, moveColumnKey, removeColumnKey, sanitizeColumnKeys, type ColumnDef } from "@/lib/reports/columns";

/** One posting on an account, as the financials API returns it. */
export interface GlRow {
  entryId: string;
  date: string;                       // YYYY-MM-DD, never parsed into a Date
  sourceType: string;
  docNumber: string | null;
  txnNo: number | null;
  name: string | null;
  nameType: string | null;
  description: string | null;
  entryMemo: string | null;
  reference: string | null;
  status: string;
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
  balance: number;
}

export interface GlAccount {
  account: { id: string; name: string; code: string | null; type: string | null };
  opening: number;
  rows: GlRow[];
  closing: number;
}

export const GL_COLUMN_GROUPS = ["Transaction", "Line", "Name & dimensions", "Foreign currency"] as const;

export const GL_COLUMNS: readonly ColumnDef[] = [
  { key: "date",         label: "Transaction date", group: "Transaction", kind: "date" },
  { key: "type",         label: "Transaction type", group: "Transaction", kind: "text" },
  { key: "no",           label: "No.",              group: "Transaction", kind: "text" },
  { key: "txnId",        label: "Transaction ID",   group: "Transaction", kind: "text" },
  { key: "reference",    label: "Reference no.",    group: "Transaction", kind: "text" },
  { key: "status",       label: "Entry status",     group: "Transaction", kind: "text" },
  { key: "description",  label: "Description",      group: "Line",        kind: "text" },
  { key: "memo",         label: "Memo",             group: "Line",        kind: "text" },
  { key: "debit",        label: "Debit",            group: "Line",        kind: "money" },
  { key: "credit",       label: "Credit",           group: "Line",        kind: "money" },
  { key: "balance",      label: "Balance",          group: "Line",        kind: "money" },
  { key: "name",         label: "Name",             group: "Name & dimensions", kind: "text" },
  { key: "nameType",     label: "Name type",        group: "Name & dimensions", kind: "text" },
  { key: "customer",     label: "Customer",         group: "Name & dimensions", kind: "text" },
  { key: "project",      label: "Project",          group: "Name & dimensions", kind: "text" },
  { key: "class",        label: "Class",            group: "Name & dimensions", kind: "text" },
  { key: "location",     label: "Location",         group: "Name & dimensions", kind: "text" },
  { key: "costCentre",   label: "Cost centre",      group: "Name & dimensions", kind: "text" },
  { key: "currency",     label: "Currency",         group: "Foreign currency", kind: "text" },
  { key: "exchangeRate", label: "Exchange rate",    group: "Foreign currency", kind: "qty" },
  { key: "fxDebit",      label: "Foreign debit",    group: "Foreign currency", kind: "money" },
  { key: "fxCredit",     label: "Foreign credit",   group: "Foreign currency", kind: "money" },
];

export const DEFAULT_GL_COLUMNS: readonly string[] = ["date", "type", "no", "name", "description", "debit", "credit", "balance"];

const VALID = new Set(GL_COLUMNS.map((c) => c.key));
const BY_KEY = new Map(GL_COLUMNS.map((c) => [c.key, c]));
export const glColumn = (key: string): ColumnDef | undefined => BY_KEY.get(key);
export const sanitizeGlColumns = (stored: unknown): string[] => sanitizeColumnKeys(stored, VALID, DEFAULT_GL_COLUMNS);
export const addGlColumn = (cols: readonly string[], key: string): string[] => addColumnKey(cols, key, VALID);
export { removeColumnKey as removeGlColumn, moveColumnKey as moveGlColumn };

/** What one cell shows. A debit or credit that is zero is blank; a balance is always a figure, even 0.00. */
export function glCell(r: GlRow, key: string): string | number | null {
  switch (key) {
    case "date": return r.date || null;
    case "type": return txnTypeLabel(r.sourceType);
    case "no": return r.docNumber || null;
    case "txnId": return fmtTxnId(r.txnNo) || null;
    case "reference": return r.reference || null;
    case "status": return r.status || null;
    case "description": return r.description || null;
    case "memo": return r.entryMemo || null;
    case "debit": return r.debit ? r.debit : null;
    case "credit": return r.credit ? r.credit : null;
    case "balance": return r.balance;
    case "name": return r.name || null;
    case "nameType": return r.nameType || null;
    case "customer": return r.customerName || null;
    case "project": return r.projectName || null;
    case "class": return r.className || null;
    case "location": return r.locationName || null;
    case "costCentre": return r.costCentreName || null;
    case "currency": return r.currency || null;
    case "exchangeRate": return r.currency && r.exchangeRate != null ? r.exchangeRate : null;
    case "fxDebit": return r.currency && r.fxDebit ? r.fxDebit : null;
    case "fxCredit": return r.currency && r.fxCredit ? r.fxCredit : null;
    default: return null;
  }
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export const accountHeading = (a: GlAccount): string => `${a.account.code ? `${a.account.code} · ` : ""}${a.account.name}`;

export function accountTotals(a: GlAccount): { debit: number; credit: number } {
  let debit = 0, credit = 0;
  for (const r of a.rows) { debit += r.debit; credit += r.credit; }
  return { debit: round2(debit), credit: round2(credit) };
}

export function glGrandTotals(accounts: readonly GlAccount[]): { debit: number; credit: number } {
  let debit = 0, credit = 0;
  for (const a of accounts) { const t = accountTotals(a); debit += t.debit; credit += t.credit; }
  return { debit: round2(debit), credit: round2(credit) };
}

export type SortDir = "asc" | "desc";

/** One account's postings ordered by a column. Blanks last either way; ties keep the ledger order. */
export function sortGlRows(rows: readonly GlRow[], key: string, dir: SortDir): GlRow[] {
  const sign = dir === "asc" ? 1 : -1;
  return rows
    .map((r, i) => ({ r, i, v: glCell(r, key) }))
    .sort((a, b) => {
      if (a.v == null && b.v == null) return a.i - b.i;
      if (a.v == null) return 1;
      if (b.v == null) return -1;
      const c = typeof a.v === "number" && typeof b.v === "number" ? a.v - b.v : String(a.v).localeCompare(String(b.v), undefined, { numeric: true });
      return c !== 0 ? sign * c : a.i - b.i;
    })
    .map((x) => x.r);
}
