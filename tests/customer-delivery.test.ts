import { describe, expect, it } from "vitest";
import { deliveryLineError, releaseFor, shareAvailability, shareKey } from "@/lib/dyeing/delivery";

const base = { finished: true, quality: "Passed" as const, outShare: 94, rerunTaken: 0, delivered: 0 };

describe("shareAvailability", () => {
  it("a finished, unchecked or passed load is fully deliverable", () => {
    expect(shareAvailability(base)).toEqual({ remaining: 94, available: 94, blocked: null });
    expect(shareAvailability({ ...base, quality: "None" }).available).toBe(94);
  });
  it("what re-runs took and earlier deliveries took are not available", () => {
    expect(shareAvailability({ ...base, rerunTaken: 40, delivered: 20 })).toEqual({ remaining: 34, available: 34, blocked: null });
  });
  it("a held, failed or unfinished load blocks delivery but still reports what is waiting", () => {
    expect(shareAvailability({ ...base, quality: "Hold" })).toEqual({ remaining: 94, available: 0, blocked: "hold" });
    expect(shareAvailability({ ...base, quality: "Failed" })).toMatchObject({ available: 0, blocked: "failed" });
    expect(shareAvailability({ ...base, finished: false })).toMatchObject({ available: 0, blocked: "unfinished" });
  });
  it("never goes negative", () => {
    expect(shareAvailability({ ...base, rerunTaken: 100 }).remaining).toBe(0);
  });
});

describe("releaseFor", () => {
  const lot = { loadedQty: 100, finalQty: 94, deliveredBefore: 0, releasedBefore: 0 };
  it("a part delivery frees its share of the loss as well as what went out", () => {
    const [r] = releaseFor([47], lot);
    expect(r).toBeCloseTo(50, 5);          // 47 x 100 / 94
    expect(r).toBeGreaterThan(47);
  });
  it("delivering everything frees everything that was loaded, exactly", () => {
    expect(releaseFor([94], lot)).toEqual([100]);
  });
  it("two part deliveries add back to exactly what was loaded", () => {
    const first = releaseFor([47], lot)[0];
    const second = releaseFor([47], { ...lot, deliveredBefore: 47, releasedBefore: first })[0];
    expect(first + second).toBeCloseTo(100, 6);
  });
  it("several lines of one lot split the total without losing a fraction", () => {
    const r = releaseFor([30, 30, 34], lot);
    expect(r.reduce((s, x) => s + x, 0)).toBeCloseTo(100, 6);
    expect(r).toHaveLength(3);
  });
  it("a gain frees less than went out, never negative", () => {
    const [r] = releaseFor([102], { loadedQty: 100, finalQty: 102, deliveredBefore: 0, releasedBefore: 0 });
    expect(r).toBeLessThanOrEqual(102);
    expect(r).toBeGreaterThanOrEqual(0);
    expect(r).toBeCloseTo(100, 5);
  });
  it("falls back to the quantity delivered when there is no yield to go by", () => {
    expect(releaseFor([10], { loadedQty: 0, finalQty: 0, deliveredBefore: 0, releasedBefore: 0 })).toEqual([10]);
  });
  it("does not free more than is left of what was loaded", () => {
    expect(releaseFor([94], { ...lot, deliveredBefore: 0, releasedBefore: 97 })).toEqual([3]);
  });
  it("has nothing to do with no lines or a zero quantity", () => {
    expect(releaseFor([], lot)).toEqual([]);
    expect(releaseFor([0], lot)).toEqual([0]);
  });
});

describe("deliveryLineError", () => {
  const avail = new Map([[shareKey("b1", "l1"), { available: 50, blocked: null as any, label: "Lot L1 (load PB-1)" }], [shareKey("b2", "l2"), { available: 10, blocked: "hold" as const, label: "Lot L2 (load PB-2)" }]]);
  it("accepts a quantity within what is available", () => {
    expect(deliveryLineError([{ batchId: "b1", lotId: "l1", qty: 50 }], avail)).toBeNull();
  });
  it("refuses nothing chosen, an unknown line, a duplicate, zero, too much and a held load", () => {
    expect(deliveryLineError([], avail)).toMatch(/at least one/);
    expect(deliveryLineError([{ batchId: "x", lotId: "y", qty: 1 }], avail)).toMatch(/finished/);
    expect(deliveryLineError([{ batchId: "b1", lotId: "l1", qty: 1 }, { batchId: "b1", lotId: "l1", qty: 1 }], avail)).toMatch(/twice/);
    expect(deliveryLineError([{ batchId: "b1", lotId: "l1", qty: 0 }], avail)).toMatch(/more than zero/);
    expect(deliveryLineError([{ batchId: "b1", lotId: "l1", qty: 51 }], avail)).toMatch(/only 50/);
    expect(deliveryLineError([{ batchId: "b2", lotId: "l2", qty: 5 }], avail)).toMatch(/on hold/);
  });
});
