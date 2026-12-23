import { describe, expect, it } from "vitest";
import { greyPart, groupByLot, waste, type ChallanLine } from "@/lib/dyeing/challan";

const line = (over: Partial<ChallanLine> = {}): ChallanLine => ({
  dyeLotNo: "7817-E", pdoNo: null, styleNo: null, exporterRef: null, exporterLotNo: null, gatePassNo: "GP-1", fabric: "Jersey",
  colour: "Navy", colourRef: null, process: "Reactive", rework: false, rolls: 3, grey: 90, ...over,
});

describe("delivery challan", () => {
  it("shares grey by finished kg so part deliveries add back exactly", () => {
    const first = greyPart(100, 93, 0, 31, 0)!;
    const second = greyPart(100, 93, 31, 31, first)!;
    const last = greyPart(100, 93, 62, 31, first + second)!;
    expect(Math.round((first + second + last) * 100) / 100).toBe(100);
    expect(greyPart(null, 93, 0, 10, 0)).toBeNull();
  });

  it("shows wastage, negative when weight was gained", () => {
    expect(waste(200, 190)).toEqual({ kg: 10, pct: 5 });
    expect(waste(100, 102)).toEqual({ kg: -2, pct: -2 });
    expect(waste(null, 10)).toBeNull();
  });

  it("totals by lot, joins two batches of one line, keeps rework apart", () => {
    const lots = groupByLot([
      { lotId: "a", qtyOut: 85, challan: line() },
      { lotId: "a", qtyOut: 86, challan: line() },
      { lotId: "a", qtyOut: 9, challan: line({ rework: true, grey: 10, rolls: 1 }) },
      { lotId: "b", qtyOut: 19, challan: line({ dyeLotNo: "7818-E", grey: null }) },
    ]);
    expect(lots.map(l => l.dyeLotNo)).toEqual(["7817-E", "7818-E"]);
    expect(lots[0].rows).toHaveLength(2);
    expect(lots[0].totals).toEqual({ rolls: 7, grey: 190, finished: 180 });
    expect(lots[1].totals.grey).toBeNull();
  });
});
