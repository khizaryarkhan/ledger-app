import { describe, expect, it } from "vitest";
import { forecast, headline, paceOf, takes, type LateInput, type LateJob, type LateMachine, type LatePart } from "@/lib/dyeing/late";
import type { SchedBatch } from "@/lib/dyeing/schedule";

const T = "2027-01-04", d = (n: number) => `2027-01-${String(n).padStart(2, "0")}`;
const machine = (id: string, p: Partial<LateMachine> = {}): LateMachine => ({ id, name: `Winch ${id}`, hoursPerDay: 16, units: 1, cycleHours: 8, dyes: true, maxLoad: 500, minLoad: null, depths: null, form: null, changeoverMinutes: null, ...p });
type B = SchedBatch & { depth: string | null };
const batch = (id: string, day: string | null, p: Partial<B> = {}): B => ({ id, batchNo: `PB-${id}`, workCentreId: "1", status: "Planned", day, qty: 300, depth: "dark", ...p });
const part = (id: string, p: Partial<LatePart> = {}): LatePart => ({ id, no: `PB-${id}`, label: "Batch 1", workCentreId: "1", state: "planned", qty: 300, plannedDay: null, dyeDay: null, doneDay: null, hasFormula: true, short: [], reportMissing: false, ...p });
const job = (key: string, due: string | null, parts: LatePart[], p: Partial<LateJob> = {}): LateJob => ({ key, kind: "lot", href: "/x", name: key, customer: `Customer ${key}`, shade: "Navy", colour: "navy", depth: "dark", form: null, kg: 300, due, labDipPending: false, undyedKg: 0, parts, ...p });
/** Two days to finish, one to deliver: three days after dyeing. */
const run = (p: Partial<LateInput>) => forecast({ machines: [machine("1")], batches: [], stops: [], jobs: [], pace: { dyeToDone: 2, doneToOut: 1, basis: "measured", batches: 9 }, today: T, tz: 0, say: x => x, ...p });
/** A job whose one batch is planned for `day`. */
const planned = (id: string, day: string, due: string, wc = "1", p: Partial<LateJob> = {}): { b: B; j: LateJob } => ({ b: batch(id, day, { workCentreId: wc }), j: job(id, due, [part(id, { plannedDay: day, workCentreId: wc })], p) });

