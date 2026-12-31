/**
 * Late before it's late (pure): when each open job will really be ready, why it will miss its date, and what would save it.
 *
 * The plan is played forward from today: what a day cannot hold moves on, a missed start counts from today, a stopped machine loses its
 * hours. Then the days this dye house needs after dyeing are added. A change is only suggested after it has been played too: it must
 * help this job and must not make another miss its date. Days are literal YYYY-MM-DD strings and every day is a working day, as on the
 * schedule. Nothing here writes; a person presses the button.
 */

import { addDay, dayStart, downtimeHours, PUSH_HORIZON, pushForward, type SchedBatch, type SchedMachine, type Stoppage } from "@/lib/dyeing/schedule";
import { needsCleanDown } from "@/lib/dyeing/preflight";

export type LateMachine = SchedMachine & {
  dyes: boolean; maxLoad: number | null; minLoad: number | null; depths: string[] | null; form: string | null; changeoverMinutes: number | null;
  /** Stopped now and nobody has said until when. */
  down?: boolean;
};
export type PartState = "planned" | "dyeing" | "finishing" | "check" | "held" | "failed" | "ready";
export type LatePart = {
  id: string; no: string | null; label: string; workCentreId: string; state: PartState; qty: number;
  plannedDay: string | null; dyeDay: string | null; doneDay: string | null; hasFormula: boolean; short: string[]; reportMissing: boolean;
};
export type LateJob = {
  key: string; kind: "lot" | "goods" | "order"; href: string; name: string; customer: string; shade: string; colour: string | null; depth: string | null; form: string | null;
  kg: number; due: string | null; labDipPending: boolean; undyedKg: number; parts: LatePart[];
};
/** Calendar days from dyeing to finished, and from finished to out of the door. */
export type Pace = { dyeToDone: number; doneToOut: number; basis: "set" | "measured" | "assumed"; batches: number };

export type Fix = {
  kind: "move" | "swap" | "do" | "tell"; text: string; moves: { id: string; day: string; workCentreId: string }[];
  /** The day it would be ready then; null when that cannot be said. */
  ready: string | null; saves: boolean; href?: string;
};
export type LateStatus = "late" | "will" | "tight" | "ok";
export type Forecast = Pick<LateJob, "key" | "kind" | "href" | "name" | "customer" | "shade" | "colour" | "depth" | "kg"> & {
  due: string; status: LateStatus; ready: string | null; daysOver: number; causes: string[]; fixes: Fix[];
};

const EPS = 1e-6, MAX_CHUNKS = 40, MAX_TRIES = 10;
const later = (a: string, b: string) => (a > b ? a : b);
const kg = (n: number) => `${Math.round(n * 100) / 100} kg`;
export const daysBetween = (from: string, to: string) => {
  const at = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10));
  return Math.round((at(to) - at(from)) / 86_400_000);
};

/** The next day, remembered: a big plant asks for the same few weeks millions of times. */
const following = new Map<string, string>();
function dayAfter(day: string): string {
  let next = following.get(day);
  if (!next) { if (following.size > 5000) following.clear(); following.set(day, next = addDay(day, 1)); }
  return next;
}

export const MIN_SAMPLE = 5;
const ASSUMED = { dyeToDone: 2, doneToOut: 1 };
const middle = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : Math.ceil((s[s.length / 2 - 1] + s[s.length / 2]) / 2); };

/** What was set wins; else what past batches took, the middle one, so one that got stuck does not speak for all; else a plain assumption. */
export function paceOf(set: number | null, past: { dyeToDone: number; doneToOut: number | null }[]): Pace {
  if (set != null) return { dyeToDone: set, doneToOut: 0, basis: "set", batches: past.length };
  const a = past.map(p => p.dyeToDone).filter(n => n >= 0), b = past.map(p => p.doneToOut).filter((n): n is number => n != null && n >= 0);
  if (a.length < MIN_SAMPLE || b.length < MIN_SAMPLE) return { ...ASSUMED, basis: "assumed", batches: Math.min(a.length, b.length) };
  return { dyeToDone: middle(a), doneToOut: middle(b), basis: "measured", batches: Math.min(a.length, b.length) };
}

