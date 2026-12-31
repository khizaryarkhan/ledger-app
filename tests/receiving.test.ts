import { describe, it, expect } from "vitest";
import { gatePassKey, weightDifference, receivingError, lineFigures, carryReceivingFields, type GatePassInput, type GatePassLine } from "@/lib/dyeing/receiving";

const line = (p: Partial<GatePassLine> = {}): GatePassLine => ({
  itemId: "i1", shadeId: "s1", rollsGate: 10, weightGate: 200, method: "total", rollsReceived: 10, weightReceived: 200, ...p,
});
const pass = (p: Partial<GatePassInput> = {}, l: Partial<GatePassLine> = {}): GatePassInput => ({
  partyId: "p1", gatePassNo: "GP 1", gatePassDate: "2026-12-20", receivedDate: "2026-12-21", receivedTime: "10:30", lines: [line(l)], ...p,
});

describe("gate pass receiving", () => {
  it("compares gate pass numbers ignoring capitals and spaces", () => {
    expect(gatePassKey(" gp - 17 a ")).toBe("GP-17A");
    expect(gatePassKey("  ")).toBeNull();
  });

  it("shows the difference in kg and percent and flags it above the limit", () => {
    expect(weightDifference(line({ weightReceived: 198 }), 1)).toMatchObject({ kg: -2, pct: -1, weightFlag: false, rollFlag: false, flagged: false });
    expect(weightDifference(line({ weightReceived: 197.9 }), 1)).toMatchObject({ weightFlag: true, flagged: true });
    expect(weightDifference(line({ rollsReceived: 9 }), 1)).toMatchObject({ rollFlag: true, flagged: true });
  });

  it("counts and sums the rolls when received roll by roll", () => {
    expect(lineFigures(line({ method: "rolls", rolls: "20.5 30\n49.5", rollsReceived: null, weightReceived: null })))
      .toMatchObject({ rollsReceived: 3, weightReceived: 100 });
  });

  it("requires the header", () => {
    expect(receivingError(pass({ partyId: "" }), 1)).toMatch(/customer/i);
    expect(receivingError(pass({ gatePassNo: " " }), 1)).toMatch(/gate pass no/i);
    expect(receivingError(pass({ gatePassDate: "2026-02-30" }), 1)).toMatch(/gate pass date/i);
    expect(receivingError(pass({ receivedTime: "25:00" }), 1)).toMatch(/time/i);
    expect(receivingError(pass(), 1)).toBeNull();
  });

  it("requires material, shade, at least one roll and a weight", () => {
    expect(receivingError(pass({}, { itemId: "" }), 1)).toMatch(/fabric or trim/i);
    expect(receivingError(pass({}, { shadeId: "" }), 1)).toMatch(/colour/i);
    expect(receivingError(pass({}, { rollsGate: 0 }), 1)).toMatch(/rolls on the gate pass/i);
    expect(receivingError(pass({}, { weightGate: 0 }), 1)).toMatch(/weight on the gate pass/i);
    expect(receivingError(pass({}, { rollsReceived: 1.5 }), 1)).toMatch(/rolls received/i);
    expect(receivingError(pass({}, { weightReceived: 0 }), 1)).toMatch(/weight received/i);
    expect(receivingError(pass({}, { method: "rolls", rolls: "" }), 1)).toMatch(/roll/i);
  });

  it("needs a reason for a difference, and a note for Other", () => {
    const off = { weightReceived: 180 };
    expect(receivingError(pass({}, off), 1)).toMatch(/reason/i);
    expect(receivingError(pass({}, { ...off, diffReason: "scale" }), 1)).toBeNull();
    expect(receivingError(pass({}, { ...off, diffReason: "other" }), 1)).toMatch(/note/i);
    expect(receivingError(pass({}, { ...off, diffReason: "other", diffNote: "wet" }), 1)).toBeNull();
    expect(receivingError(pass({}, off), 15)).toBeNull();   // within the organisation's limit
  });

  it("checks optional picks and measures", () => {
    expect(receivingError(pass({}, { processes: ["Magic"] }), 1)).toMatch(/process/i);
    expect(receivingError(pass({}, { finishes: ["Peached", "Glazed"] }), 1)).toMatch(/finish/i);
    expect(receivingError(pass({}, { reqGsm: -1 }), 1)).toMatch(/GSM/);
  });

  it("refuses an expected completion date before the goods arrived", () => {
    expect(receivingError(pass({}, { expectedDate: "2026-12-01" }), 1)).toMatch(/expected completion date/i);
  });

  it("carries line details to a lot made from others only where every source agrees", () => {
    const a = { shadeId: "s1", dyeLotId: "d1", processes: ["Disperse", "Reactive"], finishes: ["Peached"] };
    expect(carryReceivingFields([a, { ...a }])).toMatchObject(a);
    expect(carryReceivingFields([a, { ...a, dyeLotId: "d2" }])).toMatchObject({ shadeId: "s1", dyeLotId: null });
    expect(carryReceivingFields([a, null])).toMatchObject({ shadeId: null, dyeLotId: null });
    expect(carryReceivingFields([null, null])).toBeNull();
  });
});
