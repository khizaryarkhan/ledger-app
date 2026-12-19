/**
 * General Ledger → export model. One section per account: its opening balance, every posting in the columns the
 * person chose (in their order), and a "Total for …" row carrying the account's debit and credit totals and its
 * closing balance — exactly the rows the screen draws. PURE.
 */
import { accountHeading, accountTotals, glCell, glColumn, glGrandTotals, sanitizeGlColumns, type GlAccount } from "@/lib/accounting/gl-report";
import { labelColumnIndex } from "@/lib/reports/columns";
import { num, type Cell, type ColumnKind, type ExportColumn, type ExportRow, type ExportSection, type ReportExportModel } from "../export-model";

export interface GeneralLedgerInfo {
  title: string;
  periodLine: string;
  params: { label: string; value: string }[];
  /** Column keys in display order; unknown keys are dropped, none left means the default set. */
  columns: readonly string[];
  entity: string;
  currency: string | null;
}

const KIND: Record<string, ColumnKind> = { text: "text", date: "date", money: "money", qty: "qty" };

export function buildGeneralLedgerModel(accounts: readonly GlAccount[], info: GeneralLedgerInfo): ReportExportModel {
  const keys = sanitizeGlColumns(info.columns);
  const columns: ExportColumn[] = keys.map((k) => {
    const d = glColumn(k)!;
    return { key: k, label: d.label, kind: KIND[d.kind] ?? "text" };
  });
  const width = columns.length;
  const at = (k: string) => keys.indexOf(k);
  const labelAt = labelColumnIndex(columns);

  const blank = (): Cell[] => new Array<Cell>(width).fill(null);
  const summary = (label: string, vals: { debit?: number; credit?: number; balance?: number }): Cell[] => {
    const cells = blank();
    cells[labelAt] = label;
    if (vals.debit != null && at("debit") >= 0) cells[at("debit")] = num(vals.debit);
    if (vals.credit != null && at("credit") >= 0) cells[at("credit")] = num(vals.credit);
    if (vals.balance != null && at("balance") >= 0) cells[at("balance")] = num(vals.balance);
    return cells;
  };

  const sections: ExportSection[] = accounts.map((a) => {
    const t = accountTotals(a);
    const heading = accountHeading(a);
    const rows: ExportRow[] = [
      { kind: "line", cells: summary("Opening balance", { balance: a.opening }) },
      ...a.rows.map((r): ExportRow => ({
        kind: "line",
        cells: keys.map((k) => { const v = glCell(r, k); return typeof v === "number" ? num(v) : v; }),
      })),
      { kind: "subtotal", cells: summary(`Total for ${heading}`, { debit: t.debit, credit: t.credit, balance: a.closing }) },
    ];
    return { heading, columns, rows };
  });

  if (sections.length) {
    const g = glGrandTotals(accounts);
    sections[sections.length - 1].rows.push({ kind: "total", cells: summary("TOTAL", { debit: g.debit, credit: g.credit }) });
  }

  return {
    title: info.title,
    formalTitle: "General Ledger",
    entity: info.entity,
    currency: info.currency,
    periodLine: info.periodLine,
    params: info.params,
    // A report with no postings still exports a (header-only) section, never an empty workbook.
    sections: sections.length ? sections : [{ columns, rows: [] }],
    notes: sections.length ? [] : ["No postings in this period."],
    fileBase: "General-Ledger",
  };
}
