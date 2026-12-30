import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { causeBreakdown, judge, missCause, rftBy, rftOverall, rftTrend, type RftLoad } from "@/lib/dyeing/rft";
import { RERUN_REASONS, isRerunReason } from "@/lib/dyeing/loss";

let n = 0;
const L = (o: Partial<RftLoad> = {}): RftLoad => ({
  id: `l${++n}`, workCentreId: "m1", machine: "Winch 1", formulaCode: null, formulaLabel: null, customerId: "c1", customerName: "Customer One",
  uom: "kg", outQty: 100, endedDay: "2026-12-10", rerunReasons: [], everFailed: false, quality: "None", ...o,
});

describe("judge: was a first-time load right first time?", () => {
  it("is right with no re-run and no failed check", () => {
    expect(judge(L())).toBe("right");
    expect(judge(L({ quality: "Passed" }))).toBe("right");
  });
  it("is a miss when it was run again", () => {
    expect(judge(L({ rerunReasons: ["uneven"] }))).toBe("miss");
  });
  it("is a miss when a check failed and nothing has been run again yet", () => {
    expect(judge(L({ everFailed: true, quality: "Failed" }))).toBe("miss");
  });
  it("is still a miss when a failed check was later cleared by a pass: it needed a correction", () => {
    expect(judge(L({ everFailed: true, quality: "Passed" }))).toBe("miss");
  });
  it("is pending, counted neither way, while only on hold", () => {
    expect(judge(L({ quality: "Hold" }))).toBe("pending");
  });
  it("a miss wins over a hold", () => {
    expect(judge(L({ quality: "Hold", rerunReasons: ["off_target"] }))).toBe("miss");
  });
});

describe("missCause", () => {
  it("is the reason of the first re-run", () => {
    expect(missCause(L({ rerunReasons: ["recipe_error", "uneven"] }))).toBe("recipe_error");
  });
  it("is check_failed when a check failed and there is no re-run", () => {
    expect(missCause(L({ everFailed: true }))).toBe("check_failed");
  });
  it("is null for a load that was right or is pending", () => {
    expect(missCause(L())).toBeNull();
    expect(missCause(L({ quality: "Hold" }))).toBeNull();
  });
});

describe("rftOverall", () => {
  it("is right loads over judged loads, and keeps pending apart", () => {
    const o = rftOverall([L(), L(), L(), L({ rerunReasons: ["uneven"] }), L({ quality: "Hold" })]);
    expect(o).toMatchObject({ firstTime: 5, judged: 4, right: 3, misses: 1, pending: 1, rftPct: 75 });
  });
  it("counts a load run again twice as ONE miss", () => {
    const o = rftOverall([L(), L({ rerunReasons: ["uneven", "uneven"] })]);
    expect(o).toMatchObject({ judged: 2, misses: 1, rftPct: 50 });
  });
  it("gives no percentage when nothing has been judged", () => {
    expect(rftOverall([]).rftPct).toBeNull();
    expect(rftOverall([L({ quality: "Hold" })]).rftPct).toBeNull();
  });
  it("is also given by quantity, per unit, never adding kg to metres", () => {
    const o = rftOverall([L({ outQty: 300 }), L({ outQty: 100, rerunReasons: ["damaged"] }), L({ uom: "m", outQty: 50 })]);
    const kg = o.perUnit.find(u => u.uom === "kg")!, m = o.perUnit.find(u => u.uom === "m")!;
    expect(kg).toMatchObject({ judgedQty: 400, rightQty: 300, rftPct: 75 });
    expect(m).toMatchObject({ judgedQty: 50, rightQty: 50, rftPct: 100 });
  });
});

describe("rftBy", () => {
  const loads = [
    L({ workCentreId: "a", machine: "Winch A" }), L({ workCentreId: "a", machine: "Winch A", rerunReasons: ["uneven"] }),
    L({ workCentreId: "b", machine: "Winch B" }),
  ];
  it("groups by machine with the same rule as the headline", () => {
    const rows = rftBy(loads, "machine");
    expect(rows.find(r => r.label === "Winch A")).toMatchObject({ judged: 2, right: 1, misses: 1, rftPct: 50 });
    expect(rows.find(r => r.label === "Winch B")).toMatchObject({ judged: 1, right: 1, rftPct: 100 });
  });
  it("names loads with no formula and no customer instead of dropping them", () => {
    expect(rftBy([L({ customerId: null, customerName: null })], "customer")[0].label).toBe("Our own stock");
    expect(rftBy([L()], "formula")[0].label).toBe("No formula");
  });
  it("lists the worst first, so the exception is at the top", () => {
    expect(rftBy(loads, "machine")[0].label).toBe("Winch A");
  });
});

