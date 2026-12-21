/**
 * What a load cost to run, apart from its dyes and chemicals: the rules. Pure and client-safe, no database, no ledger.
 *
 *   cost to run = labour + overhead for the hours the machine ran (at the machine's own hourly rates)
 *               + each utility used (power, steam, water, effluent) x its rate per unit
 *
 * It is a COSTING record: nothing posts from it. Labour is already booked through payroll and overhead through the expenses that make it up,
 * so an absorption entry on top would count it twice. It exists so cost per kg and margin per customer can be worked out.
 */

import { roundQty } from "@/lib/inventory/round";

export const UTILITY_KINDS = [
  { kind: "power", label: "Power", unit: "kWh" },
  { kind: "steam", label: "Steam", unit: "tonne" },
  { kind: "water", label: "Water", unit: "m3" },
  { kind: "effluent", label: "Effluent treatment", unit: "m3" },
  { kind: "other", label: "Other utility", unit: "unit" },
] as const;
export type UtilityKind = typeof UTILITY_KINDS[number]["kind"];
export const isUtilityKind = (v: unknown): v is UtilityKind => UTILITY_KINDS.some(k => k.kind === v);
export const utilityLabel = (kind: string) => UTILITY_KINDS.find(k => k.kind === kind)?.label ?? kind;
export const defaultUnit = (kind: string) => UTILITY_KINDS.find(k => k.kind === kind)?.unit ?? "unit";

/** A run shorter than this is a Start and Finish pressed in a row, not a machine run (the same rule the load reports use). */
export const MIN_RUN_HOURS = 1 / 60;
const MAX_HOURS = 240;

export type Usage = { hours: number | null; items: { kind: UtilityKind; qty: number }[] };

const money = (n: number) => Math.round((n + Number.EPSILON) * 1e4) / 1e4;

/** Read what the operator entered: optional hours run, and a quantity per utility. Returns an error in words, never throws. */
export function cleanUsage(input: unknown): { usage: Usage } | { error: string } {
  const o = (input && typeof input === "object" ? input : {}) as { hours?: unknown; items?: unknown };
  let hours: number | null = null;
  if (o.hours !== null && o.hours !== undefined && o.hours !== "") {
    const h = Number(o.hours);
    if (!Number.isFinite(h) || h < 0) return { error: "Hours run must be a number, zero or more." };
    if (h > MAX_HOURS) return { error: `Hours run cannot be more than ${MAX_HOURS}.` };
    hours = h > 0 ? roundQty(h) : null;
  }
  const items: Usage["items"] = [];
  if (o.items !== undefined && !Array.isArray(o.items)) return { error: "Send the utilities as a list." };
  const seen = new Set<string>();
  for (const raw of (o.items ?? []) as any[]) {
    if (!isUtilityKind(raw?.kind)) return { error: "One of the utilities is not a kind this knows (power, steam, water, effluent, other)." };
    if (seen.has(raw.kind)) return { error: `${utilityLabel(raw.kind)} is listed twice.` };
    seen.add(raw.kind);
    const q = Number(raw.qty);
    if (!Number.isFinite(q) || q < 0) return { error: `${utilityLabel(raw.kind)} must be a number, zero or more.` };
    if (q > 0) items.push({ kind: raw.kind, qty: roundQty(q) });
  }
  return { usage: { hours, items } };
}

export type HoursBasis = "entered" | "recorded" | "standard" | "none";

/**
 * Which hours to cost: what the operator entered, else the time the machine was recorded running (a run under a minute is not a real
 * run), else the machine's standard hours for one load, else none. The basis is kept so a figure resting on a standard says so.
 */
export function resolveHours(a: { entered: number | null; recorded: number | null; standard: number | null }): { hours: number; basis: HoursBasis } {
  if (a.entered != null && a.entered > 0) return { hours: a.entered, basis: "entered" };
  if (a.recorded != null && a.recorded >= MIN_RUN_HOURS) return { hours: a.recorded, basis: "recorded" };
  if (a.standard != null && a.standard > 0) return { hours: a.standard, basis: "standard" };
  return { hours: 0, basis: "none" };
}

export type UtilityRate = { unit: string; rate: number };

export type ServiceCost = {
  hours: number; basis: HoursBasis; labourRate: number; overheadRate: number; labour: number; overhead: number;
  utilities: { kind: string; unit: string; qty: number; rate: number; cost: number }[];
  /** Utilities that were entered but have no rate set, so they are costed at nothing: said out loud, never hidden. */
  unrated: string[];
  total: number;
};

export function computeServiceCost(a: {
  hours: number; basis: HoursBasis; labourRate: number; overheadRate: number; items: Usage["items"]; rates: Map<string, UtilityRate>;
}): ServiceCost {
  const labour = money(a.hours * a.labourRate), overhead = money(a.hours * a.overheadRate);
  const utilities: ServiceCost["utilities"] = [], unrated: string[] = [];
  for (const i of a.items) {
    const r = a.rates.get(i.kind);
    if (!r) { unrated.push(i.kind); utilities.push({ kind: i.kind, unit: defaultUnit(i.kind), qty: i.qty, rate: 0, cost: 0 }); continue; }
    utilities.push({ kind: i.kind, unit: r.unit, qty: i.qty, rate: r.rate, cost: money(i.qty * r.rate) });
  }
  const total = money(labour + overhead + utilities.reduce((s, u) => s + u.cost, 0));
  return { hours: a.hours, basis: a.basis, labourRate: a.labourRate, overheadRate: a.overheadRate, labour, overhead, utilities, unrated, total };
}

/** Everything it cost to process the goods per unit that came out: ingredients plus the cost to run, or null when nothing came out. */
export function totalCostPerUnit(ingredientCost: number, serviceCost: number, outQty: number): number | null {
  return outQty > 0 ? Math.round(((ingredientCost + serviceCost) / outQty) * 1e4) / 1e4 : null;
}
