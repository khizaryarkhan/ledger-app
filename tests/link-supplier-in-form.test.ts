import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { unlinkedItems } from "@/lib/inventory/sourcing";

const items = [
  { id: "dye", name: "Reactive Blue", productType: "RawMaterial", sourcingPolicy: "restricted" },
  { id: "salt", name: "Salt", productType: "RawMaterial", sourcingPolicy: "restricted" },
  { id: "any", name: "Tape", productType: "RawMaterial", sourcingPolicy: "open" },
  { id: "wip", name: "Half-made", productType: "WorkInProgress", sourcingPolicy: "restricted" },
  { id: "off", name: "Not bought", productType: "RawMaterial", sourcingPolicy: "restricted", canBePurchased: false },
];

describe("items a purchase form offers to link", () => {
  it("are the purchasable, restricted ones this supplier has no link for", () => {
    expect(unlinkedItems(items, new Set(["dye"])).map(i => i.id)).toEqual(["salt"]);
  });
  it("the form puts the item on the line only through the link drawer", () => {
    const src = readFileSync("components/new-document-form.tsx", "utf8");
    expect(src).toContain("if (notLinked.some(x => x.id === itemId)) { setLinking(");
    expect(src).toContain("onSaved={onSupplierLinked}");
  });
});
