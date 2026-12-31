import type { ColumnKind, ReportExportModel } from "@/lib/reports/export-model";
import type { Report } from "@/lib/pax/dyeing/engine";

const KIND: Record<string, ColumnKind> = { int: "int", qty: "qty", hours: "qty", rate: "qty", percent: "percent", money: "money", text: "text", date: "date" };

/** The report as shown, for Excel, PDF and print: its filters, dates, refresh time and notes go with it. */
export function exportOf(r: Report, title: string, entity: string, at: string): ReportExportModel {
  return {
    title, entity, currency: r.currency, periodLine: r.from ? `For the period ${r.from} to ${r.to}` : `As it stood on ${at}`, fileBase: title.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "Report",
    params: [...r.filters.map(f => ({ label: f.label, value: f.values.join(", ") })), ...(r.previous ? [{ label: "Compared with", value: `${r.previous.from} to ${r.previous.to}` }] : []), { label: "Data as of", value: at }, { label: "Source records", value: String(r.records) }],
    sections: [{ columns: r.columns.map(c => ({ key: c.key, label: c.label, kind: KIND[c.kind] })), rows: [...r.rows.map(x => ({ kind: "line" as const, cells: x.cells })), ...r.totals.map(x => ({ kind: "total" as const, cells: x.cells }))] }],
    notes: r.notes,
  };
}
