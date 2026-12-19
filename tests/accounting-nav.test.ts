import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";

// The Accounting sidebar links to screens that live under other modules'
// URLs (Invoices, Bills, Shipping, Goods Receipts, Customers, ...). Landing on
// such a URL must NOT snap the sidebar into the module that owns it — that bug
// has now bitten Customers, Stock Status and Products & Services. Every
// Accounting nav link outside /accounting therefore has to be named in
// `isSharedEntity` carve-out (components/use-workspaces.ts, shared by the
// sidebar and the top-bar module tabs).

const src = readFileSync(join(process.cwd(), "components/sidebar.tsx"), "utf8");
const hookSrc = readFileSync(join(process.cwd(), "components/use-workspaces.ts"), "utf8");
const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to));

const navBlock = between(src, "const accountingSections", "const batchSections");
const sharedBlock = between(hookSrc, "const isSharedEntity", "const pathDepartment");
const hrefs = [...navBlock.matchAll(/href:\s*"([^"]+)"/g)].map((m) => m[1]);

describe("Accounting sidebar", () => {
  it("found its links", () => {
    expect(hrefs.length).toBeGreaterThan(10);
  });

  it("every link to another module's URL is carved out of department switching", () => {
    const unguarded = hrefs
      .filter((h) => !h.startsWith("/accounting"))
      .filter((h) => !sharedBlock.includes(`"${h}"`));
    expect(unguarded).toEqual([]);
  });

  it("leads with the Dashboard, ahead of every group", () => {
    expect(navBlock.indexOf('"/accounting/dashboard"')).toBeGreaterThan(-1);
    expect(navBlock.indexOf('"/accounting/dashboard"')).toBeLessThan(navBlock.indexOf('label: "Operations"'));
  });

  it("groups are Operations, Sales, Purchases, Insights, Setup — the old Ledger group is gone", () => {
    const order = ["Operations", "Sales", "Purchases", "Insights", "Setup"].map((l) => navBlock.indexOf(`label: "${l}"`));
    expect(order.every((i) => i > -1)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(navBlock).not.toContain('label: "Ledger"');
  });
});
