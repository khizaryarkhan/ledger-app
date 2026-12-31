/**
 * Dye lot rules (pure). A dye lot is the job: one exporter, one shade, one process. It takes rolls and kg from
 * received lines without altering them, and is run as one or more machine batches.
 * Design: docs/lot-job-card-research.md.
 */

export const LAB_DIPS = ["approved", "pending", "not_needed"] as const;
export type LabDip = (typeof LAB_DIPS)[number];
export const LAB_DIP_LABELS: Record<LabDip, string> = { approved: "Approved", pending: "Pending", not_needed: "Not needed" };

/** Weights are compared and shared to 2 decimals: that is what a scale and a gate pass carry. */
export const KG_TOLERANCE = 0.01;
export const kg2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export type Quantity = { rolls: number | null; kg: number };

/** A line with a roll count gives rolls and kg together, and both reach zero together: on what is taken and on what is left. */
export function takeError(label: string, free: Quantity, take: Quantity): string | null {
  if (!Number.isFinite(take.kg) || take.kg < 0) return `${label}: enter the kg.`;
  if (take.kg < KG_TOLERANCE) return `${label}: take more than zero kg.`;
  if (take.kg > free.kg + KG_TOLERANCE) return `${label}: only ${kg2(free.kg)} kg is free.`;
  if (free.rolls == null) return null;
  const rolls = take.rolls;
  if (rolls == null || !Number.isInteger(rolls) || rolls < 1) return `${label}: enter how many rolls (at least 1).`;
  if (rolls > free.rolls) return `${label}: only ${free.rolls} roll(s) are free.`;
  const rollsLeft = free.rolls - rolls, kgLeft = free.kg - take.kg;
  if (rollsLeft === 0 && kgLeft > KG_TOLERANCE) return `${label}: you take every roll, so take all ${kg2(free.kg)} kg.`;
  if (rollsLeft > 0 && kgLeft <= KG_TOLERANCE) return `${label}: you take all the kg, so take all ${free.rolls} rolls.`;
  return null;
}

/**
 * This part's share of the gate pass weight. The part that empties the line takes what is left, so the parts always
 * add back to the gate pass exactly and an earlier part is never recalculated.
 */
export function gateShare(gateKg: number | null, receivedKg: number, takeKg: number, prior: { kg: number; gateKg: number }): number | null {
  if (gateKg == null || !(receivedKg > 0)) return null;
  if (prior.kg + takeKg >= receivedKg - KG_TOLERANCE) return kg2(gateKg - prior.gateKg);
  return kg2(gateKg * (takeKg / receivedKg));
}

/** The next number in the same style: the last run of digits plus one, letters and spacing kept ("7817 E" to "7818 E"). */
export function nextLotNo(last: string | null | undefined, taken: (no: string) => boolean): string | null {
  const m = String(last ?? "").match(/^(.*?)(\d+)(\D*)$/);
  if (!m) return null;
  const [, head, digits, tail] = m;
  let n = BigInt(digits);
  for (let i = 0; i < 1000; i++) {
    n += BigInt(1);
    const next = `${head}${n.toString().padStart(digits.length, "0")}${tail}`;
    if (!taken(next)) return next;
  }
  return null;
}

// ── batches ──

export type PlanLine = {
  key: string;
  label: string;
  kg: number;
  rolls: number | null;
  /** Set for a line weighed roll by roll: its free rolls in roll order. Batches take whole rolls from the front. */
  weights?: number[] | null;
};
export type Share = { key: string; rolls: number | null; kg: number };
export type BatchPlan = { shares: Share[] };

const totalOf = (shares: Share[]) => kg2(shares.reduce((s, x) => s + x.kg, 0));

/**
 * The kg of each batch's share, from its roll count. A listed line adds up its rolls (in order); an unlisted one
 * is shared in proportion to rolls, the batch that takes the last roll absorbing the rounding.
 */
export function kgForRolls(line: PlanLine, counts: number[]): number[] {
  const rolls = line.rolls ?? 0;
  if (line.weights?.length) {
    let at = 0;
    return counts.map(c => kg2(line.weights!.slice(at, (at += c)).reduce((s, w) => s + w, 0)));
  }
  let usedRolls = 0, usedKg = 0;
  return counts.map(c => {
    if (!c || !rolls) return 0;
    usedRolls += c;
    const kg = usedRolls >= rolls ? kg2(line.kg - usedKg) : kg2(line.kg * (c / rolls));
    usedKg = kg2(usedKg + kg);
    return kg;
  });
}

