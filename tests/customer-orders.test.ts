import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { askedLabDip, colourState, colourSteps, dyeLotDip, orderError, orderRefKey, orderTab, receivingAgainst, stillToCome, type LineProgress, type OrderInput } from "@/lib/dyeing/orders";
import { JOB_STAGES, jobFlow } from "@/lib/dyeing/job-flow";
import { receivingError } from "@/lib/dyeing/receiving";

const DEFAULTS: OrderInput = {
  partyId: "p", orderDate: "2026-12-20", expectedDate: "2027-01-10", customerRef: "PDO 1",
  fabrics: [{ itemId: "i1", reqGsm: "180", processes: ["Reactive"] }, { itemId: "i2" }],
  colours: [{ shadeId: "s1", labDip: "pending", kg: ["400", 40] }, { shadeId: "s2", kg: [200, ""] }],
};
const line = (p: Partial<LineProgress> = {}): LineProgress => ({ ordered: 100, received: 0, inLots: 0, delivered: 0, ...p });
const order = (more: Partial<OrderInput> = {}): OrderInput => ({ ...DEFAULTS, ...more });
const actions = (c: { lines: LineProgress[]; labDip: string | null }, s: "Open" | "Closed" | "Cancelled" = "Open") => colourSteps(c, s).map(x => x.action);

describe("what is typed on a customer order", () => {
  it("accepts a colour breakdown over two fabrics", () => expect(orderError(order())).toBeNull());
  it.each<[string, Partial<OrderInput>, RegExp]>([
    ["no customer", { partyId: "" }, /customer/],
    ["a bad date", { orderDate: "2026-02-30" }, /order date/],
    ["completion before the order", { expectedDate: "2026-12-01" }, /before the order date/],
    ["no fabrics", { fabrics: [] }, /at least one fabric/],
    ["no colours", { colours: [] }, /at least one colour/],
    ["a colour with no kg", { colours: [{ shadeId: "s1", kg: ["", ""] }] }, /Colour 1: enter the kg/],
    ["negative kg", { colours: [{ shadeId: "s1", kg: [-5, 10] }] }, /in kg/],
    ["words as kg", { colours: [{ shadeId: "s1", kg: ["ten", 10] }] }, /in kg/],
    ["one shade twice", { colours: [{ shadeId: "s1", kg: [1, 1] }, { shadeId: "s1", kg: [1, 1] }] }, /Colour 2: that colour is already/],
    ["a fabric nobody uses", { colours: [{ shadeId: "s1", kg: [10, null] }] }, /Fabric 2: no colour/],
    ["an unknown lab dip", { colours: [{ shadeId: "s1", labDip: "maybe", kg: [1, 1] }] }, /lab dip/],
    ["wash only with a dye", { fabrics: [{ itemId: "i1", processes: ["Wash only", "Reactive"] }, { itemId: "i2" }] }, /Wash only/],
    ["a kg column with no fabric", { colours: [{ shadeId: "s1", kg: [1, 1, 1] }] }, /more weights than fabrics/],
  ])("refuses %s", (_, more, why) => expect(orderError(order(more))).toMatch(why));
  it("compares order numbers without capitals or spaces", () => {
    expect(orderRefKey(" po 12-a ")).toBe(orderRefKey("PO12-A"));
    expect(orderRefKey("  ")).toBeNull();
  });
});