describe("causeBreakdown", () => {
  it("counts each miss once under its cause, with the share of all misses and its group", () => {
    const rows = causeBreakdown([
      L({ rerunReasons: ["uneven"] }), L({ rerunReasons: ["uneven"] }), L({ rerunReasons: ["goods_fault"] }), L({ everFailed: true }), L(),
    ]);
    expect(rows[0]).toMatchObject({ cause: "uneven", loads: 2, sharePct: 50, group: "process" });
    expect(rows.find(r => r.cause === "goods_fault")).toMatchObject({ loads: 1, group: "goods" });
    expect(rows.find(r => r.cause === "check_failed")).toMatchObject({ loads: 1, label: "Failed a check" });
    expect(rows.reduce((s, r) => s + r.loads, 0)).toBe(4);
  });
  it("labels an unknown reason as it was stored rather than hiding it", () => {
    expect(causeBreakdown([L({ rerunReasons: ["mystery"] })])[0].label).toBe("mystery");
  });
});

describe("rftTrend", () => {
  it("is by month of the day the first-time load finished, oldest first", () => {
    const t = rftTrend([L({ endedDay: "2026-12-01", rerunReasons: ["uneven"] }), L({ endedDay: "2026-11-30" }), L({ endedDay: "2026-12-20" })]);
    expect(t.map(x => x.month)).toEqual(["2026-11", "2026-12"]);
    expect(t[1]).toMatchObject({ judged: 2, right: 1, rftPct: 50 });
  });
});

describe("cause codes", () => {
  it("keeps the four original reasons and adds the specific causes, each short enough for the column", () => {
    for (const k of ["off_target", "uneven", "damaged", "other", "recipe_error", "machine_fault", "contamination", "goods_fault"]) {
      expect(isRerunReason(k), k).toBe(true);
      expect(k.length, k).toBeLessThanOrEqual(16);
    }
    expect(Object.keys(RERUN_REASONS).at(-1)).toBe("other");
  });
  it("does not accept an inherited property name as a reason", () => {
    expect(isRerunReason("constructor")).toBe(false);
    expect(isRerunReason("toString")).toBe(false);
  });
});

describe("source guards", () => {
  const server = readFileSync("lib/dyeing/rft-server.ts", "utf8");
  const pure = readFileSync("lib/dyeing/rft.ts", "utf8");
  it("the server half only reads and never touches the ledger", () => {
    expect(server).not.toMatch(/\.(insert|update|delete)\(/);
    expect(server).not.toMatch(/lib\/accounting|postDocument|postJournalEntry/);
  });
  it("every query is scoped to the organisation", () => {
    expect((server.match(/orgId/g) ?? []).length).toBeGreaterThan(4);
  });
  it("the rules import nothing that touches a database", () => {
    expect(pure).not.toMatch(/from "@\/db|drizzle/);
  });
  it("the load report carries the RFT figures", () => {
    expect(readFileSync("lib/dyeing/reports-server.ts", "utf8")).toMatch(/rftReport\(/);
  });
});

describe("RFT by shade, colour and operator", () => {
  const loads = [
    L({ shadeId: "s1", shade: "Midnight", colour: "navy", depth: "dark", operator: "Ali  Khan" }),
    L({ shadeId: "s2", shade: "Ink", colour: "navy", depth: "dark", operator: "ali khan", rerunReasons: ["uneven"] }),
    L({ shadeId: "s3", shade: "Sky", depth: "light" }), L(),
  ];
  it("keeps two shades apart but adds them up under their colour and depth", () => {
    expect(rftBy(loads, "shade").find(r => r.key === "s2")).toMatchObject({ label: "Ink", sub: "Customer One \u00b7 dark", rftPct: 0 });
    expect(rftBy(loads, "colour").find(r => r.label === "Dark navy")).toMatchObject({ firstTime: 2, rftPct: 50 });
    expect(rftBy(loads, "colour").map(r => r.label)).toContain("Light colour not set");
  });
  it("reads one person typed two ways as one, and says when nobody was recorded", () => {
    expect(rftBy(loads, "operator").map(r => [r.label, r.firstTime])).toEqual([["Ali Khan", 2], ["Nobody recorded", 2]]);
  });
});
