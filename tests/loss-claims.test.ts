import { describe, expect, it } from "vitest";
import { amountError, amountOf, claimView, creditLine, drift, raiseError, transitionError } from "@/lib/dyeing/claims";

describe("raiseError", () => {
  const base = { ownerPartyId: "c1", verdict: "abnormal", abnormalQty: 6, tolerancePct: 4 };
  it("an abnormal loss on a customer's lot can be claimed", () => {
    expect(raiseError(base)).toBeNull();
  });
  it("our own stock, a loss within tolerance, a gain and a report-only loss cannot", () => {
    expect(raiseError({ ...base, ownerPartyId: null })).toMatch(/own stock/);
    expect(raiseError({ ...base, verdict: "within", abnormalQty: 0 })).toMatch(/within the tolerance/);
    expect(raiseError({ ...base, verdict: "gain", abnormalQty: 0 })).toMatch(/within the tolerance/);
    expect(raiseError({ ...base, verdict: "report", abnormalQty: 0, tolerancePct: null })).toMatch(/No loss tolerance/);
  });
  it("an abnormal verdict with nothing above tolerance is not claimable", () => {
    expect(raiseError({ ...base, abnormalQty: 0 })).toMatch(/nothing to claim/);
  });
});

describe("amountError and amountOf", () => {
  it("needs an amount above zero", () => {
    expect(amountError(100)).toBeNull();
    expect(amountError(0.01)).toBeNull();
    expect(amountError(0)).not.toBeNull();
    expect(amountError(-5)).not.toBeNull();
    expect(amountError(null)).not.toBeNull();
    expect(amountError("100")).not.toBeNull();
    expect(amountError(NaN)).not.toBeNull();
  });
  it("amountOf reads blanks as none and rounds to cents", () => {
    expect(amountOf("")).toBeNull();
    expect(amountOf(null)).toBeNull();
    expect(amountOf("12.345")).toBe(12.35);
    expect(amountOf(7)).toBe(7);
  });
});

describe("transitionError", () => {
  it("Open can be agreed with an amount, waived or withdrawn", () => {
    expect(transitionError("Open", "Agreed", false, 250)).toBeNull();
    expect(transitionError("Open", "Waived", false, null)).toBeNull();
    expect(transitionError("Open", "Withdrawn", false, null)).toBeNull();
  });
  it("agreeing needs an amount", () => {
    expect(transitionError("Open", "Agreed", false, null)).toMatch(/agreed amount/);
    expect(transitionError("Open", "Agreed", false, 0)).toMatch(/agreed amount/);
  });
  it("a waived or agreed claim can be reopened", () => {
    expect(transitionError("Waived", "Open", false, null)).toBeNull();
    expect(transitionError("Agreed", "Open", false, 100)).toBeNull();
  });
  it("a withdrawn claim is closed", () => {
    expect(transitionError("Withdrawn", "Open", false, null)).toMatch(/closed/);
  });
  it("a credited claim cannot change at all", () => {
    expect(transitionError("Agreed", "Waived", true, 100)).toMatch(/Delete it first/);
    expect(transitionError("Agreed", "Agreed", true, 100)).toMatch(/Delete it first/);
  });
  it("an unknown status is refused", () => {
    expect(transitionError("Open", "Paid", false, 1)).toMatch(/Choose/);
  });
});

describe("claimView", () => {
  it("a linked credit note reads Credited, otherwise the stored status", () => {
    expect(claimView("Agreed", true)).toBe("Credited");
    expect(claimView("Agreed", false)).toBe("Agreed");
    expect(claimView("Waived", false)).toBe("Waived");
  });
});

describe("creditLine", () => {
  it("names the claim, the quantity above tolerance and both lot numbers", () => {
    const l = creditLine({ claimNo: "LCL-0001", lotNo: "LOT-S-000009", sourceLotNo: "K-77", abnormalQty: 6.5, uom: "kg", amount: 123.456 });
    expect(l.amount).toBe(123.46);
    expect(l.description).toBe("Process loss claim LCL-0001: 6.5 kg above tolerance, lot K-77 / LOT-S-000009");
  });
  it("copes with missing parts", () => {
    expect(creditLine({ claimNo: null, lotNo: "L1", sourceLotNo: null, abnormalQty: 2, uom: null, amount: 10 }).description).toBe("Process loss claim: 2 above tolerance, lot L1");
  });
});

describe("drift", () => {
  it("reports whether later loads changed the lot's loss", () => {
    expect(drift({ abnormalQty: 6 }, { abnormalQty: 6 })).toBe("same");
    expect(drift({ abnormalQty: 6 }, { abnormalQty: 9 })).toBe("more");
    expect(drift({ abnormalQty: 6 }, { abnormalQty: 3 })).toBe("less");
    expect(drift({ abnormalQty: 6 }, null)).toBe("none");
  });
});
