import { describe, expect, it } from "vitest";
import { inProcess, isActive, periodError, statementRow, totalsByUom, type LotMovementSums } from "@/lib/dyeing/statement";

const M = (over: Partial<LotMovementSums> = {}): LotMovementSums => ({ lotId: "l1", opening: 0, received: 0, converted: 0, other: 0, released: 0, deliveredOut: 0, ...over });
const isDay = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

describe("statementRow", () => {
  it("closing is opening + received + converted - what delivered goods took off the lot", () => {
    const r = statementRow(M({ opening: 100, received: 1000, released: 494.736842, deliveredOut: 470 }));
    expect(r.closing).toBeCloseTo(605.263158, 5);
  });
  it("the loss is the released share that was not handed back", () => {
    const r = statementRow(M({ received: 1000, released: 494.736842, deliveredOut: 470 }));
    expect(r.deliveredOut).toBe(470);
    expect(r.loss).toBeCloseTo(24.736842, 5);
  });
  it("delivered plus loss is exactly what the lot gave up", () => {
    const r = statementRow(M({ received: 1000, released: 500, deliveredOut: 470 }));
    expect(r.deliveredOut + r.loss).toBeCloseTo(500, 6);
  });
  it("converted lots count in the closing figure, in and out", () => {
    expect(statementRow(M({ opening: 500, converted: -200 })).closing).toBe(300);
    expect(statementRow(M({ converted: 200 })).closing).toBe(200);
  });
  it("any other movement stays in the arithmetic rather than being hidden", () => {
    expect(statementRow(M({ received: 100, other: -5 })).closing).toBe(95);
  });
  it("says whether a row matches what the lot holds", () => {
    expect(statementRow(M({ received: 100 }), 100).balances).toBe(true);
    expect(statementRow(M({ received: 100 }), 90).balances).toBe(false);
    expect(statementRow(M({ received: 100 })).balances).toBe(true);
  });
  it("a delivery with no lines to explain it is all loss, never negative", () => {
    const r = statementRow(M({ received: 100, released: 40, deliveredOut: 0 }));
    expect(r.loss).toBe(40);
    expect(statementRow(M({ released: 10, deliveredOut: 12 })).loss).toBe(0);
  });
});

describe("totalsByUom", () => {
  const row = (uom: string | null, over: Partial<LotMovementSums>) => ({ ...statementRow(M(over)), uom });
  it("adds within a unit and never across units", () => {
    const t = totalsByUom([row("kg", { received: 100 }), row("kg", { received: 50, released: 20, deliveredOut: 18 }), row("m", { received: 7 })]);
    expect(t).toHaveLength(2);
    const kg = t.find(x => x.uom === "kg")!;
    expect(kg.received).toBe(150); expect(kg.delivered).toBe(18); expect(kg.loss).toBe(2); expect(kg.closing).toBe(130);
    expect(t.find(x => x.uom === "m")!.closing).toBe(7);
  });
});

describe("isActive", () => {
  it("leaves out a lot that held and moved nothing", () => {
    expect(isActive(statementRow(M()))).toBe(false);
    expect(isActive(statementRow(M({ opening: 5 })))).toBe(true);
    expect(isActive(statementRow(M({ received: 5 })))).toBe(true);
    expect(isActive(statementRow(M({ released: 3, deliveredOut: 3 })))).toBe(true);
  });
});

describe("periodError", () => {
  it("needs two real days in order", () => {
    expect(periodError("2026-12-01", "2026-12-31", isDay)).toBeNull();
    expect(periodError("2026-12-01", "2026-12-01", isDay)).toBeNull();
    expect(periodError("2026-12-31", "2026-12-01", isDay)).toMatch(/after/);
    expect(periodError("x", "2026-12-01", isDay)).toMatch(/real days/);
  });
});

describe("inProcess", () => {
  it("splits what is held into awaiting, planned, running and finished", () => {
    const p = inProcess({ remaining: 1000, planned: 200, running: 300, finishedLoaded: 400, released: 0 });
    expect(p).toEqual({ awaiting: 100, planned: 200, running: 300, finished: 400, unexplained: 0 });
  });
  it("what deliveries already freed is no longer waiting in a finished load", () => {
    const p = inProcess({ remaining: 505.263158, planned: 0, running: 0, finishedLoaded: 1000, released: 494.736842 });
    expect(p.finished).toBeCloseTo(505.263158, 5);
    expect(p.awaiting).toBe(0);
  });
  it("a fully delivered lot has nothing in process", () => {
    expect(inProcess({ remaining: 0, planned: 0, running: 0, finishedLoaded: 1000, released: 1000 })).toEqual({ awaiting: 0, planned: 0, running: 0, finished: 0, unexplained: 0 });
  });
  it("a lot with no loads is all awaiting processing", () => {
    expect(inProcess({ remaining: 750, planned: 0, running: 0, finishedLoaded: 0, released: 0 }).awaiting).toBe(750);
  });
  it("parts that add up to more than is held are reported, not hidden", () => {
    const p = inProcess({ remaining: 100, planned: 80, running: 50, finishedLoaded: 0, released: 0 });
    expect(p.unexplained).toBe(30);
    expect(p.awaiting).toBe(0);
  });
});
