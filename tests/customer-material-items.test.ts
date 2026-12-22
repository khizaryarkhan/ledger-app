import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// A customer's material is an item, but never one you trade. These guards pin where it is kept out: the ordinary item lists every picker
// reads, the stock reports, and the Products register, while the Co-Manufacturer screens can still ask for it.

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("a customer's material never becomes one of our items", () => {
  it("the server refuses releasing it, changing its type, or buying and selling it", () => {
    const route = read("app/api/inventory/items/[id]/route.ts");
    expect(route).toMatch(/existing\.customerMaterial && \(b\.customerMaterial === false \|\| changingKind \|\| b\.canBeSold === true \|\| b\.canBePurchased === true\)/);
    expect(route).not.toMatch(/set\.customerMaterial = b\.customerMaterial/);
    expect(read("components/customer-stock/materials.tsx")).not.toContain("customerMaterial: false");
  });

  it("one of our items cannot be turned into a customer's material either", () => {
    const route = read("app/api/inventory/items/[id]/route.ts");
    expect(route).not.toContain("set.customerMaterial");
    expect(route).toMatch(/b\.customerMaterial === true && !existing\.customerMaterial\) \{\s*return bad\(/);
    expect(read("components/customer-stock/materials.tsx")).not.toContain("PATCH");
  });
});

describe("customer materials stay out of ordinary item lists", () => {
  const items = read("app/api/inventory/items/route.ts");

  it("the inventory item list leaves them out unless asked for", () => {
    expect(items).toMatch(/customerMaterial/);
    expect(items).toMatch(/cm === "only" \? eq\(apItems\.customerMaterial, true\)/);
    expect(items).toMatch(/eq\(apItems\.customerMaterial, false\)/);
  });

  it("the accounting item list used by document forms leaves them out", () => {
    const acc = read("app/api/accounting/[entity]/route.ts");
    expect(acc).toMatch(/params\.entity === "items"[\s\S]{0,120}customerMaterial, false/);
  });

  it("stock reports, reorder suggestions and the inventory dashboard leave them out", () => {
    for (const f of ["app/api/inventory/reports/route.ts", "app/api/inventory/reorder-suggestions/route.ts", "app/api/inventory/dashboard/route.ts"]) {
      expect(read(f), f).toMatch(/customerMaterial, false/);
    }
  });

  it("a customer material has one creation path: stocked, never traded, built from picks", () => {
    expect(items).toMatch(/b\?\.customerMaterial === true\) return bad\(/);
    expect(items).not.toMatch(/customerMaterial: true/);
    const server = read("lib/dyeing/material-spec-server.ts");
    expect(server).toMatch(/customerMaterial: true, productType: "RawMaterial"/);
    expect(server).toMatch(/canBeSold: false, canBePurchased: false/);
    expect(server).toContain("specName(spec)");
  });
});

describe("the Co-Manufacturer screens ask for them", () => {
  it("receiving customer goods and service rates read the customer-material list", () => {
    expect(read("components/customer-stock/receive-drawer.tsx")).toContain("customerMaterial=only");
    expect(read("components/customer-stock/rates-drawer.tsx")).toContain("customerMaterial=only");
    // Customer materials is the Products & Services register in its customer mode, so it cannot drift from it.
    expect(read("components/customer-stock/materials.tsx")).toContain("<ProductsRegister customerMaterials />");
    expect(read("components/products-register.tsx")).toContain("customerMaterial=only");
  });

  it("the migration is additive: one boolean, false for every existing item", () => {
    const sql = read("db/migrations/0169_customer_material_items.sql");
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS "customer_material" boolean NOT NULL DEFAULT false/);
    expect(sql).not.toMatch(/DROP|DELETE|UPDATE/i);
  });
});
