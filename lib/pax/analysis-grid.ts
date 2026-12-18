// The customers-by-age-bands grid for `analyze` (receivables). Pure: no database, no framework.
//
// One lookup, both directions: a row per group (customer, project, ...), a column per age band, a Total
// column and a Total row. Every cell is a plain sum of the open balances in it, so the grid, the totals
// and the AR Aging report agree. Currencies are never added: a row and a total belong to one currency.

import { MAX_LIMIT, DEFAULT_LIMIT, round2, type ArRow, type ReceivableGroup } from "@/lib/pax/analysis";

/** The bands of the AR Aging report: the default when no edges are given. */
const STANDARD_EDGES = [30, 60, 90] as const;
export const MAX_BANDS = 4;

const isStandard = (edges?: readonly number[]): boolean => !edges || edges.join(",") === STANDARD_EDGES.join(",");

/** Column names for a set of upper edges in days past due, e.g. [30, 60] -> Current, 1-30, 31-60, Over 60. */
export function bandLabels(edges?: readonly number[]): string[] {
  if (isStandard(edges)) return ["Current", "1-30", "31-60", "61-90", "90+"];
  const e = edges!;
  const labels = ["Current"];
  e.forEach((hi, i) => labels.push(`${i === 0 ? 1 : e[i - 1] + 1}-${hi}`));
  labels.push(`Over ${e[e.length - 1]}`);
  return labels;
}

/** Which column a days-past-due figure falls in. Not yet due (0 or less) is Current. */
export function bandOf(daysPastDue: number, edges?: readonly number[]): string {
  const labels = bandLabels(edges);
  if (daysPastDue <= 0) return labels[0];
  const e = isStandard(edges) ? STANDARD_EDGES : edges!;
  for (let i = 0; i < e.length; i++) if (daysPastDue <= e[i]) return labels[i + 1];
  return labels[labels.length - 1];
}

export interface GridRow { key: string; currency: string; count: number; cells: Record<string, number>; total: number }
export interface GridTotal { currency: string; count: number; cells: Record<string, number>; total: number }
export interface Grid { columns: string[]; rows: GridRow[]; totals: GridTotal[]; moreRows: number }

const keyOf = (r: ArRow, by?: ReceivableGroup): string => {
  switch (by) {
    case undefined: return "All";
    case "stage": return r.stage || "No stage";
    case "customer": return r.customer || "(unknown customer)";
    case "project": return r.project || "(no project)";
    case "currency": return r.currency;
    case "bucket": return r.bucket;
    case "escalated_to": return r.escalatedTo || "(not escalated)";
    case "escalation_type": return r.escalationType || "(none)";
    case "disputed": return r.disputed ? "Disputed" : "Not disputed";
    case "type": return r.txnType || "(unknown)";
  }
};

const blank = (columns: string[]): Record<string, number> => Object.fromEntries(columns.map((c) => [c, 0]));

export function crosstabReceivables(rows: readonly ArRow[], opts: { groupBy?: ReceivableGroup; bands?: readonly number[]; limit?: number } = {}): Grid {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? DEFAULT_LIMIT), 1), MAX_LIMIT);
  const columns = bandLabels(opts.bands);
  const byRow = new Map<string, GridRow>();
  const byCcy = new Map<string, GridTotal>();
  for (const r of rows) {
    const col = bandOf(r.daysPastDue, opts.bands);
    const key = keyOf(r, opts.groupBy);
    const id = `${key}\u0000${r.currency}`;
    const g = byRow.get(id) ?? { key, currency: r.currency, count: 0, cells: blank(columns), total: 0 };
    g.count += 1; g.cells[col] += r.openBalance; g.total += r.openBalance;
    byRow.set(id, g);
    const t = byCcy.get(r.currency) ?? { currency: r.currency, count: 0, cells: blank(columns), total: 0 };
    t.count += 1; t.cells[col] += r.openBalance; t.total += r.openBalance;
    byCcy.set(r.currency, t);
  }
  const rounded = <T extends { cells: Record<string, number>; total: number }>(x: T): T =>
    ({ ...x, cells: Object.fromEntries(Object.entries(x.cells).map(([k, v]) => [k, round2(v)])), total: round2(x.total) });
  const all = [...byRow.values()].map(rounded).sort((a, b) => Math.abs(b.total) - Math.abs(a.total));
  return {
    columns,
    rows: all.slice(0, limit),
    totals: [...byCcy.values()].map(rounded).sort((a, b) => a.currency.localeCompare(b.currency)),
    moreRows: Math.max(all.length - limit, 0),
  };
}
