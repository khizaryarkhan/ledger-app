import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { editionCreateGroups } from "@/lib/dyehouse-edition";
import {
  SUITE_MODULES, lockedBySuite, missingFromSuite, moduleChangeProblem, productOf, productSettings, suggestPlanName,
} from "@/lib/org-product";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const NEW_ORG = ["receivables", "payables", "studio", "accounting"]; // the database default

describe("Dyeing Suite", () => {
  it("brings every module it needs, turns Data Studio off and turns the edition on", () => {
    const s = productSettings("dyeing", NEW_ORG);
    expect(s.dyehouseEdition).toBe(true);
    expect([...s.enabledModules].sort()).toEqual([...SUITE_MODULES].sort());
    expect(productOf(s.dyehouseEdition, s.enabledModules)).toBe("dyeing");
    expect(missingFromSuite(s.enabledModules)).toEqual([]);
  });

  it("keeps extras already sold", () => {
    const { enabledModules } = productSettings("dyeing", [...NEW_ORG, "resources", "edi", "pax_console"]);
    expect(enabledModules).toEqual(expect.arrayContaining(["resources", "edi", "pax_console"]));
  });

  it("covers every form the edition's Create menu can offer", () => {
    const all = ["receivables", "payables", "studio", "accounting", "manufacturing", "resources", "pax_console", "edi", "customer_stock"];
    expect(editionCreateGroups([...SUITE_MODULES])).toEqual(editionCreateGroups(all));
  });

  it("going back to Standard takes no module away", () => {
    expect(productSettings("standard", [...SUITE_MODULES])).toEqual({
      enabledModules: expect.arrayContaining([...SUITE_MODULES]), dyehouseEdition: false,
    });
  });

  it("is not the suite without the switch, or without Dyeing", () => {
    expect(productOf(false, SUITE_MODULES)).toBe("standard");
    expect(productOf(true, NEW_ORG)).toBe("standard");
    expect(productOf(undefined, null)).toBe("standard");
  });

  it("refuses to remove a module it needs or to add Data Studio", () => {
    const full = [...SUITE_MODULES];
    for (const k of SUITE_MODULES) expect(moduleChangeProblem("dyeing", full, full.filter(m => m !== k)), k).toMatch(/needs/);
    expect(moduleChangeProblem("dyeing", full, [...full, "studio"])).toMatch(/not part/);
    expect(moduleChangeProblem("dyeing", full, [...full, "edi"])).toBeNull();
    expect(moduleChangeProblem("standard", full, [])).toBeNull();
  });

  it("still lets an incomplete older organisation be edited", () => {
    const older = ["customer_stock", "manufacturing", "accounting", "studio"];
    expect(missingFromSuite(older)).toEqual(["receivables", "payables"]);
    expect(moduleChangeProblem("dyeing", older, [...older, "payables"])).toBeNull();
    expect(moduleChangeProblem("dyeing", older, older.filter(m => m !== "studio"))).toBeNull();
    expect(lockedBySuite("dyeing", "studio", true)).toBe(false);
    expect(lockedBySuite("dyeing", "studio", false)).toBe(true);
    expect(lockedBySuite("dyeing", "payables", false)).toBe(false);
    expect(lockedBySuite("dyeing", "payables", true)).toBe(true);
  });

  it("suggests the plan name but never replaces a typed one", () => {
    expect(suggestPlanName("", "dyeing")).toBe("Dyeing Suite");
    expect(suggestPlanName("Subscription", "dyeing", "Subscription")).toBe("Dyeing Suite");
    expect(suggestPlanName("Dyeing Suite", "standard", "Subscription")).toBe("Subscription");
    expect(suggestPlanName("Gold, 3 machines", "dyeing")).toBe("Gold, 3 machines");
  });
});

describe("the server decides", () => {
  it("checks every module change against the product, and has no way to set the switch by itself", () => {
    const src = read("app/api/admin/organisations/[id]/modules/route.ts");
    expect(src).toContain("moduleChangeProblem(");
    expect(src).toContain("productSettings(");
    expect(src).not.toContain("body?.dyehouseEdition");
  });

  it("sets the product when an organisation is created", () => {
    for (const p of ["app/api/admin/organisations/route.ts", "app/api/admin/accounts/[id]/ensure-org/route.ts"]) {
      expect(read(p), p).toContain("productSettings(");
    }
  });
});