// ── the plan, played forward ──

type Placed = { id: string; no: string | null; machine: string; day: string | null; planned: boolean; qty: number; depth: string | null };

const measured = (m: LateMachine) => m.hoursPerDay != null && (m.cycleHours ?? 0) > 0;

export class Plan {
  private readonly byDay = new Map<string, Placed[]>();
  private readonly byId = new Map<string, Placed>();
  /** `free` keeps the hours of a machine day once worked out; every replay of the same plant shares it. */
  constructor(readonly machines: LateMachine[], readonly stops: Stoppage[], readonly today: string, readonly tz: number, readonly placed: Placed[], private readonly free: Map<string, number>) {
    for (const p of placed) this.index(p);
  }
  private index(p: Placed) { const k = `${p.machine}|${p.day}`, at = this.byDay.get(k); if (at) at.push(p); else this.byDay.set(k, [p]); this.byId.set(p.id, p); }
  put(p: Placed) { this.placed.push(p); this.index(p); }

  /** `known` holds machines whose batches are the same as in a plan already played: only the others are worked out again. */
  static from(machines: LateMachine[], batches: LateInput["batches"], stops: Stoppage[], today: string, tz: number, free = new Map<string, number>(), known = new Map<string, Placed[]>()): Plan {
    const placed = machines.flatMap(m => known.get(m.id) ?? Plan.machineDays(m, batches, stops, today, tz));
    const plan = new Plan(machines, stops, today, tz, placed, free);
    // A batch with no day yet takes the first room on its own machine, after everything that has one.
    for (const b of batches.filter(x => x.status === "Planned" && !x.day)) {
      const m = machines.find(x => x.id === b.workCentreId);
      plan.put({ id: b.id, no: b.batchNo, machine: b.workCentreId, day: m ? plan.firstRoom(m, b.depth, today) : null, planned: true, qty: b.qty, depth: b.depth });
    }
    return plan;
  }

  /** One machine by itself: what a day cannot hold moves on to the next. */
  static machineDays(m: LateMachine, batches: LateInput["batches"], stops: Stoppage[], today: string, tz: number): Placed[] {
    const placed: Placed[] = [], mine = batches.filter(b => b.workCentreId === m.id && b.status !== "Cancelled");
    const put = (b: (typeof mine)[number], day: string | null, planned: boolean) => placed.push({ id: b.id, no: b.batchNo, machine: b.workCentreId, day, planned, qty: b.qty, depth: b.depth });
    for (const b of mine) {
      if (b.status === "Done" && b.day === today) put(b, today, false);
      // One still running takes the machine today, whenever it was started.
      if (b.status === "Running") put(b, today, false);
    }
    const planned = mine.filter(b => b.status === "Planned" && b.day);
    const busy = mine.filter(b => b.status !== "Planned").map(b => (b.status === "Running" ? { ...b, day: today } : b));
    const { moves, unplaced } = pushForward(m, [...planned, ...busy], stops, today, tz), to = new Map(moves.map(x => [x.id, x.to]));
    const order = [...planned].sort((a, b) => a.day!.localeCompare(b.day!) || String(a.batchNo).localeCompare(String(b.batchNo)));
    const lost = new Set(unplaced ? order.slice(-unplaced).map(b => b.id) : []);
    for (const b of order) put(b, lost.has(b.id) ? null : later(to.get(b.id) ?? b.day!, today), true);
    return placed;
  }

  without(ids: string[]) { return new Plan(this.machines, this.stops, this.today, this.tz, this.placed.filter(p => !ids.includes(p.id)), this.free); }
  dayOf(id: string) { return this.byId.get(id)?.day ?? null; }

