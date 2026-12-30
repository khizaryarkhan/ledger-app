import { describe, expect, it } from "vitest";
import { billingQty, pickRule, planServiceLines, rateError, workError, type DeliveryLineFacts, type RateRule } from "@/lib/dyeing/rates";

const R = (over: Partial<RateRule> & { id: string }): RateRule => ({ partyId: null, goodsItemId: null, serviceItemId: "svc", basis: "qty_out", rate: 2, minCharge: null, ...over });
const L = (over: Partial<DeliveryLineFacts> & { lineId: string }): DeliveryLineFacts => ({ deliveryId: "d1", deliveryNo: "CD-0001", goodsItemId: "g1", goodsName: "Fabric A", qtyOut: 100, released: 106, noCharge: false, ...over });

describe("pickRule", () => {
  const rules = [R({ id: "any" }), R({ id: "goods", goodsItemId: "g1" }), R({ id: "cust", partyId: "c1" }), R({ id: "both", partyId: "c1", goodsItemId: "g1" })];
  it("the most specific rule wins: customer + goods, then customer, then goods, then default", () => {
    expect(pickRule(rules, "c1", "g1")?.id).toBe("both");
    expect(pickRule(rules, "c1", "g9")?.id).toBe("cust");
    expect(pickRule(rules, "c2", "g1")?.id).toBe("goods");
    expect(pickRule(rules, "c2", "g9")?.id).toBe("any");
  });
  it("another customer's rule never applies", () => {
    expect(pickRule([R({ id: "x", partyId: "c1" })], "c2", "g1")).toBeNull();
    expect(pickRule([R({ id: "x", goodsItemId: "g2" })], "c1", "g1")).toBeNull();
  });
  it("no rules means no rate", () => {
    expect(pickRule([], "c1", "g1")).toBeNull();
  });
});

describe("billingQty", () => {
  it("bills the quantity delivered or the quantity received, by the rule's basis", () => {
    expect(billingQty("qty_out", { qtyOut: 94, released: 100 })).toBe(94);
    expect(billingQty("qty_in", { qtyOut: 94, released: 100 })).toBe(100);
  });
});

describe("planServiceLines", () => {
  it("bills quantity x rate, one invoice line per rule", () => {
    const p = planServiceLines([L({ lineId: "a" }), L({ lineId: "b", qtyOut: 50 })], [R({ id: "r", rate: 1.5 })], "c1");
    expect(p.lines).toHaveLength(1);
    expect(p.lines[0]).toMatchObject({ qty: 150, rate: 1.5, amount: 225, minApplied: false });
    expect(p.unpriced).toEqual([]);
  });
  it("bills on quantity received when the rule says so", () => {
    const p = planServiceLines([L({ lineId: "a" })], [R({ id: "r", basis: "qty_in", rate: 1 })], "c1");
    expect(p.lines[0].qty).toBe(106);
  });
  it("a minimum charge replaces a smaller amount, and only then", () => {
    const small = planServiceLines([L({ lineId: "a", qtyOut: 10 })], [R({ id: "r", rate: 2, minCharge: 50 })], "c1");
    expect(small.lines[0]).toMatchObject({ amount: 50, minApplied: true });
    const big = planServiceLines([L({ lineId: "a", qtyOut: 100 })], [R({ id: "r", rate: 2, minCharge: 50 })], "c1");
    expect(big.lines[0]).toMatchObject({ amount: 200, minApplied: false });
  });
  it("shares each line's amount back to its delivery lines and the shares add up exactly", () => {
    const p = planServiceLines([L({ lineId: "a", qtyOut: 33.333 }), L({ lineId: "b", qtyOut: 33.333 }), L({ lineId: "c", qtyOut: 33.334 })], [R({ id: "r", rate: 1.01 })], "c1");
    const line = p.lines[0];
    expect(line.allocations.reduce((s, a) => s + a.amount, 0)).toBeCloseTo(line.amount, 2);
    expect(line.allocations).toHaveLength(3);
  });
  it("shares a minimum charge the same way", () => {
    const p = planServiceLines([L({ lineId: "a", qtyOut: 10 }), L({ lineId: "b", qtyOut: 30 })], [R({ id: "r", rate: 1, minCharge: 100 })], "c1");
    expect(p.lines[0].allocations.map(a => a.amount).reduce((s, x) => s + x, 0)).toBeCloseTo(100, 2);
    expect(p.lines[0].allocations[0].amount).toBeCloseTo(25, 2);
  });
  it("goods with no rule are reported, not guessed", () => {
    const p = planServiceLines([L({ lineId: "a", goodsItemId: "g9", goodsName: "Fabric Z" })], [R({ id: "r", goodsItemId: "g1" })], "c1");
    expect(p.lines).toEqual([]);
    expect(p.unpriced).toEqual([{ goodsName: "Fabric Z", lineIds: ["a"] }]);
  });
  it("goods reworked at our cost are left off", () => {
    const p = planServiceLines([L({ lineId: "a" }), L({ lineId: "b", noCharge: true })], [R({ id: "r" })], "c1");
    expect(p.lines[0].allocations.map(a => a.lineId)).toEqual(["a"]);
    expect(p.skipped).toEqual([{ lineId: "b", reason: "noCharge" }]);
  });
  it("different goods can use different services", () => {
    const rules = [R({ id: "dye", goodsItemId: "g1", serviceItemId: "s1", rate: 2 }), R({ id: "fin", goodsItemId: "g2", serviceItemId: "s2", rate: 3 })];
    const p = planServiceLines([L({ lineId: "a" }), L({ lineId: "b", goodsItemId: "g2", goodsName: "Fabric B" })], rules, "c1");
    expect(p.lines.map(l => l.serviceItemId).sort()).toEqual(["s1", "s2"]);
  });
});

