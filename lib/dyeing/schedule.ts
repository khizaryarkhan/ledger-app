/**
 * Batch schedule rules (pure): how full each machine is on each day, and where planned batches go when a day
 * no longer holds them (a breakdown, or too much planned). Days are literal YYYY-MM-DD strings.
 *
 * Every day is treated as a working day. A machine with no hours per day set has no capacity figure: nothing
 * is called over-booked and nothing is pushed, because there is nothing to measure against.
 */

export type SchedMachine = { id: string; name: string; hoursPerDay: number | null; units: number; cycleHours: number | null };
export type SchedBatch = { id: string; batchNo: string | null; workCentreId: string; status: string; day: string | null; qty: number };
export type Stoppage = { workCentreId: string; start: number; end: number };
export type Move = { id: string; batchNo: string | null; from: string | null; to: string };

const DAY_MS = 86_400_000;
const EPS = 1e-6;
const round = (n: number) => Math.round(n * 100) / 100;

/** The UTC instant a calendar day starts for a viewer whose offset is `tz` minutes (Date#getTimezoneOffset). */
export function dayStart(day: string, tz: number): number {
  return Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) + tz * 60_000;
}

export function addDay(day: string, n: number): string {
  return new Date(dayStart(day, 0) + n * DAY_MS).toISOString().slice(0, 10);
}

/** Hours of one machine day lost to stoppages. An open-ended stoppage is passed in already closed at "now". */
export function downtimeHours(stops: Stoppage[], workCentreId: string, day: string, tz: number): number {
  const from = dayStart(day, tz), to = from + DAY_MS;
  const ms = stops.filter(s => s.workCentreId === workCentreId)
    .reduce((t, s) => t + Math.max(0, Math.min(s.end, to) - Math.max(s.start, from)), 0);
  return round(ms / 3_600_000);
}

export type Cell = {
  day: string; batches: string[]; bookedHours: number; downHours: number;
  availableHours: number | null; usedPct: number | null; over: boolean;
};

const holds = (b: SchedBatch) => b.status !== "Cancelled";

export function machineCells(m: SchedMachine, batches: SchedBatch[], stops: Stoppage[], days: string[], tz: number): Cell[] {
  return days.map(day => {
    const mine = batches.filter(b => b.workCentreId === m.id && b.day === day && holds(b));
    const bookedHours = round(mine.length * (m.cycleHours ?? 0));
    const downHours = downtimeHours(stops, m.id, day, tz);
    const availableHours = m.hoursPerDay == null ? null : round(Math.max(0, m.hoursPerDay * m.units - downHours));
    const over = availableHours != null && bookedHours > availableHours + EPS;
    const usedPct = availableHours ? Math.round((bookedHours / availableHours) * 100) : null;
    return { day, batches: mine.map(b => b.id), bookedHours, downHours, availableHours, usedPct, over };
  });
}

/** How far ahead a push may look for room. */
export const PUSH_HORIZON = 60;

/**
 * Re-plan one machine from `fromDay`: each day keeps what fits, the rest moves to the next day. Running and
 * finished batches never move and take their hours first. Planned batches dated before `fromDay` are treated as
 * waiting for `fromDay`. A batch longer than a whole day is placed on an otherwise empty working day, so it
 * cannot be pushed for ever. Returns only the batches whose day changes; nothing is written.
 */
export function pushForward(m: SchedMachine, batches: SchedBatch[], stops: Stoppage[], fromDay: string, tz: number): { moves: Move[]; unplaced: number } {
  const cycle = m.cycleHours ?? 0;
  if (m.hoursPerDay == null || cycle <= 0) return { moves: [], unplaced: 0 };
  const mine = batches.filter(b => b.workCentreId === m.id && holds(b) && b.day != null);
  const queue = mine.filter(b => b.status === "Planned")
    .sort((a, b) => a.day!.localeCompare(b.day!) || String(a.batchNo).localeCompare(String(b.batchNo)));
  const moves: Move[] = [];
  let next = 0;
  for (let i = 0; i < PUSH_HORIZON && next < queue.length; i++) {
    const day = addDay(fromDay, i);
    const fixed = mine.filter(b => b.status !== "Planned" && b.day === day).length * cycle;
    const full = m.hoursPerDay * m.units;
    const available = Math.max(0, full - downtimeHours(stops, m.id, day, tz));
    let used = fixed;
    // Only batches already due on or before this day may take a slot: pushing never pulls work earlier.
    while (next < queue.length && queue[next].day! <= day) {
      const tooLong = cycle > full + EPS && used === 0 && available >= full - EPS;
      if (used + cycle > available + EPS && !tooLong) break;
      used += cycle;
      const b = queue[next++];
      if (b.day !== day) moves.push({ id: b.id, batchNo: b.batchNo, from: b.day, to: day });
    }
  }
  return { moves, unplaced: queue.length - next };
}