describe("how far a colour has got", () => {
  it("waits, then is part received, in work and delivered", () => {
    expect(colourState([line()], "Open")).toBe("waiting");
    expect(colourState([line({ received: 60 })], "Open")).toBe("part");
    expect(colourState([line({ received: 100, inLots: 100 })], "Open")).toBe("work");
    expect(colourState([line({ received: 100, inLots: 100, delivered: 100 })], "Open")).toBe("done");
  });
  it("counts 98% as all of it, but one fabric cannot cover for another", () => {
    expect(stillToCome(line({ received: 98 }), "Open")).toBe(0);
    expect(stillToCome(line({ received: 97 }), "Open")).toBe(3);
    expect(colourState([line({ received: 120 }), line()], "Open")).toBe("part");
  });
  it("expects nothing more once the order is closed", () => {
    expect(stillToCome(line({ received: 60 }), "Closed")).toBe(0);
    expect(colourState([line({ received: 60, delivered: 60 })], "Closed")).toBe("done");
    expect(colourState([line()], "Closed")).toBe("none");
  });
  it("goes back to in work when delivered goods come back", () => expect(colourState([line({ received: 100, inLots: 100, delivered: 80 })], "Open")).toBe("work"));
  it("puts the lab dip first, even before any fabric is here", () => expect(actions({ lines: [line()], labDip: "pending" })).toEqual(["labdip", "receive"]));
  it("offers the dye lot for what is here and the rest of the fabric", () => expect(actions({ lines: [line({ received: 60, inLots: 20 })], labDip: "approved" })).toEqual(["lot", "receive"]));
  it("offers nothing once everything is in a lot, or the order is cancelled", () => {
    expect(actions({ lines: [line({ received: 100, inLots: 100 })], labDip: "approved" })).toEqual([]);
    expect(actions({ lines: [line()], labDip: "pending" }, "Cancelled")).toEqual([]);
  });
  it("puts the order where its slowest colour is", () => {
    expect(orderTab("Open", ["done", "part"])).toBe("waiting");
    expect(orderTab("Open", ["done", "work"])).toBe("work");
    expect(orderTab("Closed", ["done", "none"])).toBe("done");
    expect(orderTab("Cancelled", ["waiting"])).toBe("cancelled");
  });
});

describe("the order's part in receiving and dyeing", () => {
  it("a pending dip wins over an approved one", () => {
    expect(askedLabDip(["approved", "pending", null])).toBe("pending");
    expect(askedLabDip([null, undefined, "approved"])).toBe("approved");
    expect(askedLabDip([null])).toBeNull();
  });
  it("releases a dye lot only when no order behind it still waits", () => {
    expect(dyeLotDip("pending", ["approved", "pending"], false)).toBeUndefined();
    expect(dyeLotDip("pending", ["approved", "approved"], false)).toBe("approved");
    expect(dyeLotDip("approved", ["pending"], false)).toBe("pending");
    expect(dyeLotDip("approved", ["pending"], true)).toBeUndefined();
    expect(dyeLotDip("approved", [null], false)).toBeUndefined();
    expect(dyeLotDip(null, ["approved"], false)).toBe("approved");
  });
  it("says what a delivery does to the order, and never hides an overage", () => {
    expect(receivingAgainst(500, 300, 220)).toEqual({ text: "Ordered 500 kg, 300 kg received before. This is 20 kg more than was ordered.", over: true });
    expect(receivingAgainst(500, 0, 200).text).toMatch(/300 kg will still be to come/);
    expect(receivingAgainst(500, 300, 200).text).toMatch(/completes it/);
    expect(receivingAgainst(500, 0, 0).text).toMatch(/500 kg to come/);
  });
  it("an order is optional when receiving", () => expect(receivingError({ partyId: "p", gatePassNo: "" }, 1)).toMatch(/gate pass/));
  it("is the first column of the Job Board, and no dye lot is ever put there", () => {
    expect(JOB_STAGES[0]).toBe("ordered");
    expect(jobFlow({ kg: 10, batches: [], reworkWaiting: 0, labDipPending: true, reportRequired: false, toInvoice: [] }).stage).toBe("plan");
  });
  it("never moves stock or posts", () => {
    for (const f of ["lib/dyeing/orders-server.ts", "lib/dyeing/order-links.ts"]) {
      const src = readFileSync(f, "utf8");
      expect(src).not.toMatch(/postJournalEntry|commitReceipt|commitIssue|inventoryMovements/);
    }
  });
  it("lots made from others keep their order", () => expect(readFileSync("lib/dyeing/receiving.ts", "utf8")).toMatch(/CARRIED_FIELDS = \[\s*"receiptId", "orderLineId"/));
});
