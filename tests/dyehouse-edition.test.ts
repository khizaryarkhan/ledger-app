import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EDITION_WORKSPACES, editionCreateGroups, editionHome, isDyehouseEdition } from "@/lib/dyehouse-edition";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const ALL = ["customer_stock", "manufacturing", "accounting", "receivables", "payables"];
const hrefs = (modules: string[]) => editionCreateGroups(modules).flatMap(g => g.items.map(i => i.href));

describe("Dyehouse edition", () => {
  it("needs both the switch and the Co-Manufacturer module", () => {
    expect(isDyehouseEdition(true, ALL)).toBe(true);
    expect(isDyehouseEdition(false, ALL)).toBe(false);
    expect(isDyehouseEdition(true, ["receivables"])).toBe(false);
    expect(isDyehouseEdition(undefined, undefined)).toBe(false);
  });

  it("keeps only the Co-Manufacturer and Accounting tabs and lands on the dyehouse", () => {
    expect(EDITION_WORKSPACES).toEqual(["processing", "accounting"]);
    expect(editionHome(ALL)).toBe("/supply-chain/dyehouse");
    expect(editionHome(["customer_stock"])).toBe("/supply-chain/customer-stock");
  });

  it("offers no form whose module is off", () => {
    expect(hrefs(ALL)).toContain("/accounting/new/Payment");
    expect(hrefs(["customer_stock"])).toEqual(["/customers?new=1", "/payables/suppliers?new=1"]);
  });

  it("offers no Supply Chain or estimate forms", () => {
    for (const h of ["/supply-chain/bom?new=1", "/supply-chain?new=1", "/accounting/new/SalesOrder", "/accounting/new/Estimate"]) {
      expect(hrefs(ALL), h).not.toContain(h);
    }
  });

  it("is wired into the menus and the landing page, and only a platform admin can set it", () => {
    expect(read("components/use-workspaces.ts")).toContain("isDyehouseEdition(");
    expect(read("components/create-menu.tsx")).toContain("editionCreateGroups(");
    expect(read("app/(app)/layout.tsx")).toContain("editionHome(");
    expect(read("app/api/admin/organisations/[id]/modules/route.ts")).toContain("requirePlatformAdmin()");
    expect(read("app/api/org/settings/route.ts")).not.toMatch(/dyehouseEdition\s*=\s*body/);
  });
});
