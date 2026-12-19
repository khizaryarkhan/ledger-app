/**
 * The aged report as QuickBooks lays it out: one block per customer (or supplier), a line per project under it,
 * the five age buckets across, and a "Total for …" line per block. Pure, so the screen and its tests share it.
 * An invoice with no project is listed on its own line by document number, so nothing is hidden inside a total.
 */
import type { AgingRow } from "@/lib/accounting/analysis";

export const SUMMARY_BUCKETS = ["current", "1-30", "31-60", "61-90", "90+"] as const;
export type SummaryBucket = (typeof SUMMARY_BUCKETS)[number];
export type BucketAmounts = Record<SummaryBucket, number> & { total: number };
export type SummaryLine = { key: string; label: string; amounts: BucketAmounts };
export type SummaryGroup = { key: string; name: string; lines: SummaryLine[]; totals: BucketAmounts };

const r2 = (n: number) => Math.round(n * 100) / 100;
const empty = (): BucketAmounts => ({ current: 0, "1-30": 0, "31-60": 0, "61-90": 0, "90+": 0, total: 0 });
const add = (a: BucketAmounts, bucket: SummaryBucket, open: number): BucketAmounts => ({
  ...a, [bucket]: r2(a[bucket] + open), total: r2(a.total + open),
});

export function groupAging(rows: readonly Pick<AgingRow, "party" | "partyId" | "project" | "docNumber" | "bucket" | "open">[]): SummaryGroup[] {
  const groups = new Map<string, { name: string; lines: Map<string, SummaryLine>; totals: BucketAmounts }>();
  for (const r of rows) {
    const gKey = r.partyId ?? `name:${r.party}`;
    const g = groups.get(gKey) ?? { name: r.party, lines: new Map(), totals: empty() };
    const lKey = r.project ? `project:${r.project}` : `doc:${r.docNumber}`;
    const line = g.lines.get(lKey) ?? { key: lKey, label: r.project || r.docNumber, amounts: empty() };
    line.amounts = add(line.amounts, r.bucket, r.open);
    g.lines.set(lKey, line);
    g.totals = add(g.totals, r.bucket, r.open);
    groups.set(gKey, g);
  }
  return [...groups.entries()]
    .map(([key, g]) => ({ key, name: g.name, lines: [...g.lines.values()].sort((a, b) => a.label.localeCompare(b.label)), totals: g.totals }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function grandTotals(groups: readonly SummaryGroup[]): BucketAmounts {
  return groups.reduce((acc, g) => SUMMARY_BUCKETS.reduce((a, b) => add(a, b, g.totals[b]), acc), empty());
}
