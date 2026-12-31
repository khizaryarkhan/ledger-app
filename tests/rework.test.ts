import { describe, it, expect } from "vitest";
import { chargeError, overReturn, pendingRework, reworkError, rerunCodeFor, type ReworkInput } from "@/lib/dyeing/rework";
import { statementRow, totalsByUom } from "@/lib/dyeing/statement";
import { summariseMargin, type MarginLoad } from "@/lib/dyeing/margin";

const line = (more: object = {}) => ({ lotId: "lot-1", reason: "Damage", fault: "review", work: "redye", rollsGate: 2, weightGate: 100, method: "total", rollsReceived: 2, weightReceived: 100, ...more });
const input = (lines: object[] = [line()], more: object = {}): ReworkInput =>
  ({ partyId: "p", gatePassNo: "GP 1", gatePassDate: "2026-12-20", receivedDate: "2026-12-21", lines: lines as ReworkInput["lines"], ...more });

describe("rework return rules", () => {
  it("accepts a plain return", () => expect(reworkError(input(), 1)).toBeNull());
  it("needs a gate pass, reason, fault and work", () => {
    expect(reworkError(input([line()], { gatePassNo: " " }), 1)).toMatch(/gate pass/);
    expect(reworkError(input([line({ reason: "" })]), 1)).toMatch(/reason/i);
    expect(reworkError(input([line({ fault: "them" })]), 1)).toMatch(/fault/i);
    expect(reworkError(input([line({ work: "" })]), 1)).toMatch(/work/i);
  });
  it("needs material, shade and a typed lot number when there is no original", () => {
    const none = { lotId: "", typedLotNo: "", itemId: "", shadeId: "" };
    expect(reworkError(input([line(none)]), 1)).toMatch(/lot number/);
    expect(reworkError(input([line({ ...none, typedLotNo: "OLD-1" })]), 1)).toMatch(/material/);
    expect(reworkError(input([line({ ...none, typedLotNo: "OLD-1", itemId: "i" })]), 1)).toMatch(/colour/);
    expect(reworkError(input([line({ ...none, typedLotNo: "OLD-1", itemId: "i", shadeId: "s" })]), 1)).toBeNull();
  });
  it("needs a reason for a weight difference above the limit", () => {
    expect(reworkError(input([line({ weightReceived: 90 })]), 1)).toMatch(/differs/);
    expect(reworkError(input([line({ weightReceived: 90, diffReason: "scale" })]), 1)).toBeNull();
  });
  it("warns about returning more than delivered less earlier returns", () => {
    expect(overReturn(50, 100, 40)).toBe(0);
    expect(overReturn(70, 100, 40)).toBe(10);
    expect(overReturn(5, 0, 0)).toBe(5);
  });
  it("counts what is still waiting for a rework batch", () => {
    expect(pendingRework(100, 0)).toBe(100);
    expect(pendingRework(100, 60)).toBe(40);
    expect(pendingRework(100, 100.5)).toBe(0);
  });
  it("charges only when the fault is the exporter's", () => {
    expect(chargeError("dyer", true)).toMatch(/customer/);
    expect(chargeError("exporter", true)).toBeNull();
    expect(chargeError("review", false)).toBeNull();
  });
  it("maps a reason to a re-run cause", () => {
    expect(rerunCodeFor("Stain or spot")).toBe("contamination");
    expect(rerunCodeFor("Something the admin added")).toBe("other");
  });
});

describe("rework in the statement and margin", () => {
  const base = { lotId: "l", opening: 0, received: 100, converted: 0, other: 0, released: 0, deliveredOut: 0 };
  it("balances with rework returned and keeps rework loss apart", () => {
    const r = statementRow({ ...base, released: 150, deliveredOut: 142, rework: 50, reworkReleased: 50, reworkOut: 48 }, 0);
    expect(r).toMatchObject({ closing: 0, loss: 6, reworkLoss: 2, rework: 50, balances: true });
    expect(totalsByUom([{ ...r, uom: "kg" }])[0]).toMatchObject({ rework: 50, reworkLoss: 2, loss: 6 });
  });
  it("shows rework cost within cost", () => {
    const load = (more: Partial<MarginLoad>): MarginLoad => ({ loadId: "a", customerId: "c", outQty: 10, ingredientCost: 5, serviceCost: 0, revenue: 20, rootOutQty: 10, rootInvoicedOut: 10, ...more });
    const [row] = summariseMargin([load({}), load({ loadId: "b", revenue: 0, rework: true, ingredientCost: 3 })]);
    expect(row).toMatchObject({ cost: 8, reworkCost: 3, margin: 12 });
  });
});