describe("when a job will really be ready", () => {
  it("is the dyeing day plus the days needed after it", () => {
    const a = planned("a", d(6), d(9)), r = run({ batches: [a.b], jobs: [a.j] }).jobs[0];
    expect([r.ready, r.status]).toEqual([d(9), "tight"]);
  });
  it("counts a missed start from today", () => {
    const a = planned("a", d(1), d(6)), r = run({ batches: [a.b], jobs: [a.j] }).jobs[0];
    expect([r.ready, r.status, r.daysOver]).toEqual([d(7), "will", 1]);
    expect(r.causes[0]).toMatch(/planned for 2027-01-01 and has not started/);
  });
  it("moves on what a day cannot hold, and says which machine", () => {
    const xs = ["a", "b", "c"].map(x => planned(x, d(5), d(8))), r = run({ batches: xs.map(x => x.b), jobs: xs.map(x => x.j) }).jobs;
    expect(r.map(x => `${x.name}:${x.ready}`)).toEqual([`c:${d(9)}`, `a:${d(8)}`, `b:${d(8)}`]);
    expect(r[0].causes[0]).toMatch(/Winch 1 has too much planned, which pushes PB-c from 2027-01-05 to 2027-01-06/);
  });
  it("feels a stopped machine", () => {
    const a = planned("a", d(4), d(7)), start = Date.UTC(2027, 0, 4), r = run({ batches: [a.b], jobs: [a.j], stops: [{ workCentreId: "1", start, end: start + 86_400_000 }] }).jobs[0];
    expect(r.ready).toBe(d(8));
    expect(r.causes[0]).toMatch(/Winch 1 is stopped/);
  });
  it("finds room for goods with no machine, the most pressing first", () => {
    const loose = (k: string, due: string) => job(k, due, [], { kind: "goods", undyedKg: 1000 });
    const r = run({ jobs: [loose("later", d(20)), loose("sooner", d(10))] }).jobs;
    expect(r.map(x => `${x.name}:${x.ready}`)).toEqual([`sooner:${d(7)}`, `later:${d(8)}`]);
  });
  it("does not start before the lab dip is answered", () => {
    const a = planned("a", d(4), d(7), "1", { labDipPending: true }), r = run({ batches: [a.b], jobs: [a.j] }).jobs[0];
    expect(r.ready).toBe(d(8));
    expect(r.fixes[0].text).toMatch(/answer on the lab dip today/);
  });
  it("follows goods that are past the bath", () => {
    const at = (p: Partial<LatePart>) => run({ jobs: [job("a", d(5), [part("a", p)])] }).jobs[0].ready;
    expect(at({ state: "finishing", dyeDay: d(3) })).toBe(d(6));
    expect(at({ state: "finishing", dyeDay: "2026-12-20" })).toBe(d(5));   // overdue in finishing: not in the past
    expect(at({ state: "ready", doneDay: d(4) })).toBe(d(5));
  });
  it("dyes a failed batch again", () => {
    const r = run({ jobs: [job("a", d(6), [part("a", { state: "failed", doneDay: d(3) })])] }).jobs[0];
    expect([r.ready, r.causes[0]]).toEqual([d(7), "PB-a failed its check and has to be dyed again."]);
  });
  it("goes on after a batch held in the bath, and says it is held", () => {
    const r = run({ jobs: [job("a", d(5), [part("a", { state: "held", dyeDay: T })])] }).jobs[0];
    expect([r.ready, r.causes[0]]).toEqual([d(7), "PB-a is on hold until someone decides."]);
  });
  it("counts every day as free on machines with no hours, instead of none", () => {
    const m = [machine("1", { hoursPerDay: null })], undated = { b: batch("u", null), j: job("u", d(9), [part("u")]) };
    const r = run({ machines: m, batches: [undated.b], jobs: [undated.j, job("g", d(9), [], { kind: "goods", undyedKg: 900 })] }).jobs;
    expect(r.map(x => x.ready)).toEqual([d(7), d(7)]);
  });
  it("only counts on a machine with no hours when no other can take the goods", () => {
    const full = [batch("x", d(4)), batch("y", d(4))];
    expect(run({ machines: [machine("1"), machine("2", { cycleHours: null })], batches: full, jobs: [job("g", d(9), [], { kind: "goods", undyedKg: 300 })] }).jobs[0].ready).toBe(d(8));
  });
  it("says when the machine it is planned on is switched off", () => {
    const a = planned("a", d(4), d(9), "gone"), r = run({ batches: [a.b], jobs: [a.j] }).jobs[0];
    expect(r.causes[0]).toBe("PB-a is planned on a machine that is switched off.");
    expect(r.fixes[0]).toMatchObject({ saves: true, moves: [{ workCentreId: "1" }] });
  });
  it("leaves out a job with no date, and says so when machines have no hours", () => {
    const r = run({ machines: [machine("1", { hoursPerDay: null })], jobs: [job("a", null, [])] });
    expect([r.jobs.length, r.noDate, r.noHours]).toEqual([0, 1, true]);
  });
});

