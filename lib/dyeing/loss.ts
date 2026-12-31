/**
 * Process tracking and loss: the pure rules. Client-safe, no db. Industry-neutral (a dye load, a coating run, a blend, a
 * plating batch: material goes in, a measured quantity comes out, and the difference is the process loss).
 *
 *  - A finished load records the quantity actually put in and taken out.
 *  - Loss is reported per source LOT, not per load, by sharing each load's in and out back to its source lots in proportion to
 *    how much of each the load drew, so it survives lots being split, merged or run in several loads.
 *  - A re-run's own loss adds to the lot's loss, but the quantity it puts in again is not counted as new material.
 *  - A tolerance (per customer, else an organisation default) decides when a loss is called abnormal. It warns, never blocks.
 *  - A load's quality status is DERIVED from its recorded checks (latest result per check name), never stored.
 */

export const WET_SHADE = "Colour in the bath";
import { roundQty } from "@/lib/inventory/round";

// Why a load had to be run again. The first four are the original codes (stored on existing re-runs, so they keep their meaning); the
// specific causes were added so a manager can see WHERE right-first-time is lost. Each code fits the 16-character column.
export const RERUN_REASONS = {
  off_target: "Result off target", uneven: "Uneven result", recipe_error: "Recipe or dosing error", machine_fault: "Machine fault",
  contamination: "Contamination or stain", damaged: "Damaged in process", goods_fault: "Fault in the goods received", other: "Other",
} as const;
export type RerunReason = keyof typeof RERUN_REASONS;
// Own-property check: "constructor" and "toString" are `in` every object, and must not be accepted as a reason.
export const isRerunReason = (v: unknown): v is RerunReason => typeof v === "string" && Object.prototype.hasOwnProperty.call(RERUN_REASONS, v);
/** Whose side a cause is on: our process, the goods the customer sent, or not said. A fault in the goods is not a process failure. */
export const RERUN_CAUSE_GROUP: Record<string, "process" | "goods" | "other"> = {
  off_target: "process", uneven: "process", recipe_error: "process", machine_fault: "process", contamination: "process", damaged: "process",
  goods_fault: "goods", other: "other",
};

export const CHECK_RESULTS = ["Pass", "Fail", "Hold"] as const;
export type CheckResult = (typeof CHECK_RESULTS)[number];
export const isCheckResult = (v: unknown): v is CheckResult => CHECK_RESULTS.includes(v as CheckResult);
/** Suggestions only: an organisation names its own checks. */
export const SUGGESTED_CHECKS = ["Appearance", "Strength", "Dimensions", "Shrinkage", "Hand feel", "Moisture", "Weight"] as const;

/** A typing guard: a load never gives out several times what went in. */
export const MAX_OUT_OVER_IN = 3;

export type QualityStatus = "None" | "Hold" | "Failed" | "Passed";
const nameKey = (s: string) => s.trim().toLowerCase();

/**
 * The quality status of a load from its checks. The latest result per check name counts, so a failed check is cleared by
 * recording a new pass for it. Any Hold holds the load; otherwise any Fail fails it; otherwise all-Pass passes it.
 */
export function qualityStatus(all: { name: string; result: string; checkedAt: string | Date }[]): QualityStatus {
  // The wet shade is judged in the bath. Once the goods have any other check, that check speaks for them; alone, its
  // hold or fail still counts but a match is not an inspection.
  const others = all.filter(c => c.name !== "Colour in the bath");
  const checks = others.length ? others : all;
  const latest = new Map<string, { result: string; at: number; i: number }>();
  checks.forEach((c, i) => {
    const at = new Date(c.checkedAt).getTime();
    const k = nameKey(c.name);
    const cur = latest.get(k);
    if (!cur || at > cur.at || (at === cur.at && i > cur.i)) latest.set(k, { result: c.result, at, i });
  });
  if (!latest.size) return "None";
  const results = [...latest.values()].map(v => v.result);
  if (results.includes("Hold")) return "Hold";
  if (results.includes("Fail")) return "Failed";
  return others.length ? "Passed" : "None";
}

