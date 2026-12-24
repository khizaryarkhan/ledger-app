import { describe, expect, it } from "vitest";
import { billedNet, billedStatus } from "@/lib/accounting/trade-progress";

const line = (x: object) => ({ amount: "600.00", invoicedAmount: "0", billedQty: "0", orderedBaseQty: "50", ...x });

describe("how much of an order line is billed", () => {
  it("counts a bill raised from the goods receipt, which moves quantity and not amount", () => {
    expect(billedNet(line({ billedQty: "50" }))).toBe(600);
    expect(billedNet(line({ billedQty: "20" }))).toBe(240);
  });
  it("counts a bill raised straight from the order", () => expect(billedNet(line({ invoicedAmount: "150" }))).toBe(150));
  it("never counts one bill twice, nor more than the line", () => {
    expect(billedNet(line({ billedQty: "50", invoicedAmount: "600" }))).toBe(600);
    expect(billedNet(line({ billedQty: "70" }))).toBe(600);
  });
  it("reads a line with no ordered quantity from its amount", () => expect(billedNet(line({ orderedBaseQty: null, billedQty: "5" }))).toBe(0));
  it("states Open, Partial and Closed", () => {
    expect(billedStatus("Open", 600, 0)).toBe("Open");
    expect(billedStatus("Open", 600, 240)).toBe("Partial");
    expect(billedStatus("Open", 600, 600)).toBe("Closed");
    expect(billedStatus("Closed", 600, 0)).toBe("Closed");
  });
});