describe("what would save it", () => {
  it("prefers an earlier day on its own machine", () => {
    const a = planned("a", d(8), d(9)), r = run({ machines: [machine("1"), machine("2")], batches: [a.b], jobs: [a.j] }).jobs[0];
    expect(r.fixes[0]).toMatchObject({ kind: "move", saves: true, ready: d(7), moves: [{ id: "a", day: d(4), workCentreId: "1" }] });
  });
  it("goes to another machine when its own is full", () => {
    const full = [4, 5, 6].flatMap(n => [batch(`x${n}`, d(n)), batch(`y${n}`, d(n))]), a = planned("a", d(8), d(9));
    const r = run({ machines: [machine("1"), machine("2")], batches: [...full, a.b], jobs: [a.j] }).jobs[0];
    expect(r.fixes[0]).toMatchObject({ kind: "move", saves: true, moves: [{ id: "a", day: d(4), workCentreId: "2" }] });
    expect(r.fixes[0].text).toBe("Dye PB-a on 2027-01-04 on Winch 2.");
  });
  it("never to a machine that cannot take it", () => {
    const b = { qty: 300, depth: "dark", form: "tube" };
    expect(takes(machine("2"), b)).toBe(true);
    for (const p of [{ maxLoad: 200 }, { minLoad: 400 }, { depths: ["light"] }, { form: "open" }, { dyes: false }]) expect(takes(machine("2", p), b), JSON.stringify(p)).toBe(false);
  });
  /** Winch 1 is full until the 8th; its batch y4 belongs to a job with time to spare. */
  const crowded = (spare: string) => {
    const a = planned("a", d(8), d(9)), other = planned("y4", d(4), spare), full = [batch("x4", d(4)), batch("x5", d(5)), batch("y5", d(5)), batch("x6", d(6)), batch("y6", d(6))];
    return run({ batches: [...full, other.b, a.b], jobs: [a.j, other.j] }).jobs.find(x => x.name === "a")!;
  };
  it("changes places with a batch that has time to spare", () => {
    const r = crowded(d(20));
    expect(r.fixes.find(x => x.kind === "swap")).toMatchObject({ saves: true, moves: [{ id: "a", day: d(4) }, { id: "y4", day: d(8) }] });
  });
  it("never onto a stopped machine nobody has given an end, nor one with no hours", () => {
    const a = planned("a", d(8), d(9)), full = [4, 5, 6].flatMap(n => [batch(`x${n}`, d(n)), batch(`y${n}`, d(n))]);
    for (const p of [{ down: true }, { hoursPerDay: null }]) expect(run({ machines: [machine("1"), machine("2", p)], batches: [...full, a.b], jobs: [a.j] }).jobs[0].fixes.some(x => x.moves.some(m => m.workCentreId === "2")), JSON.stringify(p)).toBe(false);
  });
  it("sees that others kept for the same day go first once it is written down", () => {
    // One batch a day; all three are kept for the 4th, so they are really dyed on the 4th, 5th and 6th.
    const one = [machine("1", { hoursPerDay: 8 })], [a, p, q] = [planned("1", d(4), d(8)), planned("2", d(4), d(7)), planned("3", d(4), d(20))];
    const r = run({ machines: one, batches: [a.b, p.b, q.b], jobs: [a.j, p.j, q.j] }).jobs.find(x => x.name === "2")!;
    expect(r.status).toBe("will");
    expect(r.fixes.some(x => x.moves.some(m => m.id === "1"))).toBe(false);   // changing places would push batch 1 behind batch 3, to the 6th
  });
  it("never by making the other job late", () => {
    const r = crowded(d(10));
    expect(r.fixes.some(x => x.kind === "swap")).toBe(false);
    expect(r.fixes.at(-1)!.kind).toBe("tell");
  });
  it("says so when a change helps but does not save it", () => {
    const a = planned("a", d(8), d(6)), r = run({ batches: [a.b], jobs: [a.j] }).jobs[0];
    expect(r.fixes.map(x => `${x.kind}:${x.saves}`)).toEqual(["move:false", "tell:false"]);
    expect(r.fixes[1].text).toMatch(/2027-01-07 is the earliest/);
  });
  it("leaves room for the clean-down when a light shade follows a dark one", () => {
    const m = [machine("1", { changeoverMinutes: 60 })], full = batch("x", d(4)), a = planned("a", d(8), d(10));
    a.b.depth = "light"; a.j.depth = "light";
    expect(run({ machines: m, batches: [full, a.b], jobs: [a.j] }).jobs[0].fixes[0].moves[0].day).toBe(d(5));
  });
  it("every change it calls a rescue holds when it is really made", () => {
    // Many small plants, drawn by a fixed rule so a failure can be repeated.
    let seed = 7; const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    let rescues = 0, swaps = 0;
    for (let round = 0; round < 300; round++) {
      // Every third plant is crowded: one machine that takes one batch a day, so only changing places can help.
      const crowded = round % 3 === 0;
      const machines = crowded ? [machine("1", { hoursPerDay: 8 })] : [machine("1", { units: 1 + next(2) }), machine("2", { cycleHours: 6 + next(8) }), machine("3", { maxLoad: 250 })];
      const all = Array.from({ length: 6 + next(8) }, (_, i) => planned(`p${i}`, d(4 + next(round % 2 ? 8 : 3)), d(6 + next(14)), crowded ? "1" : String(1 + next(2))));
      const input = { machines, batches: all.map(x => x.b), jobs: [...all.map(x => x.j), job("loose", d(8 + next(8)), [], { kind: "goods", undyedKg: 200 * next(4) + 100 })] }, first = run(input).jobs;
      for (const f of first) for (const fix of f.fixes.filter(x => x.saves && x.moves.length)) {
        rescues++; if (fix.kind === "swap") swaps++;
        const move = (id: string) => fix.moves.find(m => m.id === id);
        const after = run({
          machines, batches: input.batches.map(b => { const m = move(b.id); return m ? { ...b, day: m.day, workCentreId: m.workCentreId } : b; }),
          jobs: input.jobs.map(j => ({ ...j, parts: j.parts.map(p => { const m = move(p.id); return m ? { ...p, plannedDay: m.day, workCentreId: m.workCentreId } : p; }) })),
        }).jobs;
        const here = after.find(x => x.key === f.key)!;
        expect(["ok", "tight"], `round ${round}: ${fix.text}`).toContain(here.status);
        expect(here.ready, `round ${round}: ${fix.text}`).toBe(fix.ready);
        for (const o of first.filter(x => x.key !== f.key && (x.status === "ok" || x.status === "tight"))) expect(["ok", "tight"], `round ${round}: ${fix.text} made ${o.name} late`).toContain(after.find(x => x.key === o.key)!.status);
      }
    }
    expect(rescues).toBeGreaterThan(50);
    expect(swaps).toBeGreaterThan(5);
  });
});