/** Whether a load's goods may be delivered: finished, and not held or failed. (Delivery itself is a later phase.) */
export const isDeliverable = (loadStatus: string, quality: QualityStatus) => loadStatus === "Done" && quality !== "Hold" && quality !== "Failed";

/** Why a load cannot be finished with these figures, or null. */
export function completionError(i: { inQty: number; outQty: number }): string | null {
  if (!(Number.isFinite(i.inQty) && i.inQty > 0)) return "Enter the quantity that went in (more than zero).";
  if (!(Number.isFinite(i.outQty) && i.outQty >= 0)) return "Enter the quantity that came out (zero or more).";
  if (i.outQty > i.inQty * MAX_OUT_OVER_IN) return "The quantity out is several times the quantity in; check for a typing slip.";
  return null;
}

/** Share `inQty` and `outQty` across a load's source lots in proportion to the quantity each supplied. Sums stay exact. */
export function apportion(inQty: number, outQty: number, sources: { lotId: string; qty: number; outQty?: number | null }[]): { lotId: string; inQty: number; outQty: number }[] {
  const total = sources.reduce((s, x) => s + x.qty, 0);
  if (!sources.length || !(total > 0)) return [];
  // Each line weighed on its own (a dye lot batch): rib and body lose differently, so nothing is shared out.
  const weighed = sources.every(s => s.outQty != null);
  let inLeft = roundQty(inQty), outLeft = roundQty(outQty);
  return sources.map((s, i) => {
    const last = i === sources.length - 1;
    const a = last ? inLeft : roundQty((inQty * s.qty) / total);
    const b = last ? outLeft : roundQty((outQty * s.qty) / total);
    inLeft = roundQty(inLeft - a); outLeft = roundQty(outLeft - b);
    return { lotId: s.lotId, inQty: a, outQty: weighed ? roundQty(s.outQty!) : b };
  });
}

/** Loss this large is questioned even where no tolerance was set: it is far more often a mistyped weight than a real loss. */
export const UNUSUAL_LOSS_PCT = 20;

/** What a person should be asked before this finished weight is kept, or null when nothing about it is odd. */
export function weightQuestion(inQty: number, outQty: number, tolerancePct: number | null): string | null {
  if (!(inQty > 0) || !(outQty > 0)) return null;
  const pct = Math.round(((inQty - outQty) / inQty) * 1000) / 10, kg = Math.round(Math.abs(inQty - outQty) * 100) / 100;
  if (outQty > inQty + 0.01) return `${kg} kg more came out than went in (${-pct}%). Goods lose weight in dyeing, so check the scale and the lot first.`;
  const limit = tolerancePct ?? UNUSUAL_LOSS_PCT;
  return pct > limit + 1e-9 ? `${kg} kg lost (${pct}%), which is over ${tolerancePct == null ? "what is usual" : `the ${limit}% allowed`}. Check the scale and that every roll was weighed.` : null;
}

export type FinishedShare = { batchId: string; rerun: boolean; lotId: string; inQty: number; outQty: number };
export type LotLoss = { lotId: string; loadedQty: number; lossQty: number; finalQty: number; lossPct: number | null; loads: number };

/**
 * Loss per source lot over every finished load it went through. `loadedQty` counts only first-time loads (a re-run puts the
 * same material in again); `lossQty` adds every load's own loss, a re-run's included.
 */