  private hasRoom(m: LateMachine, depth: string | null, day: string): boolean {
    // With no hours set there is nothing to measure against, so nothing is called full: the same rule as the schedule.
    if (!measured(m)) return true;
    const cycle = m.cycleHours!, key = `${m.id}|${day}`, there = this.byDay.get(key) ?? [], full = m.hoursPerDay! * m.units;
    if (!this.free.has(key)) this.free.set(key, Math.max(0, full - downtimeHours(this.stops, m.id, day, this.tz)));
    const available = this.free.get(key)!;
    const clean = there.some(p => needsCleanDown(p.depth, depth)) ? (m.changeoverMinutes ?? 0) / 60 : 0;
    // A batch longer than a whole day is given an empty one, as the schedule does.
    if (cycle > full + EPS) return !there.length && available >= full - EPS;
    return there.length * cycle + clean + cycle <= available + EPS;
  }
  /** The first day this machine can take one more batch, up to the horizon. */
  firstRoom(m: LateMachine, depth: string | null, from: string, to?: string): string | null {
    let day = from;
    for (let i = 0; i < PUSH_HORIZON; i++, day = dayAfter(day)) { if (to && day > to) return null; if (this.hasRoom(m, depth, day)) return day; }
    return null;
  }
}

/** Whether a machine may take this batch at all. A limit that is not set is not a limit. */
export function takes(m: LateMachine, b: { qty: number; depth: string | null; form: string | null }): boolean {
  return m.dyes && (m.maxLoad == null || b.qty <= m.maxLoad + EPS) && (m.minLoad == null || b.qty >= m.minLoad - EPS)
    && (!m.depths?.length || !b.depth || m.depths.includes(b.depth)) && (!m.form || m.form === "both" || !b.form || m.form === b.form);
}

/** Put goods with no batch yet where they fit soonest. Returns the day the last of them is dyed, or null when nothing takes them. */
function placeLoose(plan: Plan, job: LateJob, amount: number, from: string): string | null {
  let left = amount, last: string | null = from;
  for (let n = 0; left > 0.01 && n < MAX_CHUNKS; n++) {
    // The rest of a job may be smaller than a machine likes; better a small batch than none.
    const able = plan.machines.filter(m => takes({ ...m, minLoad: null }, { qty: Math.min(left, m.maxLoad ?? left), depth: job.depth, form: job.form }));
    // A machine with no hours always looks free, so it is only counted on when no other can take the goods.
    const spots = (able.some(measured) ? able.filter(measured) : able).flatMap(m => {
      const qty = Math.min(left, m.maxLoad ?? left), day = plan.firstRoom(m, job.depth, from);
      return day ? [{ m, qty, day }] : [];
    }).sort((a, b) => a.day.localeCompare(b.day) || b.qty - a.qty || a.m.name.localeCompare(b.m.name));
    if (!spots.length) return null;
    const s = spots[0];
    plan.put({ id: `new:${job.key}:${n}`, no: null, machine: s.m.id, day: s.day, planned: false, qty: s.qty, depth: job.depth });
    last = later(last!, s.day); left -= s.qty;
  }
  return left > 0.01 ? null : last;
}

// ── one job ──

type Ready = { day: string | null; part: LatePart | null; why: "part" | "undyed" | "redye" };

function readyDays(plan: Plan, job: LateJob, pace: Pace): Ready[] {
  const { today } = plan, after = (dyed: string) => addDay(dyed, pace.dyeToDone + pace.doneToOut);
  // Dyeing cannot start before the customer has answered, and they have not answered today.
  const from = job.labDipPending ? addDay(today, 1) : today;
  const out: Ready[] = job.parts.map(p => {
    if (p.state === "planned") { const d = plan.dayOf(p.id); return { day: d && after(later(d, from)), part: p, why: "part" as const }; }
    // Held with the goods still in the bath or on the finishing floor: the rest of the way is still to go once somebody decides.
    if (p.state === "dyeing" || p.state === "finishing" || (p.state === "held" && !p.doneDay)) return { day: addDay(later(addDay(p.dyeDay ?? today, pace.dyeToDone), today), pace.doneToOut), part: p, why: "part" as const };
    if (p.state === "failed") { const d = placeLoose(plan, { ...job, key: `${job.key}:${p.id}` }, p.qty, today); return { day: d && after(d), part: p, why: "redye" as const }; }
    return { day: later(addDay(p.doneDay ?? today, pace.doneToOut), today), part: p, why: "part" as const };
  });
  if (job.undyedKg > 0.01) { const d = placeLoose(plan, job, job.undyedKg, from); out.push({ day: d && after(d), part: null, why: "undyed" }); }
  return out;
}
const lastOf = (rs: Ready[]) => (rs.some(r => !r.day) ? null : rs.map(r => r.day!).sort().pop() ?? null);

