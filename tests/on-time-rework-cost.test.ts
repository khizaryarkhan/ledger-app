import { describe, expect, it } from "vitest";
import { daysLate, onTimeStatus, score } from "@/lib/dyeing/on-time";
import { reworkCost, topUpCost, type ReworkBatch } from "@/lib/dyeing/rework-cost";

const facts = (over: Partial<Parameters<typeof onTimeStatus>[0]> = {}) => ({ expectedDate: "2026-12-10", finalDate: null, labDip: null, labDipApprovedOn: null, ...over });

describe("on-time delivery", () => {
  it("judges the last delivery against the Expected Completion Date", () => {
    expect(onTimeStatus(facts({ finalDate: "2026-12-10" }), "2026-12-20")).toBe("on_time");
    expect(onTimeStatus(facts({ finalDate: "2026-12-11" }), "2026-12-20")).toBe("late");
    expect(onTimeStatus(facts(), "2026-12-11")).toBe("overdue");
    expect(onTimeStatus(facts(), "2026-12-10")).toBe("open");
    expect(onTimeStatus(facts({ expectedDate: null }), "2026-12-20")).toBe("no_date");
    expect(daysLate("2026-11-30", "2026-12-02")).toBe(2);
  });

  it("sets a customer's lab dip hold apart from our own delay", () => {
    expect(onTimeStatus(facts({ labDip: "pending" }), "2026-12-05")).toBe("open");
    expect(onTimeStatus(facts({ labDip: "pending" }), "2026-12-15")).toBe("held");
    expect(onTimeStatus(facts({ finalDate: "2026-12-20", labDip: "approved", labDipApprovedOn: "2026-12-12" }), "2026-12-25")).toBe("held");
    expect(onTimeStatus(facts({ finalDate: "2026-12-20", labDip: "approved", labDipApprovedOn: "2026-12-08" }), "2026-12-25")).toBe("late");
    expect(onTimeStatus(facts({ finalDate: "2026-12-09", labDip: "approved", labDipApprovedOn: "2026-12-12" }), "2026-12-25")).toBe("on_time");
  });

  it("scores only lots whose outcome is ours and known", () => {
    expect(score(["on_time", "late", "overdue", "on_time", "held", "open", "no_date"])).toMatchObject({ judged: 4, pct: 50 });
    expect(score(["held"]).pct).toBeNull();
  });
});

const batch = (over: Partial<ReworkBatch> = {}): ReworkBatch => ({ rerun: false, returned: false, fault: null, charge: false, ingredientCost: 100, serviceCost: 20, topUpCost: 0, topUps: 0, ...over });

describe("cost of rework", () => {
  it("separates preventable cost from the customer's own fault", () => {
    const c = reworkCost([
      batch({ topUps: 2, topUpCost: 15 }), batch({ rerun: true }), batch({ rerun: true, returned: true, fault: "dyer" }),
      batch({ returned: true, fault: "exporter", charge: true }), batch({ returned: true, fault: "review", ingredientCost: null, serviceCost: null }),
    ]);
    expect(c.total).toBe(480);
    expect(c.topUps).toEqual({ batches: 1, additions: 2, cost: 15, uncosted: 0 });
    expect(c.redo.cost).toBe(120);
    expect(c.preventable).toBe(255);
    expect(c.exporter.cost).toBe(120);
    expect(c.charged.batches).toBe(1);
    expect(c.undecided.uncosted).toBe(1);
  });

  it("prices a top-up as its share of what the batch issued", () => {
    expect(topUpCost([{ itemId: "salt", qty: 2 }], [{ itemId: "salt", qty: -10, cost: -50 }, { itemId: "dye", qty: -1, cost: -90 }])).toBe(10);
    expect(topUpCost([{ itemId: "salt", qty: 2 }], [])).toBe(0);
  });
});

// A page missing from the workspace list opens under Supply Chain's menu instead of Co-Manufacturer's.
describe("co-manufacturer pages open in their own workspace", () => {
  it("lists every customer_stock page", async () => {
    const { readFileSync } = await import("node:fs");
    const { PAGE_OWNERS } = await import("@/lib/modules");
    const nav = readFileSync("components/use-workspaces.ts", "utf8");
    const missing = PAGE_OWNERS.filter(r => r.owner === "customer_stock").map(r => r.path).filter(p => !nav.includes(`"${p}"`));
    expect(missing).toEqual([]);
  });
});
