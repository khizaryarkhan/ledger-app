import { describe, it, expect } from "vitest";
import { isClientOwned, lotsForIssue, clientReceiptError, sourceLotKey, relotError } from "@/lib/dyeing/ownership";

const own = { id: "own", ownerPartyId: null };
const a1 = { id: "a1", ownerPartyId: "cust-a" };
const b1 = { id: "b1", ownerPartyId: "cust-b" };

describe("which lots an operation may draw", () => {
  it("never hands a customer's goods to an ordinary (own-stock) operation", () => {
    expect(lotsForIssue([own, a1, b1]).map(l => l.id)).toEqual(["own"]);
  });
  it("gives an owner-aware operation only that customer's lots", () => {
    expect(lotsForIssue([own, a1, b1], "cust-a").map(l => l.id)).toEqual(["a1"]);
  });
  it("treats a missing owner as own stock", () => {
    expect(isClientOwned({})).toBe(false);
    expect(isClientOwned({ ownerPartyId: "x" })).toBe(true);
  });
});

const good = {
  partyId: "cust-a", receivedDate: "2026-12-21",
  lines: [{ itemId: "fab", qty: 100, sourceLotNo: "CL-7", packageCount: 4, grossQty: 101.5, altQty: 420, altUom: "m" }],
};

describe("receipt of customer-owned goods", () => {
  it("accepts a complete receipt", () => expect(clientReceiptError(good)).toBeNull());
  it("needs a customer", () => expect(clientReceiptError({ ...good, partyId: "" })).toMatch(/customer/i));
  it("needs a real date, never parsed as a Date", () => {
    expect(clientReceiptError({ ...good, receivedDate: "21/12/2026" })).toMatch(/date/i);
  });
  it("needs at least one lot", () => expect(clientReceiptError({ ...good, lines: [] })).toMatch(/at least one/i));
  it("refuses a lot with no quantity", () => {
    expect(clientReceiptError({ ...good, lines: [{ ...good.lines[0], qty: 0 }] })).toMatch(/quantity/i);
  });
  it("requires the customer's own lot number", () => {
    expect(clientReceiptError({ ...good, lines: [{ ...good.lines[0], sourceLotNo: "  " }] })).toMatch(/lot number/i);
  });
  it("refuses the same customer lot listed twice, ignoring case and spacing", () => {
    const l = good.lines[0];
    expect(clientReceiptError({ ...good, lines: [l, { ...l, sourceLotNo: "cl-7 " }] })).toMatch(/twice/i);
  });
  it("allows the same lot number on a different item", () => {
    const l = good.lines[0];
    expect(clientReceiptError({ ...good, lines: [l, { ...l, itemId: "other" }] })).toBeNull();
  });
  it("package count must be whole", () => {
    expect(clientReceiptError({ ...good, lines: [{ ...good.lines[0], packageCount: 2.5 }] })).toMatch(/package/i);
  });
  it("gross cannot be below the quantity", () => {
    expect(clientReceiptError({ ...good, lines: [{ ...good.lines[0], grossQty: 90 }] })).toMatch(/gross/i);
  });
  it("a second measure needs its unit", () => {
    expect(clientReceiptError({ ...good, lines: [{ ...good.lines[0], altUom: "" }] })).toMatch(/unit/i);
  });
  it("blank optional fields are fine", () => {
    expect(clientReceiptError({ ...good, lines: [{ itemId: "fab", qty: 5, sourceLotNo: "X" }] })).toBeNull();
  });
});

describe("source lot key", () => {
  it("ignores case and spacing", () => expect(sourceLotKey("  cl   7 ")).toBe("CL 7"));
});

describe("re-lotting", () => {
  const src = { lotId: "s", remaining: 100, allocated: 0 };
  const date = "2026-12-21";
  it("accepts a split into several lots", () => {
    expect(relotError(src, { date, targets: [{ qty: 40 }, { qty: 60 }] })).toBeNull();
  });
  it("accepts moving part and leaving the rest", () => {
    expect(relotError(src, { date, targets: [{ qty: 30 }] })).toBeNull();
  });
  it("refuses moving more than the lot holds", () => {
    expect(relotError(src, { date, targets: [{ qty: 70 }, { qty: 40 }] })).toMatch(/only 100/i);
  });
  it("cannot move stock that is allocated to orders", () => {
    expect(relotError({ ...src, allocated: 80 }, { date, targets: [{ qty: 30 }] })).toMatch(/allocated/i);
  });
  it("a fully allocated lot has nothing to move", () => {
    expect(relotError({ ...src, allocated: 100 }, { date, targets: [{ qty: 1 }] })).toMatch(/nothing free/i);
  });
  it("refuses a zero or missing quantity", () => {
    expect(relotError(src, { date, targets: [{ qty: 0 }] })).toMatch(/more than zero/i);
    expect(relotError(src, { date, targets: [] })).toMatch(/how much/i);
  });
  it("refuses a repeated internal lot number", () => {
    expect(relotError(src, { date, targets: [{ qty: 1, lotNo: "A-1" }, { qty: 1, lotNo: "a-1" }] })).toMatch(/twice/i);
  });
  it("needs a real date", () => {
    expect(relotError(src, { date: "x", targets: [{ qty: 1 }] })).toMatch(/date/i);
  });
});
