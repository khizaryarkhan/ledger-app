/**
 * Roll rules (pure): a lot weighed roll by roll, and batches made of whole rolls.
 *
 * Why whole rolls: a roll is not cut to make a batch come out even. A lot with a roll list is therefore planned
 * by choosing rolls, never a quantity, and the list always adds up to what is free in the lot.
 */

import { roundQty, QTY_EPSILON } from "@/lib/inventory/round";

export type RollInput = { weight: number; tag: string | null };
export type Roll = { id: string; weight: number };

export const MAX_ROLLS = 2000;
/** How far a roll list may differ from the lot's booked quantity (a booked 366.666666 against weighed 366.67). */
export const ROLL_TOLERANCE = 0.01;

export const rollTotal = (rolls: { weight: number }[]) => roundQty(rolls.reduce((s, r) => s + r.weight, 0));

/**
 * Read a typed or pasted list. Weights are separated by new lines, spaces, commas or semicolons; decimals use a dot.
 * A roll's own number may be written before its weight as "R12=24.6" or "R12:24.6".
 */
export function parseRolls(text: string): { rolls: RollInput[]; error: string | null } {
  const rolls: RollInput[] = [];
  const clean = String(text ?? "").replace(/\s*([=:])\s*/g, "$1");
  for (const token of clean.split(/[\s,;]+/).filter(Boolean)) {
    const m = token.match(/^(?:([^=:]{1,40})[=:])?(\d+(?:\.\d+)?)$/);
    if (!m) return { rolls: [], error: `"${token.slice(0, 40)}" is not a roll weight. Type weights such as 24.6, one roll each.` };
    const weight = roundQty(Number(m[2]));
    if (!(weight > QTY_EPSILON) || weight > 100000) return { rolls: [], error: `Roll ${rolls.length + 1}: the weight must be more than zero.` };
    rolls.push({ weight, tag: m[1]?.trim() || null });
  }
  if (rolls.length > MAX_ROLLS) return { rolls: [], error: `That is more than ${MAX_ROLLS} rolls.` };
  return { rolls, error: null };
}

export type LotDraw = { lotId: string; qty: number };

/**
 * What each batch takes from each lot, from the rolls chosen for it. A weighed total may be a few grams over the
 * booked quantity (within ROLL_TOLERANCE); that excess is trimmed so a lot is never over-drawn.
 */
export function drawsFromRolls(
  batches: (string[] | undefined)[],
  freeRolls: { id: string; lotId: string; weight: number }[],
  freeByLot: Map<string, number>,
): { draws: LotDraw[][]; error: null } | { draws: null; error: string } {
  const byId = new Map(freeRolls.map(r => [r.id, r]));
  const used = new Set<string>();
  const left = new Map(freeByLot);
  const draws: LotDraw[][] = [];
  for (let i = 0; i < batches.length; i++) {
    const ids = batches[i];
    if (!ids?.length) return { draws: null, error: `Batch ${i + 1}: these lots are listed roll by roll, so choose its rolls (ask for the suggestion again).` };
    const perLot = new Map<string, number>();
    for (const id of ids) {
      const roll = byId.get(id);
      if (!roll || used.has(id)) return { draws: null, error: `Batch ${i + 1}: a roll is already in another batch. Ask for the suggestion again.` };
      used.add(id);
      perLot.set(roll.lotId, roundQty((perLot.get(roll.lotId) ?? 0) + roll.weight));
    }
    const mine: LotDraw[] = [];
    for (const [lotId, qty] of perLot) {
      const free = left.get(lotId) ?? 0;
      if (qty > free + ROLL_TOLERANCE) return { draws: null, error: `Batch ${i + 1}: its rolls weigh more than is free in the lot. Check the roll list.` };
      const take = roundQty(Math.min(qty, free));
      left.set(lotId, roundQty(free - take));
      mine.push({ lotId, qty: take });
    }
    draws.push(mine);
  }
  return { draws, error: null };
}

export type RollLoad = { qty: number; rollIds: string[] };
export type RollPlan = { loads: RollLoad[]; warnings: string[] };