export function lotLoss(shares: FinishedShare[]): LotLoss[] {
  const by = new Map<string, { loaded: number; loss: number; batches: Set<string> }>();
  for (const s of shares) {
    const e = by.get(s.lotId) ?? { loaded: 0, loss: 0, batches: new Set<string>() };
    if (!s.rerun) e.loaded = roundQty(e.loaded + s.inQty);
    e.loss = roundQty(e.loss + (s.inQty - s.outQty));
    e.batches.add(s.batchId);
    by.set(s.lotId, e);
  }
  return [...by.entries()].map(([lotId, e]) => ({
    lotId, loadedQty: e.loaded, lossQty: e.loss, finalQty: roundQty(e.loaded - e.loss),
    lossPct: e.loaded > 0 ? Math.round((e.loss / e.loaded) * 1e6) / 1e4 : null, loads: e.batches.size,
  }));
}

/** The tolerance in % for a customer: their own rule, else the organisation default, else none (report only). */
export function toleranceFor(partyId: string | null, rules: { partyId: string | null; pct: number }[]): number | null {
  const own = partyId ? rules.find(r => r.partyId === partyId) : undefined;
  if (own) return own.pct;
  return rules.find(r => r.partyId == null)?.pct ?? null;
}

export type LossVerdict = { kind: "none" | "gain" | "report" | "within" | "abnormal"; abnormalQty: number };
/** Loss against a tolerance. `report` = no tolerance set (shown, never called abnormal); `gain` = more came out than went in. */
export function lossVerdict(lossPct: number | null, tolerancePct: number | null, loadedQty: number): LossVerdict {
  if (lossPct == null) return { kind: "none", abnormalQty: 0 };
  if (lossPct < 0) return { kind: "gain", abnormalQty: 0 };
  if (tolerancePct == null) return { kind: "report", abnormalQty: 0 };
  if (lossPct <= tolerancePct + 1e-9) return { kind: "within", abnormalQty: 0 };
  return { kind: "abnormal", abnormalQty: roundQty((lossPct / 100 - tolerancePct / 100) * loadedQty) };
}

/** A tolerance must be a percentage from 0 to 100. */
export const toleranceError = (pct: unknown): string | null =>
  typeof pct === "number" && Number.isFinite(pct) && pct >= 0 && pct <= 100 ? null : "A loss tolerance is a percentage from 0 to 100.";

/** Whole minutes two periods overlap. An open end (null) means "still going", i.e. the window's end. */
export function overlapMinutes(winStart: Date, winEnd: Date, dStart: Date, dEnd: Date | null): number {
  const s = Math.max(winStart.getTime(), dStart.getTime());
  const e = Math.min(winEnd.getTime(), (dEnd ?? winEnd).getTime());
  return e > s ? Math.floor((e - s) / 60000) : 0;
}

/**
 * What of a finished load is still here to run again, per source lot: what came out, less live re-runs, less what was delivered.
 * Delivered goods come back only through a rework return; running them again here would deliver, and bill, the same goods twice.
 */
export function leftToRerun(shares: { lotId: string; outQty: number }[], gone: { lotId: string; qty: number }[]): { lotId: string; qty: number }[] {
  return shares.map(s => ({ lotId: s.lotId, qty: roundQty(Math.max(0, s.outQty - gone.filter(g => g.lotId === s.lotId).reduce((t, g) => t + g.qty, 0))) }))
    .filter(s => s.qty > 0);
}

/** Whether more has been taken from any lot of a load (re-runs and deliveries together) than came out of it: two people acted at once. */
export function overTaken(shares: { lotId: string; outQty: number }[], gone: { lotId: string; qty: number }[]): boolean {
  return shares.some(s => gone.filter(g => g.lotId === s.lotId).reduce((t, g) => t + g.qty, 0) > s.outQty + 1e-5);
}

/** Why a re-run of this size cannot be planned, or null. `gone` is what live re-runs and deliveries of the same load already took. */
export function rerunQtyError(qty: number, originalOut: number, gone: number): string | null {
  if (!(Number.isFinite(qty) && qty > 0)) return "Enter the quantity to run again.";
  if (qty > roundQty(originalOut - gone) + 1e-9) return `Only ${roundQty(Math.max(0, originalOut - gone))} of what came out of that batch is left to run again.`;
  return null;
}
