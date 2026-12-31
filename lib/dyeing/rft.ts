/**
 * Right first time (RFT): the rules. Pure and client-safe, no database, no ledger. Industry-neutral (a dye house, a coater, a plater).
 *
 * The question: of the first-time loads that finished in the period, how many did not need doing again?
 *
 *   right   no live re-run exists for it AND no check on it ever recorded a Fail
 *   miss    a live re-run exists (planned, running or done; a cancelled one does not count), OR a check ever recorded a Fail
 *   pending only on quality hold, otherwise clean: not judged yet, counted neither way
 *
 * Two choices that keep the number honest:
 *  - A failed check counts even if a later pass cleared it. The load needed a correction before release; counting only the latest result
 *    would let a touch-up hide behind its own re-test, which is how this KPI usually gets flattered.
 *  - A re-run is attributed to the load it re-ran, whenever it happens. The figure for a past period can therefore fall if a load in it is
 *    run again after the report was read. That is the truth moving, not the report being wrong, and the screen says so.
 * A load run again twice is still ONE miss. A re-run is never itself judged: it is the cost of the miss, not a new first-time load.
 */

import { RERUN_CAUSE_GROUP, RERUN_REASONS, type QualityStatus } from "@/lib/dyeing/loss";

const round = (n: number, d = 6) => Math.round((n + Number.EPSILON) * 10 ** d) / 10 ** d;
const pct = (num: number, den: number) => (den > 0 ? round((num / den) * 100, 2) : null);

export type RftLoad = {
  id: string; workCentreId: string; machine: string;
  formulaCode: string | null; formulaLabel: string | null;
  customerId: string | null; customerName: string | null;
  shadeId?: string | null; shade?: string | null; colour?: string | null; depth?: string | null; operator?: string | null;
  uom: string | null; outQty: number;
  /** The day the first-time load finished (YYYY-MM-DD, read in UTC). */
  endedDay: string;
  /** Reasons of its live re-runs, earliest first. */
  rerunReasons: string[];
  /** A check on it EVER recorded a Fail, whatever happened after. */
  everFailed: boolean;
  /** Its quality status now. */
  quality: QualityStatus;
};

export type Verdict = "right" | "miss" | "pending";

export function judge(l: RftLoad): Verdict {
  if (l.rerunReasons.length > 0 || l.everFailed) return "miss";
  if (l.quality === "Hold") return "pending";
  return "right";
}

/** Pseudo-cause for a miss with no re-run: a check failed and the load has not been run again (yet). */
export const CHECK_FAILED = "check_failed";
const CAUSE_LABEL: Record<string, string> = { ...RERUN_REASONS, [CHECK_FAILED]: "Failed a check" };

/** Why a load was a miss: the reason of its first re-run, else that a check failed; null if it was not a miss. */
export function missCause(l: RftLoad): string | null {
  if (judge(l) !== "miss") return null;
  return l.rerunReasons[0] ?? CHECK_FAILED;
}

export type UnitRft = { uom: string; judgedQty: number; rightQty: number; rftPct: number | null };

export function rftOverall(loads: RftLoad[]) {
  let right = 0, misses = 0, pending = 0;
  const units = new Map<string, { judgedQty: number; rightQty: number }>();
  for (const l of loads) {
    const v = judge(l);
    if (v === "pending") { pending++; continue; }
    if (v === "right") right++; else misses++;
    const u = units.get(l.uom ?? "") ?? { judgedQty: 0, rightQty: 0 };
    u.judgedQty = round(u.judgedQty + l.outQty);
    if (v === "right") u.rightQty = round(u.rightQty + l.outQty);
    units.set(l.uom ?? "", u);
  }
  const judged = right + misses;
  const perUnit: UnitRft[] = [...units.entries()].map(([uom, u]) => ({ uom, ...u, rftPct: pct(u.rightQty, u.judgedQty) })).sort((a, b) => b.judgedQty - a.judgedQty || a.uom.localeCompare(b.uom));
  return { firstTime: loads.length, judged, right, misses, pending, rftPct: pct(right, judged), perUnit };
}