const lim = (v: number | null | undefined) => (v != null && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);

/**
 * Heaviest-first placing can leave batches further apart than they need be. Keep moving or swapping one roll
 * between the heaviest and the lightest batch while that brings them closer (each step strictly does).
 */
function level<T extends Roll>(bins: { qty: number; picked: T[] }[], max: number | null) {
  for (let step = 0; step < 200 && bins.length > 1; step++) {
    const ordered = [...bins].sort((a, b) => a.qty - b.qty);
    const light = ordered[0], heavy = ordered[ordered.length - 1];
    const gap = heavy.qty - light.qty;
    // Weight handed from heavy to light: the closer to half the gap, the better.
    let best: { out: T; back: T | null; d: number } | null = null;
    for (const out of heavy.picked) {
      for (const back of [null, ...light.picked]) {
        const d = out.weight - (back?.weight ?? 0);
        if (d <= QTY_EPSILON || d >= gap - QTY_EPSILON || (max != null && light.qty + d > max + QTY_EPSILON)) continue;
        if (!back && heavy.picked.length === 1) continue;
        if (!best || Math.abs(gap / 2 - d) < Math.abs(gap / 2 - best.d)) best = { out, back, d };
      }
    }
    if (!best) return;
    const { out, back, d } = best;
    heavy.picked = heavy.picked.filter(r => r !== out).concat(back ? [back] : []);
    light.picked = light.picked.filter(r => r !== back).concat([out]);
    heavy.qty = roundQty(heavy.qty - d);
    light.qty = roundQty(light.qty + d);
  }
}

/**
 * Group whole rolls into batches. "even": the fewest batches that respect the largest, as level as possible
 * (heaviest roll first, into the lightest batch). "full": fill each batch before starting the next.
 * A roll heavier than the machine takes is left out and said so; a batch under the smallest is warned about.
 */
export function packRolls(rolls: Roll[], limits: { max: number | null; min: number | null }, how: "even" | "full"): RollPlan {
  const max = lim(limits.max), min = lim(limits.min);
  const warnings: string[] = [];
  const fits = rolls.filter(r => max == null || r.weight <= max + QTY_EPSILON);
  if (fits.length < rolls.length) warnings.push(`${rolls.length - fits.length} roll(s) are heavier than this machine takes and were left out.`);
  if (!fits.length) return { loads: [], warnings };

  const sorted = fits.map((r, i) => ({ ...r, i })).sort((a, b) => b.weight - a.weight || a.i - b.i);
  const room = (b: { qty: number }, w: number) => max == null || b.qty + w <= max + QTY_EPSILON;
  type Bin = { qty: number; picked: (Roll & { i: number })[] };
  const add = (b: Bin, r: Roll & { i: number }) => { b.qty = roundQty(b.qty + r.weight); b.picked.push(r); };

  let bins: Bin[] = [];
  if (how === "full") {
    for (const r of sorted) {
      let bin = bins.find(b => room(b, r.weight));
      if (!bin) { bin = { qty: 0, picked: [] }; bins.push(bin); }
      add(bin, r);
    }
  } else {
    // Try the fewest batches first; a heavy mix that will not fit gets one more.
    let n = max == null ? 1 : Math.max(1, Math.ceil(rollTotal(sorted) / max - QTY_EPSILON));
    for (;; n++) {
      const trial: Bin[] = Array.from({ length: n }, () => ({ qty: 0, picked: [] }));
      const placed = sorted.every(r => {
        const bin = trial.filter(b => room(b, r.weight)).sort((a, b) => a.qty - b.qty)[0];
        if (bin) add(bin, r);
        return !!bin;
      });
      if (placed || n >= sorted.length) { bins = trial; break; }
    }
    level(bins, max);
  }
  const loads = bins.filter(b => b.picked.length).map(b => ({ qty: b.qty, rollIds: b.picked.sort((x, y) => x.i - y.i).map(r => r.id) }));
  if (min != null && loads.some(l => l.qty + QTY_EPSILON < min)) warnings.push(`A batch is under this machine's smallest batch of ${min}.`);
  return { loads, warnings };
}
