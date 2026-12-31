import { describe, expect, it } from "vitest";
import { gsmLooksOff, labNeed, readCard, startingDip, type GateLine } from "@/lib/dyeing/approval-gate";
import { workTasks, type WorkFacts } from "@/lib/dyeing/my-work";

const line = (p: Partial<GateLine> = {}): GateLine => ({ approved: false, fabricCheck: null, tested: false, orderDip: null, processes: ["Reactive"], ...p });

describe("does bulk fabric go to the lab first", () => {
  it("nothing extra is asked while the setting is Off", () => { expect(labNeed(line(), "off", null)).toBeNull(); expect(startingDip([line()], "off", null)).toBeNull(); });
  it("Warn and Hold ask for an approved shade", () => { for (const r of ["warn", "hold"] as const) expect(labNeed(line(), r, null)).toBe("no_approval"); });
  it("an approval, or the customer's order, answers it", () => {
    expect(labNeed(line({ approved: true }), "hold", null)).toBeNull();
    expect(labNeed(line({ orderDip: "approved" }), "hold", null)).toBeNull();
    expect(labNeed(line({ orderDip: "not_needed" }), "hold", null)).toBeNull();
    expect(labNeed(line({ orderDip: "pending" }), "hold", null)).toBe("no_approval");
  });
  it("a process that needs no lab dip is let through, one not stated is not", () => {
    expect(labNeed(line({ processes: ["Wash only"] }), "hold", null)).toBeNull();
    expect(labNeed(line({ processes: null }), "hold", null)).toBe("no_approval");
  });
  it("a store's No counts even when Off and approved, until the lab tests the goods", () => {
    expect(labNeed(line({ approved: true, fabricCheck: "no" }), "off", null)).toBe("looks_different");
    expect(labNeed(line({ approved: true, fabricCheck: "no", tested: true }), "off", null)).toBeNull();
  });
});

describe("the lab dip a dye lot starts with", () => {
  it("Hold makes it wait when one line needs the lab; Warn does not", () => {
    expect(startingDip([line({ approved: true }), line()], "hold", null)).toBe("pending");
    expect(startingDip([line({ approved: true }), line()], "warn", null)).toBeNull();
  });
  it("an approval speaks for the lot only when it covers every line of a new one", () => {
    expect(startingDip([line({ approved: true }), line({ approved: true })], "off", null)).toBe("approved");
    expect(startingDip([line({ approved: true })], "off", null, false)).toBeNull();
    expect(startingDip([line({ approved: true, fabricCheck: "no" })], "off", null)).toBeNull();
  });
  it("an order still waiting holds it, as before", () => expect(startingDip([line({ approved: true }), line({ orderDip: "pending" })], "off", null)).toBe("pending"));
});

describe("reading a card", () => {
  const code = "0123456789abcdef0123456789abcdef";
  it.each([`https://x.example/supply-chain/approval-card/${code}`, `https://x.example/supply-chain/approval-card/${code}?a=1`, code.toUpperCase(), ` ${code}\r`])("finds the code in %j", t => expect(readCard(t)).toEqual({ code }));
  it("anything else is the number written on it", () => { expect(readCard(" CA-0004 ")).toEqual({ no: "CA-0004" }); expect(readCard("  ")).toBeNull(); });
});

it("a grey GSM far from the tested one is said, only with a tolerance", () => {
  expect(gsmLooksOff(220, 180, 5)).toBe(true); expect(gsmLooksOff(185, 180, 5)).toBe(false); expect(gsmLooksOff(220, 180, null)).toBe(false); expect(gsmLooksOff(null, 180, 5)).toBe(false);
});

describe("My Work", () => {
  const facts = (p: Partial<WorkFacts> = {}): WorkFacts => ({ today: "2026-12-30", jobs: [], ordered: [], batches: [], samples: [], shortages: [], expiring: [], overDays: [], runningLong: [], toInvoice: [], messages: [], readyLoose: [],
    waiting: [{ key: "g", partyName: "MSQ", shade: "Navy", kg: 100, expectedDate: null, lab: { need: "no_approval", lotId: "L", partyId: "P", shadeId: "S", itemId: "I", itemName: "Jersey", note: null } }], ...p });
  const lab = (f: WorkFacts) => workTasks(f).filter(t => t.role === "lab");
  it("the lab is asked for a cutting, and the planner is told", () => {
    expect(lab(facts())[0].button).toBe("Take a cutting");
    expect(workTasks(facts()).find(t => t.role === "planner")!.detail).toContain("No approved colour");
  });
  it("once its sample is with the lab, that is the only line", () => {
    const s = { id: "s", sampleNo: "SMP-1", partyId: "P", partyName: "MSQ", shadeId: "S", colour: "Navy", answered: 0, sentOn: null, stage: "formula" as const, statedFabric: null, fabric: null, neededBy: null };
    expect(lab(facts({ samples: [s] })).map(t => t.button)).toEqual(["Record a lab dip"]);
  });
});