export type Dimension = "machine" | "formula" | "customer" | "shade" | "colour" | "operator";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const keyOf: Record<Dimension, (l: RftLoad) => { key: string; label: string; sub: string | null }> = {
  machine: l => ({ key: l.workCentreId, label: l.machine, sub: null }),
  formula: l => (l.formulaCode ? { key: l.formulaCode, label: l.formulaCode, sub: l.formulaLabel } : { key: "", label: "No formula", sub: null }),
  customer: l => (l.customerId ? { key: l.customerId, label: l.customerName ?? "Customer", sub: null } : { key: "", label: "Our own stock", sub: null }),
  shade: l => (l.shadeId ? { key: l.shadeId, label: l.shade ?? "Colour", sub: [l.customerName, l.depth].filter(Boolean).join(" · ") || null } : { key: "", label: "No colour on record", sub: null }),
  colour: l => (l.colour || l.depth ? { key: `${l.depth ?? ""}|${l.colour ?? ""}`, label: cap([l.depth, l.colour ?? "colour not set"].filter(Boolean).join(" ")), sub: null } : { key: "", label: "No colour on record", sub: null }),
  operator: l => { const who = l.operator?.trim().replace(/\s+/g, " "); return who ? { key: who.toLowerCase(), label: who, sub: null } : { key: "", label: "Nobody recorded", sub: null }; },
};

export type RftRow = { key: string; label: string; sub: string | null; firstTime: number; judged: number; right: number; misses: number; pending: number; rftPct: number | null };

/** RFT per machine, formula, customer, shade, colour or operator. Lowest first among those that have been judged, so the exception is at the top. */
export function rftBy(loads: RftLoad[], by: Dimension): RftRow[] {
  const groups = new Map<string, { key: string; label: string; sub: string | null; loads: RftLoad[] }>();
  for (const l of loads) {
    const g = keyOf[by](l);
    const cur = groups.get(g.key) ?? { ...g, loads: [] };
    cur.loads.push(l);
    groups.set(g.key, cur);
  }
  return [...groups.values()].map(g => {
    const o = rftOverall(g.loads);
    return { key: g.key, label: g.label, sub: g.sub, firstTime: o.firstTime, judged: o.judged, right: o.right, misses: o.misses, pending: o.pending, rftPct: o.rftPct };
  }).sort((a, b) => (a.rftPct ?? 101) - (b.rftPct ?? 101) || b.misses - a.misses || a.label.localeCompare(b.label));
}

export type CauseRow = { cause: string; label: string; group: "process" | "goods" | "other"; loads: number; sharePct: number | null };

/** The misses by cause: how many loads, and each cause's share of all misses. */
export function causeBreakdown(loads: RftLoad[]): CauseRow[] {
  const by = new Map<string, number>();
  let misses = 0;
  for (const l of loads) {
    const c = missCause(l);
    if (!c) continue;
    misses++;
    by.set(c, (by.get(c) ?? 0) + 1);
  }
  return [...by.entries()].map(([cause, n]) => ({
    cause, label: CAUSE_LABEL[cause] ?? cause, group: RERUN_CAUSE_GROUP[cause] ?? (cause === CHECK_FAILED ? "process" : "other"), loads: n, sharePct: pct(n, misses),
  })).sort((a, b) => b.loads - a.loads || a.label.localeCompare(b.label));
}

export type TrendRow = { month: string; judged: number; right: number; misses: number; rftPct: number | null };

/** RFT by month the first-time load finished in, oldest first. */
export function rftTrend(loads: RftLoad[]): TrendRow[] {
  const by = new Map<string, RftLoad[]>();
  for (const l of loads) {
    const m = l.endedDay.slice(0, 7);
    by.set(m, [...(by.get(m) ?? []), l]);
  }
  return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, ls]) => {
    const o = rftOverall(ls);
    return { month, judged: o.judged, right: o.right, misses: o.misses, rftPct: o.rftPct };
  });
}
