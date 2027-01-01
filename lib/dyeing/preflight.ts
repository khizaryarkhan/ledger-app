/**
 * Scheduling and pre-flight rules (pure): light to dark order, clean-down time, the checks shown when a batch is
 * started, and which planned batches the chemical stock covers. Design: docs/lot-job-card-research.md.
 */

import { DEPTHS, depthFits } from "@/lib/dyeing/shades";

const RANK: Record<string, number> = Object.fromEntries(DEPTHS.map((d, i) => [d, i]));
const rank = (d: string | null | undefined) => (d && d in RANK ? RANK[d] : null);

/** True when a shade of depth `next` would follow a darker one, so the machine must be cleaned first. */
export function needsCleanDown(previous: string | null | undefined, next: string | null | undefined) {
  const a = rank(previous), b = rank(next);
  return a != null && b != null && b < a;
}

/** Light, then medium, dark and extra dark; inside a depth the earliest date first. An unknown depth goes last. */
export function suggestOrder<T extends { depth: string | null; due: string | null; no?: string | null }>(items: T[]): T[] {
  return [...items].sort((a, b) => (rank(a.depth) ?? DEPTHS.length) - (rank(b.depth) ?? DEPTHS.length)
    || (a.due ?? "9999").localeCompare(b.due ?? "9999") || String(a.no ?? "").localeCompare(String(b.no ?? "")));
}

/** Clean-down minutes a day's batches cost in this order, including the step from the batch before the day. */
export function cleanDownMinutes(previous: string | null, depths: (string | null)[], minutes: number | null) {
  if (!minutes) return 0;
  let last = previous, total = 0;
  for (const d of depths) {
    if (needsCleanDown(last, d)) total += minutes;
    if (d) last = d;
  }
  return total;
}

/** A process needs a lab dip when the organisation lists it; by default everything that dyes. */
export function requiresLabDip(processes: string[] | null, listed: string[] | null) {
  return (processes ?? []).some(p => (listed ? listed.includes(p) : p !== "Wash only"));
}

/** A machine set for some depths takes this one. None set means all; one that runs dark also runs extra dark. */
export const runsDepth = (kept: string[] | null | undefined, depth: string | null | undefined) => !kept?.length || !depth || kept.some(k => depthFits(k, depth));

export type PreflightFacts = {
  labDipBlocks: boolean;
  hasFormula: boolean;
  short: string[];
  previousDarker: string | null;
  underMin: number | null;
  depthNotAllowed: string | null;
  /** Route steps before the bath (such as heat-setting) not yet recorded. */
  preDyePending?: string[];
};

export function preflight(f: PreflightFacts): { blocks: string[]; warnings: string[] } {
  const blocks: string[] = [], warnings: string[] = [];
  if (f.labDipBlocks) blocks.push("The lab dip is still pending.");
  if (!f.hasFormula) warnings.push("No formula (chemicals unchecked).");
  if (f.short.length) warnings.push(`Short of ${f.short.join(", ")}.`);
  if (f.previousDarker) warnings.push(`The last batch on this machine was darker (${f.previousDarker}): clean it down first.`);
  if (f.underMin != null) warnings.push(`Under this machine's smallest batch of ${f.underMin}.`);
  if (f.depthNotAllowed) warnings.push(`This machine is not kept for ${f.depthNotAllowed} colours.`);
  if (f.preDyePending?.length) warnings.push(`Not yet done before dyeing: ${f.preDyePending.join(", ")}.`);
  return { blocks, warnings };
}

export type Need = { batchId: string; day: string; itemId: string; name: string; qty: number };

/** Share the free stock among batches by date; returns the ingredient names each batch is short of. */
export function shortages(needs: Need[], free: Map<string, number>) {
  const left = new Map(free);
  const out = new Map<string, string[]>();
  for (const n of [...needs].sort((a, b) => a.day.localeCompare(b.day) || a.batchId.localeCompare(b.batchId))) {
    const have = left.get(n.itemId) ?? 0;
    if (n.qty > have + 1e-6) out.set(n.batchId, [...(out.get(n.batchId) ?? []), n.name]);
    left.set(n.itemId, Math.max(0, have - n.qty));
  }
  return out;
}
