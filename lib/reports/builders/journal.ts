/**
 * Journal report → export model. One section, the columns the person chose (in their order), every transaction as a
 * heading row, its lines, and a "Total for …" row; then a grand TOTAL — the rows the screen draws. PURE.
 */
import {
  cellValue, columnDef, grandTotals, groupByEntry, sanitizeColumns, type JournalLine,
} from "@/lib/accounting/journal-report";
import { num, type Cell, type ColumnKind, type ExportColumn, type ExportRow, type ReportExportModel } from "../export-model";

export interface JournalExportInfo {
  periodLine: string;
  params: { label: string; value: string }[];
  /** Column keys in display order; unknown keys are dropped, none left means the default set. */
  columns: readonly string[];
  entity: string;
  currency: string | null;
  truncated: boolean;
  limit: number;
}

const KIND: Record<string, ColumnKind> = { text: "text", date: "date", money: "money", qty: "qty" };

export function buildJournalModel(lines: readonly JournalLine[], info: JournalExportInfo): ReportExportModel {
  const keys = sanitizeColumns(info.columns);
  const columns: ExportColumn[] = keys.map((k) => {
    const d = columnDef(k)!;
    return { key: k, label: d.label, kind: KIND[d.kind] ?? "text" };
  });
  const width = columns.length;
  const debitAt = keys.indexOf("debit");
  const creditAt = keys.indexOf("credit");
  // Labels sit in the first column that is not a money column, so a total never overwrites a figure.
  const labelAt = Math.max(0, columns.findIndex((c) => c.kind !== "money"));

  const blank = (): Cell[] => new Array<Cell>(width).fill(null);
  const labelled = (label: string, debit: number, credit: number): Cell[] => {
    const cells = blank();
    cells[labelAt] = label;
    if (debitAt >= 0) cells[debitAt] = num(debit);
    if (creditAt >= 0) cells[creditAt] = num(credit);
    return cells;
  };

  const groups = groupByEntry(lines);
  const rows: ExportRow[] = [];
  for (const g of groups) {
    const head = blank();
    head[labelAt] = `${g.heading} (${g.lines.length})`;
    rows.push({ kind: "heading", cells: head });
    for (const l of g.lines) {
      rows.push({ kind: "line", indent: 1, cells: keys.map((k) => {
        const v = cellValue(l, k);
        return typeof v === "number" ? num(v) : v;
      }) });
    }
    rows.push({ kind: "subtotal", cells: labelled(`Total for ${g.heading}`, g.debit, g.credit) });
  }
  if (groups.length) {
    const t = grandTotals(groups);
    rows.push({ kind: "total", cells: labelled("TOTAL", t.debit, t.credit) });
  }

  const notes: string[] = [];
  if (info.truncated) notes.push(`Only the first ${info.limit.toLocaleString("en")} lines are included: narrow the period to see the rest.`);
  if (!groups.length) notes.push("No postings in this period.");

  return {
    title: "Journal",
    formalTitle: "Journal",
    entity: info.entity,
    currency: info.currency,
    periodLine: info.periodLine,
    params: info.params,
    sections: [{ columns, rows }],
    notes,
    fileBase: "Journal",
  };
}
