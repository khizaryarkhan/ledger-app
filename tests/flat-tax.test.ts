import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { settleFlatTax } from "@/lib/accounting/flat-tax";

const sum = (xs: number[]): number => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

describe("flat tax is settled once per rate on the document total", () => {
  it("removes the penny that per-line rounding adds", () => {
    // 3 x 0.10 at 5%: each line's tax rounds to 0.01 (0.03 in all); on the total it is 0.015 -> 0.02.
    const lines = [0.1, 0.1, 0.1].map((amount) => ({ amount, pct: 5 }));
    const r = settleFlatTax(lines, "exclusive");
    expect(sum(r.map((x) => x.tax))).toBe(0.02);
    expect(sum(r.map((x) => x.net))).toBe(0.3);
  });

  it("matches net x rate on the total for awkward lines", () => {
    const amounts = [10.1, 20.3, 5.55, 7.77, 3.33];
    const r = settleFlatTax(amounts.map((amount) => ({ amount, pct: 20 })), "exclusive");
    const total = sum(amounts);
    expect(sum(r.map((x) => x.tax))).toBe(Math.round(total * 20) / 100);
  });

  it("settles each rate on its own and leaves untaxed lines alone", () => {
    const r = settleFlatTax([
      { amount: 100, pct: 20 }, { amount: 50.55, pct: 5 }, { amount: 49.45, pct: 5 }, { amount: 30, pct: 0 },
    ], "exclusive");
    expect(r[0].tax).toBe(20);
    expect(sum([r[1].tax, r[2].tax])).toBe(5);
    expect(r[3]).toEqual({ net: 30, tax: 0 });
  });

  it("a single line is unchanged, and net plus tax always equals the amount when inclusive", () => {
    expect(settleFlatTax([{ amount: 33.33, pct: 20 }], "exclusive")).toEqual([{ net: 33.33, tax: 6.67 }]);
    const inc = settleFlatTax([{ amount: 10.01, pct: 20 }, { amount: 20.02, pct: 20 }, { amount: 5.03, pct: 20 }], "inclusive");
    [10.01, 20.02, 5.03].forEach((gross, i) => expect(sum([inc[i].net, inc[i].tax])).toBe(gross));
    expect(sum(inc.map((x) => x.net))).toBe(Math.round((35.06 / 1.2) * 100) / 100);
  });

  it("is what posting uses for flat-rate lines", () => {
    const src = readFileSync("lib/accounting/documents.ts", "utf8");
    expect(src).toContain("settleFlatTax(");
    expect(src).not.toMatch(/round2\(net \* pct \/ 100\)/);
  });
});
