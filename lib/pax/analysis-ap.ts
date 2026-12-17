// Payables and bank figures for PAX Console's `analyze` tool, kept pure like analysis.ts.
// Money is never added across currencies: a group or total is one (key, currency) pair.
import { daysBetween, round2, type Group, type Total } from "@/lib/pax/analysis";

export const PAYABLE_GROUPS = ["supplier", "bucket", "currency"] as const;
export type PayableGroup = (typeof PAYABLE_GROUPS)[number];

export interface ApRow {
  supplier: string;
  /** What the supplier calls it (their bill number), else our reference. */
  billNumber: string;
  billDate: string | null;
  dueDate: string | null;
  currency: string;
  total: number;
  balance: number;
  daysPastDue: number;
  bucket: string;
  approval: string | null;
}

export interface BankRow { name: string; code: string | null; type: string; balance: number }

export const apBucket = (daysPastDue: number, hasDue: boolean): string =>
  !hasDue || daysPastDue <= 0 ? "Not yet due"
    : daysPastDue <= 30 ? "1-30 overdue"
    : daysPastDue <= 60 ? "31-60 overdue"
    : daysPastDue <= 90 ? "61-90 overdue"
    : "Over 90 overdue";

export interface RawBill {
  supplier: string | null;
  billNumber: string | null;
  reference: string | null;
  billDate: string | null;
  dueDate: string | null;
  currency: string;
  total: number;
  balance: number;
  approval: string | null;
}

/** Open bills only (a balance still owed), aged as at asOf; a credit (negative balance) stays in, as a credit. */
export function toApRows(raw: readonly RawBill[], asOf: string): ApRow[] {
  return raw.filter((b) => Math.abs(b.balance) > 0.005).map((b) => {
    const days = b.dueDate ? daysBetween(b.dueDate, asOf) : 0;
    return {
      supplier: b.supplier || "(unknown supplier)",
      billNumber: b.billNumber || b.reference || "(no number)",
      billDate: b.billDate,
      dueDate: b.dueDate,
      currency: b.currency,
      total: round2(b.total),
      balance: round2(b.balance),
      daysPastDue: days,
      bucket: apBucket(days, !!b.dueDate),
      approval: b.approval,
    };
  });
}

export function summarisePayables(
  rows: readonly ApRow[],
  opts: { groupBy?: PayableGroup; limit?: number; supplier?: string; overdueOnly?: boolean } = {},
) {
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 30), 1), 200);
  const needle = opts.supplier?.toLowerCase();
  const kept = rows.filter((r) => (!needle || r.supplier.toLowerCase().includes(needle)) && (!opts.overdueOnly || r.daysPastDue > 0));
  const tot = new Map<string, Total>();
  for (const r of kept) {
    const t = tot.get(r.currency) ?? { currency: r.currency, count: 0, amount: 0 };
    t.count += 1;
    t.amount += r.balance;
    tot.set(r.currency, t);
  }
  const totals = [...tot.values()].map((t) => ({ ...t, amount: round2(t.amount) })).sort((a, b) => a.currency.localeCompare(b.currency));
  let groups: Group[] = [];
  if (opts.groupBy) {
    const by = new Map<string, Group>();
    for (const r of kept) {
      const key = opts.groupBy === "supplier" ? r.supplier : opts.groupBy === "bucket" ? r.bucket : r.currency;
      const id = `${key}\u0000${r.currency}`;
      const g = by.get(id) ?? { key, currency: r.currency, count: 0, amount: 0, oldestDaysPastDue: 0 };
      g.count += 1;
      g.amount += r.balance;
      g.oldestDaysPastDue = Math.max(g.oldestDaysPastDue ?? 0, r.daysPastDue);
      by.set(id, g);
    }
    groups = [...by.values()].map((g) => ({ ...g, amount: round2(g.amount) })).sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  }
  const sorted = [...kept].sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance));
  const shown = opts.groupBy ? [] : sorted.slice(0, limit);
  return {
    matched: kept.length,
    totals,
    groups: groups.slice(0, limit),
    moreGroups: Math.max(groups.length - limit, 0),
    rows: shown,
    moreRows: shown.length ? Math.max(kept.length - shown.length, 0) : 0,
  };
}

export function summariseBank(rows: readonly BankRow[]) {
  const accounts = rows.map((r) => ({ ...r, balance: round2(r.balance) })).sort((a, b) => a.name.localeCompare(b.name));
  const sum = (type: string): number => round2(accounts.filter((a) => a.type === type).reduce((s, a) => s + a.balance, 0));
  return { accounts, totalBank: sum("Bank"), totalCreditCards: sum("Credit Card") };
}
