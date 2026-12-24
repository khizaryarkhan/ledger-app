import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { colourRef } from "@/lib/dyeing/shades";

const src = (f: string) => readFileSync(f, "utf8");

describe("the colour standard on a printed paper", () => {
  it("says one number once when it was typed as both the code and the reference", () => {
    for (const colorRef of ["19-4052 TCX", "19-4052", "Pantone 19-4052 TCX"])
      expect(colourRef({ pantoneCode: "19-4052", pantoneSuffix: "TCX", matchAgainst: "pantone", colorRef })).toBe("Pantone 19-4052 TCX");
  });
  it("keeps a reference that says something else", () => {
    expect(colourRef({ pantoneCode: "19-4052", pantoneSuffix: "TCX", matchAgainst: "coloro", colorRef: "130-20-15" })).toBe("Pantone 19-4052 TCX · Coloro 130-20-15");
    expect(colourRef({ matchAgainst: "ral", colorRef: "5002" })).toBe("RAL 5002");
  });
});

describe("papers and links", () => {
  it.each(["components/dye-lots/challan-sheet.tsx", "components/customer-delivery-note.tsx", "components/customer-statement-sheet.tsx", "app/print/testing-report/[id]/page.tsx"])(
    "%s carries the sender's name", f => expect(src(f)).toContain("<PrintLetterhead"));
  it("paying from a bill or an invoice names that document", () => {
    expect(src("app/(app)/payables/bills/page.tsx").match(/&doc=/g)?.length).toBe(2);
    expect(src("app/(app)/accounting/transactions/[id]/page.tsx").match(/&doc=/g)?.length).toBe(2);
    expect(src("app/(app)/invoices/page.tsx")).toContain("&doc=");
  });
});