describe("rateError", () => {
  it("accepts a normal rule and refuses nonsense", () => {
    expect(rateError({ rate: 1.25, minCharge: null, basis: "qty_out" })).toBeNull();
    expect(rateError({ rate: 1.25, minCharge: 0, basis: "qty_in" })).toBeNull();
    expect(rateError({ rate: 0, minCharge: null, basis: "qty_out" })).toMatch(/above zero/);
    expect(rateError({ rate: "2", minCharge: null, basis: "qty_out" })).not.toBeNull();
    expect(rateError({ rate: 1, minCharge: -1, basis: "qty_out" })).toMatch(/minimum/);
    expect(rateError({ rate: 1, minCharge: null, basis: "per_load" })).toMatch(/charged on/);
  });
});

describe("rates by the kind of work", () => {
  const dark = { colour: "navy", depth: "dark", processes: ["Disperse", "Reactive"] };
  const rules = [R({ id: "any", rate: 2 }), R({ id: "dark", depth: "dark", rate: 4 }), R({ id: "navy", colour: "navy", rate: 5 }), R({ id: "reactive", process: "Reactive", rate: 3 })];
  it("the dye method decides before the colour, and the colour before the depth", () => {
    expect(pickRule(rules, "c1", "g1", dark)?.id).toBe("reactive");
    expect(pickRule(rules, "c1", "g1", { ...dark, processes: null })?.id).toBe("navy");
    expect(pickRule(rules, "c1", "g1", { colour: "red", depth: "dark", processes: null })?.id).toBe("dark");
    expect(pickRule(rules, "c1", "g1", { colour: "red", depth: "light", processes: ["Vat"] })?.id).toBe("any");
  });
  it("a customer's own rate still wins over a general rate for the work", () => {
    expect(pickRule([R({ id: "cust", partyId: "c1" }), R({ id: "all", process: "Reactive", colour: "navy", depth: "dark" })], "c1", "g1", dark)?.id).toBe("cust");
  });
  it("a rate for a kind of work never applies to work that is not on record", () => {
    expect(pickRule([R({ id: "dark", depth: "dark" })], "c1", "g1")).toBeNull();
    expect(pickRule([R({ id: "dark", depth: "dark" })], "c1", "g1", { colour: null, depth: null, processes: null })).toBeNull();
  });
  it("a blend that meets two rules equally is charged the dearer, in either order", () => {
    const two = [R({ id: "d", process: "Disperse", rate: 3 }), R({ id: "r", process: "Reactive", rate: 4 })];
    expect(pickRule(two, "c1", "g1", dark)?.id).toBe("r");
    expect(pickRule([...two].reverse(), "c1", "g1", dark)?.id).toBe("r");
  });
  it("bills light and dark on their own lines and names the work", () => {
    const p = planServiceLines([L({ lineId: "a", work: dark }), L({ lineId: "b", work: { colour: null, depth: "light", processes: null } })], [R({ id: "l", depth: "light", rate: 1 }), R({ id: "d", depth: "dark", rate: 2 })], "c1");
    expect(p.lines.map(l => [l.work, l.amount])).toEqual([["dark", 200], ["light", 100]]);
  });
  it("says which work has no rate", () => {
    const p = planServiceLines([L({ lineId: "a", work: dark })], [R({ id: "l", depth: "light" })], "c1");
    expect(p.unpriced[0].goodsName).toBe("Fabric A (dark navy, Disperse and Reactive)");
  });
  it("refuses a colour, depth or method that is not on the list", () => {
    expect(workError({ colour: "navy", depth: "dark", process: "Reactive" })).toBeNull();
    expect(workError({ colour: "", depth: null })).toBeNull();
    expect(workError({ colour: "teal-ish" })).toMatch(/colour/);
    expect(workError({ depth: "very dark" })).toMatch(/depth/);
    expect(workError({ process: "Magic" })).toMatch(/dye method/);
  });
});