export type LateInput = { machines: LateMachine[]; batches: (SchedBatch & { depth: string | null })[]; stops: Stoppage[]; jobs: LateJob[]; pace: Pace; today: string; tz: number; say: (day: string) => string };

export function forecast(f: LateInput): { jobs: Forecast[]; noDate: number; noHours: boolean } {
  const { today, pace, say } = f, dated = f.jobs.filter(j => j.due);
  const stops = f.stops.filter(s => s.end > dayStart(today, f.tz)), free = new Map<string, number>();
  const named = (id: string) => f.machines.find(m => m.id === id)?.name ?? "the machine";
  const home = new Map(f.batches.map(b => [b.id, b.workCentreId]));
  const jobOf = new Map(f.jobs.flatMap(j => j.parts.map(p => [p.id, j] as const)));
  const pressing = [...dated].sort((a, b) => a.due!.localeCompare(b.due!) || a.key.localeCompare(b.key));
  // Goods not planned yet take what room is left, the most pressing first. Fabric that is not here takes none.
  // Jobs that only wait for batches already on a machine take no room of their own, so they can be read off first.
  const settled = (j: LateJob) => j.kind !== "order" && j.undyedKg <= 0.01 && !j.parts.some(p => p.state === "failed");
  const first = pressing.filter(settled), then = pressing.filter(j => !settled(j));
  const base = new Map(f.machines.map(m => [m.id, Plan.machineDays(m, f.batches, stops, today, f.tz)]));
  /** `stop` looks at the settled jobs alone and may end a replay before the slow part. */
  const play = (batches: LateInput["batches"], known: Map<string, Placed[]>, stop?: (days: Map<string, Ready[]>) => boolean) => {
    const p = Plan.from(f.machines, batches, stops, today, f.tz, free, known), days = new Map<string, Ready[]>();
    for (const j of first) days.set(j.key, readyDays(p, j, pace));
    if (stop?.(days)) return null;
    for (const j of then) days.set(j.key, readyDays(j.kind === "order" ? p.without([]) : p, j, pace));
    return { plan: p, days };
  };
  const { plan, days: ready } = play(f.batches, base)!;

  const latestDye = (due: string) => addDay(due, -(pace.dyeToDone + pace.doneToOut));
  const statusOf = (due: string, day: string | null): LateStatus => (today > due ? "late" : !day || day > due ? "will" : day === due ? "tight" : "ok");

  function causesOf(j: LateJob, rs: Ready[], day: string | null): string[] {
    const out: string[] = [], worst = rs.filter(r => !r.day || r.day === day);
    if (j.kind === "order") out.push(`${kg(j.undyedKg)} of fabric has not arrived${day === j.due && today <= j.due! ? "; it has to come today" : ""}.`);
    if (j.labDipPending) out.push("The customer has not approved the lab dip.");
    for (const r of worst) {
      const p = r.part, what = p ? p.no ?? p.label : "";
      if (r.why === "undyed" && j.kind !== "order") out.push(`${kg(j.undyedKg)} has no machine yet${r.day ? "" : ", and none has room for it"}.`);
      else if (r.why === "redye") out.push(`${what} failed its check and has to be dyed again.`);
      else if (p?.state === "planned") {
        const real = plan.dayOf(p.id), m = named(p.workCentreId);
        if (!f.machines.some(x => x.id === p.workCentreId)) out.push(`${what} is planned on a machine that is switched off.`);
        else if (!real) out.push(`${m} has no room for ${what}.`);
        else if (!p.plannedDay) out.push(`${what} has no day yet; ${m} is free on ${say(real)}.`);
        else if (p.plannedDay < today) out.push(`${what} was planned for ${say(p.plannedDay)} and has not started.`);
        else if (real > p.plannedDay) out.push(stops.some(s => s.workCentreId === p.workCentreId && downtimeHours([s], s.workCentreId, p.plannedDay!, f.tz) > 0)
          ? `${m} is stopped, which pushes ${what} to ${say(real)}.` : `${m} has too much planned, which pushes ${what} from ${say(p.plannedDay)} to ${say(real)}.`);
        else out.push(`${what} is planned for ${say(p.plannedDay)}, and ${pace.dyeToDone + pace.doneToOut} days are needed after dyeing.`);
        if (f.machines.find(x => x.id === p.workCentreId)?.down) out.push(`Nobody has said when ${m} runs again, so it is counted as stopped until the end of ${say(addDay(today, 1))}.`);
      } else if (p?.state === "dyeing") out.push(`${what} is still in the bath.`);
      else if (p?.state === "finishing") out.push(`${what} is still being finished.`);
      else if (p?.state === "held") out.push(`${what} is on hold until someone decides.`);
      else if (p?.state === "check") out.push(p.reportMissing ? `${what} waits for its testing report.` : `${what} is finished and not checked.`);
      else if (p?.state === "ready") out.push(`${what} is ready and not delivered.`);
    }
    const short = [...new Set(j.parts.flatMap(p => p.short))], bare = j.parts.filter(p => p.state === "planned" && !p.hasFormula);
    if (short.length) out.push(`Not enough ${short.join(", ")} in stock.`);
    if (bare.length) out.push(`No formula chosen for ${bare.map(p => p.no ?? p.label).join(", ")}.`);
    return [...new Set(out)];
  }

  /**
   * Write these moves into the plan as it is kept, and play everything again: exactly what pressing the button does. Gives the day this
   * job would be ready, or null when it does not help or when any other job would then miss its date, or miss it by more.
   */
  function tried(j: LateJob, moves: Fix["moves"]): string | null {
    const to = new Map(moves.map(m => [m.id, m]));
    const touched = new Set(moves.flatMap(m => [m.workCentreId, home.get(m.id)!]));
    const before = lastOf(ready.get(j.key)!), helps = (d: string | null) => !!d && !(before && d >= before);
    const harmed = (days: Map<string, Ready[]>, of: LateJob[]) => of.some(o => {
      if (o === j) return false;
      const was = lastOf(ready.get(o.key)!), now = lastOf(days.get(o.key)!);
      return was != null && (now == null || (now > o.due! && now > was));
    });
    const next = play(f.batches.map(b => { const m = to.get(b.id); return m ? { ...b, day: m.day, workCentreId: m.workCentreId } : b; }), new Map([...base].filter(([id]) => !touched.has(id))),
      days => harmed(days, first) || (settled(j) && !helps(lastOf(days.get(j.key)!))));
    if (!next) return null;
    const day = lastOf(next.days.get(j.key)!);
    return !helps(day) || harmed(next.days, then) ? null : day;
  }

  function fixesOf(j: LateJob, rs: Ready[], day: string | null, status: LateStatus): Fix[] {
    const due = j.due!, fixes: Fix[] = [], goal = latestDye(due), from = j.labDipPending ? addDay(today, 1) : today;
    const doIt = (text: string, saves: boolean, to: string | null, href = j.href) => fixes.push({ kind: "do", text, moves: [], ready: to, saves, href });
    if (j.kind === "order") {
      // The best case, fabric arriving today, already misses: there is no "by when" that would help.
      if (status !== "tight") fixes.push({ kind: "tell", text: day ? `Even if the fabric came today it could be ready on ${say(day)}. Agree a new date.` : "No machine has room for it. Agree a new date once there is a plan.", moves: [], ready: day, saves: false, href: j.href });
      return fixes;
    }
    if (j.labDipPending) doIt(goal > today ? `Get the customer's answer on the lab dip by ${say(goal)}.` : "Get the customer's answer on the lab dip today.", false, null);

    // What is still planned and comes too late: look for room for all of it, on its own machine first.
    const slow = rs.filter(r => r.why === "part" && r.part!.state === "planned" && (!r.day || r.day > due)).map(r => r.part!);
    type Spot = { p: LatePart; m: LateMachine; day: string };
    const spotsFor = (trial: Plan, p: LatePart): Spot[] => {
      const now = plan.dayOf(p.id), own = (s: Spot) => Number(s.m.id === p.workCentreId);
      // Never onto a stopped machine, nor onto one whose hours nobody has set: neither can be promised.
      return f.machines.filter(m => !m.down && (m.id === p.workCentreId || (measured(m) && takes(m, { qty: p.qty, depth: j.depth, form: j.form }))))
        .flatMap(m => { const d = trial.firstRoom(m, j.depth, from); return d && !(now && d >= now) ? [{ p, m, day: d }] : []; })
        // In time on its own machine is the smallest change; otherwise simply the soonest.
        .sort((a, b) => Number(b.day <= goal) * own(b) - Number(a.day <= goal) * own(a) || a.day.localeCompare(b.day) || own(b) - own(a) || a.m.name.localeCompare(b.m.name));
    };
    const saving = (d: string | null) => !!d && today <= due && d <= due;
    if (slow.length) {
      const trial = plan.without(slow.map(p => p.id));
      let sets: Spot[][];
      if (slow.length === 1) sets = spotsFor(trial, slow[0]).slice(0, MAX_TRIES).map(s => [s]);
      else {
        const all: Spot[] = [];
        for (const p of [...slow].sort((a, b) => b.qty - a.qty)) {
          const s = spotsFor(trial, p)[0];
          if (!s) continue;
          all.push(s);
          trial.put({ id: p.id, no: p.no, machine: s.m.id, day: s.day, planned: true, qty: p.qty, depth: j.depth });
        }
        sets = all.length ? [all] : [];
      }
      let best: { set: Spot[]; day: string } | null = null;
      for (const set of sets) {
        const d = tried(j, set.map(x => ({ id: x.p.id, day: x.day, workCentreId: x.m.id })));
        if (d && (!best || d < best.day)) best = { set, day: d };
        if (saving(d)) break;
      }
      if (best) fixes.push({
        kind: "move", saves: saving(best.day), ready: best.day, moves: best.set.map(x => ({ id: x.p.id, day: x.day, workCentreId: x.m.id })),
        text: `Dye ${best.set.map(x => `${x.p.no ?? x.p.label} on ${say(x.day)}${x.m.id === x.p.workCentreId ? "" : ` on ${x.m.name}`}`).join(", and ")}.`,
      });
      // No room, but somebody else may have time to spare: change places with one batch.
      const p = slow[0], here = plan.dayOf(p.id), own = f.machines.find(m => m.id === p.workCentreId);
      if (!fixes.some(x => x.saves) && slow.length === 1 && goal >= from && here && own && !own.down) {
        const options = plan.placed.filter(o => o.planned && o.id !== p.id && o.day && o.day >= from && o.day <= goal && jobOf.has(o.id) && jobOf.get(o.id) !== j).flatMap(o => {
          const other = jobOf.get(o.id)!, m = f.machines.find(x => x.id === o.machine)!;
          if (m !== own && (m.down || !measured(m) || !measured(own) || !takes(m, { qty: p.qty, depth: j.depth, form: j.form }) || !takes(own, { qty: o.qty, depth: other.depth, form: other.form }))) return [];
          return [{ o, m, other }];
        }).sort((a, b) => (b.other.due ?? "9999").localeCompare(a.other.due ?? "9999") || a.o.day!.localeCompare(b.o.day!)).slice(0, MAX_TRIES);
        for (const { o, m, other } of options) {
          const moves = [{ id: p.id, day: o.day!, workCentreId: m.id }, { id: o.id, day: here, workCentreId: own.id }], d = tried(j, moves);
          if (!saving(d)) continue;
          fixes.push({
            kind: "swap", saves: true, ready: d, moves,
            text: `Change places with ${o.no ?? "another batch"} (${other.customer}${other.due ? `, due ${say(other.due)}` : ", no date"}): dye ${p.no ?? p.label} on ${say(o.day!)}${m === own ? "" : ` on ${m.name}`} and ${o.no ?? "that one"} on ${say(here)}.`,
          });
          break;
        }
      }
    }
    const here = (s: PartState) => rs.filter(r => r.part?.state === s && r.day && (r.day > due || today > due)).map(r => r.part!);
    const rest = (ps: LatePart[]) => { const o = rs.filter(r => !ps.includes(r.part!)); return !o.length ? today : lastOf(o); };
    const readyNow = here("ready"), check = here("check"), held = here("held");
    if (readyNow.length) { const r = rest(readyNow); doIt(`Deliver ${readyNow.map(p => p.no ?? p.label).join(", ")} today.`, today <= due && !!r && r <= due, r); }
    if (check.length) doIt(check.some(p => p.reportMissing) ? "Record the testing report today, then deliver." : "Check it today, then deliver.", today <= due && (rest(check) ?? "9999") <= due, rest(check));
    if (held.length) doIt(`Decide on ${held.map(p => p.no ?? p.label).join(", ")} today.`, false, null);
    if (!fixes.some(x => x.saves) && status !== "tight") fixes.push({ kind: "tell", text: day ? `Agree a new date with the customer: ${say(fixes.filter(x => x.ready).map(x => x.ready!).concat(day).sort()[0])} is the earliest we can see.` : "Agree a new date with the customer once there is a plan.", moves: [], ready: day, saves: false, href: j.href });
    return fixes;
  }

  const rank: Record<LateStatus, number> = { will: 0, late: 1, tight: 2, ok: 3 };
  const jobs = dated.map((j): Forecast => {
    const rs = ready.get(j.key)!, day = lastOf(rs), status = statusOf(j.due!, day);
    const bad = status === "will" || status === "late";
    return {
      key: j.key, kind: j.kind, href: j.href, name: j.name, customer: j.customer, shade: j.shade, colour: j.colour, depth: j.depth, kg: j.kg, due: j.due!, status, ready: day,
      daysOver: day && day > j.due! ? daysBetween(j.due!, day) : 0, causes: status === "ok" ? [] : causesOf(j, rs, day), fixes: bad || status === "tight" ? fixesOf(j, rs, day, status) : [],
    };
  }).sort((a, b) => rank[a.status] - rank[b.status] || a.due.localeCompare(b.due) || a.name.localeCompare(b.name));
  return { jobs, noDate: f.jobs.length - dated.length, noHours: !f.machines.some(m => m.dyes && measured(m)) };
}

/** The first line of the morning message. */
export function headline(jobs: Pick<Forecast, "status">[]): string {
  const n = (s: LateStatus) => jobs.filter(j => j.status === s).length, will = n("will"), late = n("late"), tight = n("tight");
  const many = (c: number, one: string, more: string) => `${c} ${c === 1 ? one : more}`;
  const parts = [will && many(will, "job will miss its date", "jobs will miss their date"), late && many(late, "is late already", "are late already")].filter(Boolean);
  if (parts.length) return parts.join(", ");
  if (tight) return `${many(tight, "job has", "jobs have")} no day to spare`;
  return jobs.length ? `All ${jobs.length} open jobs are on time` : "No open jobs with a date";
}
