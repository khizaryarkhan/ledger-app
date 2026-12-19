/**
 * Trial Balance report rules: the columns a person can choose, how a row's cell is read, and how accounts are grouped
 * by type with a total per group. PURE and client-safe, shared by the screen and the export. Built to behave like the
 * Journal report: grouped, collapsible, sortable, with the Customise columns panel.
 */
import { addColumnKey, moveColumnKey, removeColumnKey, sanitizeColumnKeys, type ColumnDef } from "@/lib/reports/columns";

export interface TbRow {
  accountId: string;
  name: string;
  code: string | null;
  type: string | null;
  classification: string | null;
  debit: number;
  credit: number;
}

export interface TbData {
  rows: TbRow[];
  totalDebit: number;
  totalCredit: number;
  balanced: boolean;
}

export const TB_COLUMN_GROUPS = ["Account", "Amounts"] as const;

export const TB_COLUMNS: readonly ColumnDef[] = [
  { key: "code",           label: "Account code",   group: "Account", kind: "text" },
  { key: "account",        label: "Account name",   group: "Account", kind: "text" },
  { key: "type",           label: "Account type",   group: "Account", kind: "text" },
  { key: "classification", label: "Classification", group: "Account", kind: "text" },
  { key: "debit",          label: "Debit",          group: "Amounts", kind: "money" },
  { key: "credit",         label: "Credit",         group: "Amounts", kind: "money" },
  { key: "balance",        label: "Net balance",    group: "Amounts", kind: "money" },
];

export const DEFAULT_TB_COLUMNS: readonly string[] = ["code", "account", "debit", "credit"];

const VALID = new Set(TB_COLUMNS.map((c) => c.key));
const BY_KEY = new Map(TB_COLUMNS.map((c) => [c.key, c]));
export const tbColumn = (key: string): ColumnDef | undefined => BY_KEY.get(key);
export const sanitizeTbColumns = (stored: unknown): string[] => sanitizeColumnKeys(stored, VALID, DEFAULT_TB_COLUMNS);
export const addTbColumn = (cols: readonly string[], key: string): string[] => addColumnKey(cols, key, VALID);
export { removeColumnKey as removeTbColumn, moveColumnKey as moveTbColumn };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** What one cell shows. A debit or credit that is zero is blank. Net balance is debit minus credit. */
export function tbCell(r: TbRow, key: string): string | number | null {
  switch (key) {
    case "code": return r.code || null;
    case "account": return r.name || null;
    case "type": return r.type || null;
    case "classification": return r.classification || null;
    case "debit": return r.debit ? r.debit : null;
    case "credit": return r.credit ? r.credit : null;
    case "balance": return round2(r.debit - r.credit);
    default: return null;
  }
}

export interface TbGroup {
  key: string;
  heading: string;
  rows: TbRow[];
  debit: number;
  credit: number;
}

/**
 * Accounts grouped by account type, in the order the API already gives them (assets, liabilities, equity, income,
 * expenses), so a group appears where its first account does. An account with no type sits under "Other".
 */
export function groupTb(rows: readonly TbRow[]): TbGroup[] {
  const groups: TbGroup[] = [];
  const index = new Map<string, TbGroup>();
  for (const r of rows) {
    const heading = r.type || "Other";
    let g = index.get(heading);
    if (!g) { g = { key: heading, heading, rows: [], debit: 0, credit: 0 }; index.set(heading, g); groups.push(g); }
    g.rows.push(r);
    g.debit = round2(g.debit + r.debit);
    g.credit = round2(g.credit + r.credit);
  }
  return groups;
}

export type SortDir = "asc" | "desc";

/** Accounts inside each group ordered by a column. Blanks last either way; ties keep the incoming order. */
export function sortTbRows(rows: readonly TbRow[], key: string, dir: SortDir): TbRow[] {
  const sign = dir === "asc" ? 1 : -1;
  return rows
    .map((r, i) => ({ r, i, v: tbCell(r, key) }))
    .sort((a, b) => {
      if (a.v == null && b.v == null) return a.i - b.i;
      if (a.v == null) return 1;
      if (b.v == null) return -1;
      const c = typeof a.v === "number" && typeof b.v === "number" ? a.v - b.v : String(a.v).localeCompare(String(b.v), undefined, { numeric: true });
      return c !== 0 ? sign * c : a.i - b.i;
    })
    .map((x) => x.r);
}
