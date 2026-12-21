import { describe, expect, it } from "vitest";
import { hoursBetween, overall, rerunByReason, summarise, type LoadFact } from "@/lib/dyeing/reports";

let n = 0;
const L = (o: Partial<LoadFact> = {}): LoadFact => ({
  id: `l${++n}`, workCentreId: "m1", machine: "Machine 1", maxLoad: 500, uom: "kg", customerId: "c1", customerName: "Customer One",
  formulaCode: null, formulaLabel: null, rerunReason: null, inQty: 500, outQty: 470, hours: 2, downtimeMinutes: 0, ...o,
});

describe("hoursBetween", () => {
  it("is the time between two instants, in hours", () => {
    expect(hoursBetween("2026-12-21T08:00:00Z", "2026-12-21T10:30:00Z")).toBe(2.5);
    expect(hoursBetween(new Date("2026-12-21T08:00:00Z"), new Date("2026-12-21T09:00:00Z"))).toBe(1);
  });
  it("is null when a time is missing or not in order", () => {
    expect(hoursBetween(null, "2026-12-21T10:00:00Z")).toBeNull();
    expect(hoursBetween("2026-12-21T10:00:00Z", "2026-12-21T08:00:00Z")).toBeNull();
    expect(hoursBetween("2026-12-21T10:00:00Z", "2026-12-21T10:00:00Z")).toBeNull();
    // seconds apart is a Start then Finish clicked in a row (the MSQ run reported 66,346 kg an hour from 19 seconds)
    expect(hoursBetween("2026-12-21T10:00:00Z", "2026-12-21T10:00:19Z")).toBeNull();
    expect(hoursBetween("2026-12-21T10:00:00Z", "2026-12-21T10:01:00Z")).toBeCloseTo(1 / 60, 10);
    expect(hoursBetween("nope", "2026-12-21T10:00:00Z")).toBeNull();
  });
});

describe("summarise by machine", () => {
  it("adds quantities and weights the loss by what went in", () => {
    const [r] = summarise([L({ inQty: 500, outQty: 450 }), L({ inQty: 100, outQty: 100 })], "machine");
    expect(r).toMatchObject({ loads: 2, inQty: 600, outQty: 550, lossQty: 50 });
    expect(r.lossPct).toBeCloseTo(8.3333, 3);          // 50 / 600, not the mean of 10 % and 0 %
  });
  it("throughput is quantity out per running hour, measured only over the loads that have a run time", () => {
    const [r] = summarise([L({ outQty: 400, hours: 2 }), L({ outQty: 300, hours: null })], "machine");
    expect(r.hours).toBe(2);
    expect(r.outQty).toBe(700);                         // the quantity is still reported in full
    expect(r.throughput).toBe(200);                     // 400 over 2 hours: the untimed 300 kg is not divided by hours it never had
  });
  it("throughput is empty when no load has a run time", () => {
    expect(summarise([L({ hours: null })], "machine")[0].throughput).toBeNull();
  });
  it("average load factor is how full the loads were against the machine's largest", () => {
    const [r] = summarise([L({ inQty: 500, maxLoad: 500 }), L({ inQty: 250, maxLoad: 500 })], "machine");
    expect(r.avgLoadFactor).toBe(75);
  });
  it("a machine with no limit has no load factor", () => {
    expect(summarise([L({ maxLoad: null })], "machine")[0].avgLoadFactor).toBeNull();
  });
  it("downtime adds up", () => {
    expect(summarise([L({ downtimeMinutes: 30 }), L({ downtimeMinutes: 15 })], "machine")[0].downtimeMinutes).toBe(45);
  });
  it("separates machines and puts the busiest first", () => {
    const rows = summarise([L({ workCentreId: "a", machine: "A", outQty: 100 }), L({ workCentreId: "b", machine: "B", outQty: 900 })], "machine");
    expect(rows.map(r => r.label)).toEqual(["B", "A"]);
  });
});

describe("units are never added together", () => {
  it("one row per group and unit", () => {
    const rows = summarise([L({ uom: "kg", inQty: 100, outQty: 90 }), L({ uom: "m", inQty: 50, outQty: 49 })], "machine");
    expect(rows).toHaveLength(2);
    expect(rows.find(r => r.uom === "kg")!.inQty).toBe(100);
    expect(rows.find(r => r.uom === "m")!.inQty).toBe(50);
  });
});

describe("summarise by formula and customer", () => {
  it("groups by formula code and keeps loads with none apart", () => {
    const rows = summarise([L({ formulaCode: "FM-0001", formulaLabel: "Ref A" }), L({ formulaCode: "FM-0001" }), L({ formulaCode: null })], "formula");
    expect(rows.find(r => r.label === "FM-0001")).toMatchObject({ loads: 2, sub: "Ref A" });
    expect(rows.find(r => r.label === "No formula")!.loads).toBe(1);
  });
  it("groups by customer, with our own stock as its own group", () => {
    const rows = summarise([L({ customerId: "c1" }), L({ customerId: null, customerName: null })], "customer");
    expect(rows.map(r => r.label).sort()).toEqual(["Customer One", "Our own stock"]);
  });
});

describe("re-runs", () => {
  it("a re-run counts as a load, and the rate is measured against first-time loads", () => {
    const [r] = summarise([L(), L(), L(), L(), L({ rerunReason: "uneven" })], "machine");
    expect(r).toMatchObject({ loads: 5, firstTime: 4, reruns: 1, rerunPct: 25 });
  });
  it("no first-time loads means no rate", () => {
    expect(summarise([L({ rerunReason: "other" })], "machine")[0].rerunPct).toBeNull();
  });
  it("by reason: counts, quantity and the share of first-time loads", () => {
    const rows = rerunByReason([L(), L(), L(), L(), L({ rerunReason: "uneven", inQty: 100 }), L({ rerunReason: "uneven", inQty: 50 }), L({ rerunReason: "damaged", inQty: 20 })]);
    expect(rows[0]).toMatchObject({ reason: "uneven", label: "Uneven result", loads: 2, qty: 150, pctOfFirstTime: 50 });
    expect(rows[1]).toMatchObject({ reason: "damaged", loads: 1, pctOfFirstTime: 25 });
  });
  it("an unknown reason code is shown as it is, never dropped", () => {
    expect(rerunByReason([L(), L({ rerunReason: "mystery" })])[0].label).toBe("mystery");
  });
  it("no re-runs means no rows", () => {
    expect(rerunByReason([L(), L()])).toEqual([]);
  });
});

describe("overall", () => {
  it("totals the period per unit with the overall re-run rate", () => {
    const o = overall([L({ inQty: 100, outQty: 90 }), L({ inQty: 100, outQty: 95 }), L({ rerunReason: "uneven", inQty: 90, outQty: 88 })]);
    expect(o).toMatchObject({ loads: 3, firstTime: 2, reruns: 1, rerunPct: 50 });
    expect(o.perUnit).toHaveLength(1);
    expect(o.perUnit[0]).toMatchObject({ inQty: 290, outQty: 273 });
  });
  it("is empty for no loads", () => {
    expect(overall([])).toMatchObject({ loads: 0, rerunPct: null, perUnit: [] });
  });
});