it("answers for a big plant in a few seconds", () => {
  let seed = 3; const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const machines = Array.from({ length: 15 }, (_, i) => machine(String(i), { hoursPerDay: 24, changeoverMinutes: 30 }));
  const all = Array.from({ length: 400 }, (_, i) => planned(`p${i}`, d(4 + next(9)), d(7 + next(14)), String(next(15))));
  const loose = Array.from({ length: 100 }, (_, i) => job(`g${i}`, d(9 + next(20)), [], { kind: "goods", undyedKg: 1200 }));
  const t = Date.now(), r = run({ machines, batches: all.map(x => x.b), jobs: [...all.map(x => x.j), ...loose] });
  expect(r.jobs.length).toBe(500);
  if (process.env.SHOW) console.log("ms", Date.now() - t);
  expect(Date.now() - t).toBeLessThan(10_000);
});

describe("fabric that has not come", () => {
  const order = (due: string, p: Partial<LateInput> = {}) => run({ ...p, jobs: [job("PO", due, [], { kind: "order", undyedKg: 300 })] }).jobs[0];
  it("is not called late while there is still time", () => expect(order(d(20)).status).toBe("ok"));
  it("says it has to come today when there is no day to spare", () => expect(order(d(7)).causes[0]).toMatch(/it has to come today/));
  it("never says \"by when\" while the machines are full", () => {
    const full = Array.from({ length: 10 }, (_, i) => [batch(`x${i}`, d(4 + i)), batch(`y${i}`, d(4 + i))]).flat();
    expect(order(d(11), { batches: full }).fixes[0].text).toMatch(/Even if the fabric came today it could be ready on 2027-01-17/);
  });
  it("asks for a new date when even today is too late", () => expect(order(d(5)).fixes[0].text).toMatch(/Even if the fabric came today it could be ready on 2027-01-07/));
});

describe("the days after dyeing", () => {
  const past = (n: number, a: number, b: number | null) => Array.from({ length: n }, () => ({ dyeToDone: a, doneToOut: b }));
  it("uses what was set, else what was measured, else says it assumes", () => {
    expect(paceOf(4, past(9, 1, 1))).toMatchObject({ dyeToDone: 4, doneToOut: 0, basis: "set" });
    expect(paceOf(null, [...past(6, 3, 1), { dyeToDone: 60, doneToOut: 40 }])).toMatchObject({ dyeToDone: 3, doneToOut: 1, basis: "measured" });
    expect(paceOf(null, past(4, 9, 9)).basis).toBe("assumed");
  });
});

it("has a first line for every kind of morning", () => {
  const s = (...x: string[]) => headline(x.map(status => ({ status })) as any);
  expect([s("will", "will", "late", "ok"), s("will"), s("tight", "ok"), s("ok", "ok"), s()]).toEqual([
    "2 jobs will miss their date, 1 is late already", "1 job will miss its date", "1 job has no day to spare", "All 2 open jobs are on time", "No open jobs with a date"]);
});