function distribute(lines: PlanLine[], n: number, max: number | null): BatchPlan[] {
  const batches: BatchPlan[] = Array.from({ length: n }, () => ({ shares: [] }));
  const load = Array(n).fill(0) as number[];
  const bySize = [...lines].sort((a, b) => b.kg - a.kg);
  for (const line of bySize) {
    if (line.rolls == null) continue;
    const base = Math.floor(line.rolls / n);
    const counts = Array(n).fill(base) as number[];
    const per = line.kg / Math.max(line.rolls, 1);
    for (let extra = line.rolls - base * n; extra > 0; extra--) {
      const open = counts.map((_, i) => i).filter(i => counts[i] === base);
      const room = open.filter(i => max == null || load[i] + (base + 1) * per <= max + KG_TOLERANCE);
      const from = room.length ? room : open;
      // Fewer rolls than batches (one roll of tape): the earliest batch with room. Otherwise the lightest.
      const at = line.rolls < n ? from[0] : from.reduce((best, i) => (load[i] < load[best] ? i : best), from[0]);
      counts[at]++;
    }
    const kgs = kgForRolls(line, counts);
    counts.forEach((c, i) => {
      if (!c) return;
      batches[i].shares.push({ key: line.key, rolls: c, kg: kgs[i] });
      load[i] += kgs[i];
    });
  }
  for (const line of bySize) {
    if (line.rolls != null) continue;
    let used = 0;
    for (let i = 0; i < n; i++) {
      const kg = i === n - 1 ? kg2(line.kg - used) : kg2(line.kg / n);
      used = kg2(used + kg);
      if (kg > 0) { batches[i].shares.push({ key: line.key, rolls: null, kg }); load[i] += kg; }
    }
  }
  return batches;
}

/** The fewest batches that fit the largest load, each with its share of every line, whole rolls only. */
export function suggestBatches(lines: PlanLine[], limits: { max: number | null; min: number | null }): { batches: BatchPlan[]; warnings: string[] } {
  const usable = lines.filter(l => l.kg >= KG_TOLERANCE);
  if (!usable.length) return { batches: [], warnings: [] };
  const max = limits.max && limits.max > 0 ? limits.max : null;
  const total = kg2(usable.reduce((s, l) => s + l.kg, 0));
  const rolls = usable.reduce((s, l) => s + (l.rolls ?? 0), 0);
  let n = max ? Math.max(1, Math.ceil(total / max - 1e-9)) : 1;
  const most = rolls > 0 ? Math.max(rolls, n) : n;
  let batches = distribute(usable, n, max);
  while (max && n < most && batches.some(b => totalOf(b.shares) > max + KG_TOLERANCE)) batches = distribute(usable, ++n, max);
  batches = batches.filter(b => b.shares.length);
  const warnings: string[] = [];
  if (max && batches.some(b => totalOf(b.shares) > max + KG_TOLERANCE)) warnings.push(`A batch is over this machine's largest batch of ${max} kg: a roll cannot be cut.`);
  return { batches, warnings };
}

/** What is left of each line once these batch shares are taken. */
export function unbatched(lines: PlanLine[], batches: BatchPlan[]): Share[] {
  return lines.map(l => {
    const mine = batches.flatMap(b => b.shares).filter(s => s.key === l.key);
    return {
      key: l.key,
      rolls: l.rolls == null ? null : l.rolls - mine.reduce((s, x) => s + (x.rolls ?? 0), 0),
      kg: kg2(l.kg - mine.reduce((s, x) => s + x.kg, 0)),
    };
  });
}

/** Blocks saving: more than the lot holds, or rolls and kg that do not belong together. */
export function batchPlanError(lines: PlanLine[], batches: BatchPlan[]): string | null {
  if (!batches.length) return "Add at least one batch.";
  const byKey = new Map(lines.map(l => [l.key, l]));
  for (let i = 0; i < batches.length; i++) {
    const shares = batches[i].shares;
    if (!shares.length || totalOf(shares) < KG_TOLERANCE) return `Batch ${i + 1} is empty.`;
    for (const s of shares) {
      const line = byKey.get(s.key);
      if (!line) return `Batch ${i + 1}: that line is not in this dye lot.`;
      if (!Number.isFinite(s.kg) || s.kg < KG_TOLERANCE) return `Batch ${i + 1}, ${line.label}: enter the kg.`;
      if (line.rolls != null && !(Number.isInteger(s.rolls) && (s.rolls as number) > 0)) return `Batch ${i + 1}, ${line.label}: enter whole rolls.`;
    }
  }
  for (const left of unbatched(lines, batches)) {
    const line = byKey.get(left.key)!;
    if (left.kg < -KG_TOLERANCE) return `${line.label}: the batches take ${kg2(-left.kg)} kg more than the lot holds.`;
    if (left.rolls != null && left.rolls < 0) return `${line.label}: the batches take ${-left.rolls} more roll(s) than the lot holds.`;
    if (left.rolls === 0 && left.kg > KG_TOLERANCE) return `${line.label}: every roll is batched but ${left.kg} kg is not.`;
    if (left.rolls != null && left.rolls > 0 && left.kg <= KG_TOLERANCE) return `${line.label}: all the kg is batched but ${left.rolls} roll(s) are not.`;
  }
  return null;
}

