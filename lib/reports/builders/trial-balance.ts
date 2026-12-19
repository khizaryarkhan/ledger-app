/**
 * Trial Balance → export model. The chosen columns in the chosen order; each account type is a heading row with its
 * accounts and a "Total for …" row, then a grand Total — the rows the screen draws. PURE.
 */
import { groupTb, sanitizeTbColumns, tbCell, tbColumn, type TbData } from "@/lib/accounting/tb-report";
import { labelColumnIndex } from "@/lib/reports/columns";
import { fmt } from "@/lib/format";
import { num, type Cell, type ColumnKind, type ExportColumn, type ExportRow, type ReportExportModel } from "../export-model";

export interface TrialBalanceInfo {
  entity: string;
  currency: string | null;
  periodLine: string;
  params: { label: string; value: string }[];
  /** Column keys in display order; unknown keys are dropped, none left means the default set. */
  columns: readonly string[];
}

const KIND: Record<string, ColumnKind> = { text: "text", date: "date", money: "money", qty: "qty" };

export function buildTrialBalanceModel(d: TbData, info: TrialBalanceInfo): ReportExportModel {
  const keys = sanitizeTbColumns(info.columns);
  const columns: ExportColumn[] = keys.map((k) => {
    const def = tbColumn(k)!;
    return { key: k, label: def.label, kind: KIND[def.kind] ?? "text" };
  });
  const width = columns.length;
  const at = (k: string) => keys.indexOf(k);
  const labelAt = labelColumnIndex(columns);
  const blank = (): Cell[] => new Array<Cell>(width).fill(null);
  const summary = (label: string, debit: number, credit: number): Cell[] => {
    const cells = blank();
    cells[labelAt] = label;
    if (at("debit") >= 0) cells[at("debit")] = num(debit);
    if (at("credit") >= 0) cells[at("credit")] = num(credit);
    if (at("balance") >= 0) cells[at("balance")] = num(debit - credit);
    return cells;
  };

  const rows: ExportRow[] = [];
  for (const g of groupTb(d.rows)) {
    const head = blank();
    head[labelAt] = `${g.heading} (${g.rows.length})`;
    rows.push({ kind: "heading", cells: head });
    for (const r of g.rows) {
      rows.push({ kind: "line", indent: 1, cells: keys.map((k) => { const v = tbCell(r, k); return typeof v === "number" ? num(v) : v; }) });
    }
    rows.push({ kind: "subtotal", cells: summary(`Total for ${g.heading}`, g.debit, g.credit) });
  }
  if (d.rows.length) rows.push({ kind: "total", cells: summary("Total", d.totalDebit, d.totalCredit) });

  const gap = d.totalDebit - d.totalCredit;
  const notes: string[] = [];
  if (!d.rows.length) notes.push("No posted ledger entries as at this date.");
  if (!d.balanced) notes.push(`Out of balance by ${gap < 0 ? `(${fmt.num2(Math.abs(gap))})` : fmt.num2(gap)} — a ledger integrity issue.`);

  return {
    title: "Trial Balance",
    formalTitle: "Trial Balance",
    entity: info.entity,
    currency: info.currency,
    periodLine: info.periodLine,
    params: info.params,
    sections: [{ columns, rows }],
    notes,
    fileBase: "Trial-Balance",
  };
}
