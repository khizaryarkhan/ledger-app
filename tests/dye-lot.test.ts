import { describe, expect, it } from "vitest";
import {
  batchPlanError, gateShare, lotState, nextLotNo, shadeWarnings, suggestBatches, takeError, unbatched,
  type LotBatch, type PlanLine,
} from "@/lib/dyeing/dye-lot";

const terry: PlanLine = { key: "t", label: "Loop Terry", rolls: 18, kg: 420 };
const rib: PlanLine = { key: "r", label: "1x1 Rib", rolls: 2, kg: 38.5 };
const tape: PlanLine = { key: "p", label: "Twill Tape", rolls: 1, kg: 1.2 };

describe("taking from a received line", () => {
  it("asks for rolls and kg that reach zero together", () => {
    const free = { rolls: 10, kg: 200 };
    expect(takeError("L", free, { rolls: 5, kg: 100 })).toBeNull();
    expect(takeError("L", free, { rolls: 10, kg: 200 })).toBeNull();
    expect(takeError("L", free, { rolls: 0, kg: 100 })).toMatch(/at least 1/);
    expect(takeError("L", free, { rolls: 10, kg: 150 })).toMatch(/all 200 kg/);
    expect(takeError("L", free, { rolls: 4, kg: 200 })).toMatch(/all 10 rolls/);
    expect(takeError("L", free, { rolls: 4, kg: 250 })).toMatch(/only 200/);
    expect(takeError("L", { rolls: null, kg: 5 }, { rolls: null, kg: 2 })).toBeNull();
  });

  it("shares gate pass weight so the parts add back exactly", () => {
    const first = gateShare(100, 99.99, 33.33, { kg: 0, gateKg: 0 })!;
    const second = gateShare(100, 99.99, 33.33, { kg: 33.33, gateKg: first })!;
    const last = gateShare(100, 99.99, 33.33, { kg: 66.66, gateKg: first + second })!;
    expect(Math.round((first + second + last) * 100) / 100).toBe(100);
    expect(gateShare(null, 10, 5, { kg: 0, gateKg: 0 })).toBeNull();
  });
});

describe("lot numbers", () => {
  it("continues the style of the last one and skips taken numbers", () => {
    expect(nextLotNo("7817 E", () => false)).toBe("7818 E");
    expect(nextLotNo("kc 4927", n => n === "kc 4928")).toBe("kc 4929");
    expect(nextLotNo("0099", () => false)).toBe("0100");
    expect(nextLotNo("ABC", () => false)).toBeNull();
    expect(nextLotNo(null, () => false)).toBeNull();
  });
});

describe("suggested batches", () => {
  it("uses the fewest batches, shares body and rib, and never cuts a roll", () => {
    const { batches, warnings } = suggestBatches([terry, rib, tape], { max: 250, min: null });
    expect(batches).toHaveLength(2);
    expect(warnings).toEqual([]);
    expect(batchPlanError([terry, rib, tape], batches)).toBeNull();
    expect(unbatched([terry, rib, tape], batches).every(u => u.kg === 0 && u.rolls === 0)).toBe(true);
    expect(batches[0].shares.find(s => s.key === "p")?.rolls).toBe(1);
    expect(batches[1].shares.find(s => s.key === "p")).toBeUndefined();
    expect(batches.map(b => b.shares.find(s => s.key === "r")?.rolls)).toEqual([1, 1]);
    for (const b of batches) expect(b.shares.reduce((s, x) => s + x.kg, 0)).toBeLessThanOrEqual(250);
  });

  it("adds listed rolls up and shares a line without rolls by weight", () => {
    const listed: PlanLine = { key: "a", label: "A", rolls: 3, kg: 60.5, weights: [20.5, 19, 21] };
    const loose: PlanLine = { key: "b", label: "B", rolls: null, kg: 5 };
    const { batches } = suggestBatches([listed, loose], { max: 45, min: null });
    expect(batches).toHaveLength(2);
    expect(batchPlanError([listed, loose], batches)).toBeNull();
    expect(batches[0].shares.find(s => s.key === "a")).toEqual({ key: "a", rolls: 2, kg: 39.5 });
    expect(batches[1].shares.find(s => s.key === "a")).toEqual({ key: "a", rolls: 1, kg: 21 });
  });

  it("warns when a roll alone is over the machine", () => {
    const { warnings } = suggestBatches([{ key: "a", label: "A", rolls: 1, kg: 80 }], { max: 50, min: null });
    expect(warnings[0]).toMatch(/over/);
  });
});

describe("saving batches", () => {
  it("blocks more than the lot holds, and rolls left without kg", () => {
    expect(batchPlanError([rib], [{ shares: [{ key: "r", rolls: 2, kg: 40 }] }])).toMatch(/more than the lot holds/);
    expect(batchPlanError([rib], [{ shares: [{ key: "r", rolls: 2, kg: 20 }] }])).toMatch(/every roll/);
    expect(batchPlanError([rib], [{ shares: [{ key: "r", rolls: 1, kg: 38.5 }] }])).toMatch(/all the kg/);
    expect(batchPlanError([rib], [{ shares: [{ key: "r", rolls: 1, kg: 19 }] }])).toBeNull();
  });

  it("warns about shade only when there is more than one batch", () => {
    const one = [{ shares: [{ key: "t", rolls: 18, kg: 420 }] }];
    expect(shadeWarnings([terry], one)).toEqual([]);
    const two = [
      { machine: "Jet", ratio: 5, shares: [{ key: "t", rolls: 9, kg: 210 }] },
      { machine: "Winch", ratio: 8, shares: [{ key: "r", rolls: 2, kg: 38.5 }] },
    ];
    expect(shadeWarnings([terry, rib], two)).toHaveLength(4);
  });
});

describe("lot status", () => {
  const b = (id: string, over: Partial<LotBatch> = {}): LotBatch =>
    ({ id, status: "Planned", qty: 100, rerunOfId: null, fromReturn: false, quality: "None", delivered: 0, ...over });
  const state = (kg: number, batches: LotBatch[], reworkWaiting = 0) => lotState({ kg, batches, reworkWaiting }).label;

  it("shows the least advanced part with a count", () => {
    expect(state(100, [])).toBe("Planned");
    expect(state(200, [b("1", { status: "Running" }), b("2", { status: "Done" })])).toBe("Dyeing · 1 of 2 drained");
    expect(state(200, [b("1", { status: "Running" })])).toBe("Planned · 1 of 2 started");
  });

  it("is ready only when every part is finished and passed", () => {
    expect(state(100, [b("1", { status: "Done" })])).toBe("Dyed");
    expect(state(100, [b("1", { status: "Done", quality: "Passed" })])).toBe("Ready");
    expect(state(100, [b("1", { status: "Done", quality: "Passed", delivered: 100 })])).toBe("Delivered");
  });

  it("lets a hold or fail override a slower stage, unless it is being run again", () => {
    expect(state(200, [b("1", { status: "Done", quality: "Hold" }), b("2", { status: "Running" })])).toBe("Held · 1 of 2");
    expect(state(100, [b("1", { status: "Done", quality: "Failed" }), b("2", { rerunOfId: "1" })])).toBe("Planned · 1 of 2 started");
  });

  it("says Rework once delivered goods come back", () => {
    const done = b("1", { status: "Done", quality: "Passed", delivered: 100 });
    expect(state(100, [done], 20)).toBe("Rework · Planned");
    expect(state(100, [done, b("2", { fromReturn: true, rerunOfId: "1", status: "Running", qty: 20 })])).toBe("Rework · Dyeing");
  });
});