/** Shade risks worth saying out loud. Never a block. */
export function shadeWarnings(lines: { key: string }[], batches: (BatchPlan & { machine?: string | null; ratio?: number | null })[]): string[] {
  if (batches.length < 2) return [];
  const out = [`This lot runs in ${batches.length} batches: check the colour across them.`];
  if (new Set(batches.map(b => b.machine).filter(Boolean)).size > 1) out.push("The batches use different machines.");
  if (new Set(batches.map(b => b.ratio).filter(v => v != null)).size > 1) out.push("The batches use different liquor ratios.");
  if (lines.length > 1 && batches.some(b => new Set(b.shares.map(s => s.key)).size < lines.length)) {
    out.push("Not every batch has every line (for example rib or tape run apart from the body).");
  }
  return out;
}

// ── status ──

export type LotBatch = {
  id: string; status: string; qty: number; rerunOfId: string | null; fromReturn: boolean;
  quality: "Passed" | "Failed" | "Hold" | "None";
  /** Quantity of this batch already handed back to the exporter. */
  delivered: number;
  /** The bath is empty and the lines are being finished. */
  drained?: boolean;
};
export type LotState = { label: string; tone: "plain" | "good" | "bad" | "done" };

const STAGES = ["Planned", "Dyeing", "Finishing", "Dyed", "Ready"] as const;
const stageOf = (b: LotBatch) => (b.status === "Planned" ? 0 : b.status === "Running" ? (b.drained ? 2 : 1) : b.quality === "Passed" ? 4 : 3);
/** The word for "has moved past this stage". */
const PAST = ["started", "drained", "finished", "passed", "passed"] as const;

/**
 * The lot's status, worked out: the least advanced part, with a count. A hold or failed check overrides it (unless
 * that batch is already being run again). Weight not yet in a batch counts as a planned part.
 */
export function lotState(input: { kg: number; batches: LotBatch[]; reworkWaiting: number }): LotState {
  const live = input.batches.filter(b => b.status !== "Cancelled");
  const first = live.filter(b => !b.rerunOfId && !b.fromReturn);
  const returns = live.filter(b => b.fromReturn);
  const batched = first.reduce((s, b) => s + b.qty, 0);
  const rerunOf = new Set(live.map(b => b.rerunOfId).filter(Boolean) as string[]);
  const unplanned = input.kg - batched > KG_TOLERANCE ? 1 : 0;

  const reworking = input.reworkWaiting > KG_TOLERANCE || returns.some(b => b.status !== "Done" || b.delivered < b.qty - KG_TOLERANCE);
  const prefix = reworking ? "Rework · " : "";

  const bad = live.filter(b => !rerunOf.has(b.id) && (b.quality === "Hold" || b.quality === "Failed"));
  if (bad.length) {
    const word = bad.some(b => b.quality === "Hold") ? "Held" : "Failed";
    return { label: `${prefix}${word} · ${bad.length} of ${live.length}`, tone: "bad" };
  }

  const delivered = live.reduce((s, b) => s + b.delivered, 0);
  if (!reworking && first.length && !unplanned && live.every(b => b.status === "Done") && delivered >= batched - KG_TOLERANCE) {
    return { label: "Delivered", tone: "done" };
  }
  if (!live.length) return { label: `${prefix}Planned`, tone: "plain" };

  // For a rework, what matters is where the returned goods are.
  const parts = reworking ? (returns.length ? returns.map(stageOf) : [0]) : live.map(stageOf);
  if (unplanned && !reworking) parts.push(0);
  const low = Math.min(...parts);
  const ahead = parts.filter(p => p > low).length;
  let label: string = STAGES[low];
  if (ahead) label += ` · ${ahead} of ${parts.length} ${PAST[low]}`;
  if (!reworking && delivered > KG_TOLERANCE) label += ` · ${kg2(delivered)} kg delivered`;
  return { label: `${prefix}${label}`, tone: low === 4 ? "good" : "plain" };
}
