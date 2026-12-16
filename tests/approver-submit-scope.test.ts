// The no-login approver link decides exactly the bills it was sent for, in its own organisation.
// Before 2026-12-16 the per-bill path updated whatever bill ids the request named, so one valid
// link could change any bill, in any organisation. Source-level, because the route needs a db.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync("app/api/approver/[token]/submit/route.ts", "utf8");

describe("approver link submit", () => {
  it("refuses a decision for a bill outside the link, and a bill decided twice", () => {
    expect(src).toMatch(/!allowed\.has\(d\.billId\)/);
    expect(src).toMatch(/size !== perBill\.length/);
  });
  it("scopes every bill read and write to the link's organisation", () => {
    const touches = src.match(/\.(?:update|from)\(apBills\)[\s\S]*?\.where\(([^;]*?)\)\s*[;:\n]/g) ?? [];
    expect(touches.length).toBeGreaterThanOrEqual(4);
    for (const t of touches) expect(t).toContain("eq(apBills.orgId, tokenRow.orgId)");
  });
});
