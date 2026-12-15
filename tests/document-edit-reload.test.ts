import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Reopening a posted document and saving it re-posts it from what the form
 * loaded. Anything the save SENDS but the loader does not READ BACK silently
 * changes the document on an unrelated edit: an inclusive-pricing invoice came
 * back exclusive (tax added on top), and a line taxed through a native tax code
 * came back with no tax at all. This pins that the loader restores them.
 */
const src = readFileSync(join(__dirname, "..", "components", "new-document-form.tsx"), "utf8");
const loader = src.slice(src.indexOf("Reopening must restore HOW amounts were entered"));

describe("editing a saved document restores everything the save sends", () => {
  it("restores the inclusive / exclusive pricing mode", () => {
    expect(loader).toMatch(/setPricing\(p\.pricing === "inclusive"/);
  });

  it("restores each line's native tax code and sales SKU", () => {
    expect(loader).toMatch(/taxCodeId:\s*l\.taxCodeId/);
    expect(loader).toMatch(/skuId:\s*l\.skuId/);
  });

  it("the save still sends the same fields (so the pair stays in step)", () => {
    expect(src).toMatch(/payload\.pricing = pricing/);
    expect(src).toMatch(/taxCodeId: l\.taxCodeId \|\| null/);
    expect(src).toMatch(/skuId: l\.skuId \|\| null/);
  });
});
