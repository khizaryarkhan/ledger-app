import { describe, expect, it } from "vitest";
import { addDay, dayStart, downtimeHours, machineCells, pushForward, type SchedBatch, type SchedMachine, type Stoppage } from "@/lib/dyeing/schedule";

const winch: SchedMachine = { id: "w1", name: "Winch 1", hoursPerDay: 16, units: 1, cycleHours: 6 };
const batch = (n: number, day: string | null, status = "Planned"): SchedBatch => ({ id: `b${n}`, batchNo: `PB-${n}`, workCentreId: "w1", status, day, qty: 300 });
const stop = (day: string, fromHour: number, hours: number): Stoppage => ({ workCentreId: "w1", start: dayStart(day, 0) + fromHour * 3_600_000, end: dayStart(day, 0) + (fromHour + hours) * 3_600_000 });
const MON = "2026-12-21", TUE = "2026-12-22", WED = "2026-12-23";

describe("machine capacity by day", () => {
  it("counts hours planned against the machine's working day, less stoppages", () => {
    const [c] = machineCells(winch, [batch(1, MON), batch(2, MON), batch(3, MON, "Cancelled")], [stop(MON, 8, 5)], [MON], 0);
    expect(c).toMatchObject({ bookedHours: 12, downHours: 5, availableHours: 11, over: true, usedPct: 109 });
  });

  it("states no capacity for a machine with no working hours set", () => {
    const [c] = machineCells({ ...winch, hoursPerDay: null }, [batch(1, MON)], [], [MON], 0);
    expect(c).toMatchObject({ availableHours: null, usedPct: null, over: false });
  });

  it("splits a stoppage over midnight between the two days, in the viewer's own day", () => {
    const night = stop(MON, 22, 4);
    expect(downtimeHours([night], "w1", MON, 0)).toBe(2);
    expect(downtimeHours([night], "w1", TUE, 0)).toBe(2);
    // UTC+5: the same instants are 03:00 to 07:00 on Tuesday.
    expect(downtimeHours([night], "w1", TUE, -300)).toBe(4);
  });

  it("adds days across a month and a year end", () => {
    expect(addDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDay("2028-02-28", 1)).toBe("2028-02-29");
  });
});

describe("pushing a plan forward after a stoppage", () => {
  it("moves only what no longer fits, and the knock-on reaches the next day", () => {
    const batches = [batch(1, MON), batch(2, MON), batch(3, TUE), batch(4, TUE)];
    const r = pushForward(winch, batches, [stop(MON, 0, 6)], MON, 0);
    expect(r.moves).toEqual([
      { id: "b2", batchNo: "PB-2", from: MON, to: TUE },
      { id: "b4", batchNo: "PB-4", from: TUE, to: WED },
    ]);
    expect(r.unplaced).toBe(0);
  });

  it("never pulls a later batch earlier, and never moves a running one", () => {
    const r = pushForward(winch, [batch(1, MON, "Running"), batch(2, WED)], [], MON, 0);
    expect(r.moves).toEqual([]);
  });

  it("brings an overdue batch to today", () => {
    expect(pushForward(winch, [batch(1, "2026-12-18")], [], MON, 0).moves).toEqual([{ id: "b1", batchNo: "PB-1", from: "2026-12-18", to: MON }]);
  });

  it("places a batch longer than a whole day on an empty working day instead of pushing it for ever", () => {
    const r = pushForward({ ...winch, hoursPerDay: 8, cycleHours: 10 }, [batch(1, MON), batch(2, MON)], [], MON, 0);
    expect(r).toEqual({ moves: [{ id: "b2", batchNo: "PB-2", from: MON, to: TUE }], unplaced: 0 });
  });

  it("does nothing when there is no capacity to measure against", () => {
    expect(pushForward({ ...winch, cycleHours: null }, [batch(1, MON), batch(2, MON)], [], MON, 0).moves).toEqual([]);
  });
});
