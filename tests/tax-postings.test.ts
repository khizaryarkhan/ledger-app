import { describe, expect, it } from "vitest";
import { calcLineTax, taxPostings, type TaxCodeRates } from "@/lib/accounting/tax-engine";

const code = (...rates: number[]): TaxCodeRates => ({ id: "c", name: "GST", treatment: "standard", compound: false, components: rates.map((rate, i) => ({ componentId: `c${i}`, name: `Part ${i}`, rate, sequence: i, salesAccountId: `acc${i}`, purchaseAccountId: null })) });
const coded = (amount: number, c: TaxCodeRates) => { const r = calcLineTax(amount, "exclusive", c, true); return { tax: r.taxTotal, taxComponents: r.componentAmounts }; };
const total = (p: ReturnType<typeof taxPostings>) => Math.round((p.control + p.components.reduce((s, c) => s + c.amount, 0)) * 100) / 100;

describe("tax a document posts", () => {
  it("a tax rate goes to the one sales tax account", () => expect(taxPostings([{ tax: 18, taxComponents: [] }])).toEqual({ components: [], control: 18 }));
  it("a tax code goes to each component's own account", () => expect(taxPostings([coded(100, code(9, 9))]).components.map(c => [c.accountId, c.amount])).toEqual([["acc0", 9], ["acc1", 9]]));
  it("a document may hold both: neither is lost", () => { const p = taxPostings([coded(100, code(9, 9)), { tax: 5, taxComponents: [] }]); expect(p.control).toBe(5); expect(total(p)).toBe(23); });
  it("two halves rounded apart still equal the line's tax, so the entry balances", () => {
    const l = coded(0.5, code(9, 9));
    expect(l.tax).toBe(0.09); expect(total(taxPostings([l]))).toBe(0.09);
    const many = [0.5, 1.5, 7.77, 33.33].map(a => coded(a, code(8.75, 8.75)));
    expect(total(taxPostings(many))).toBe(Math.round(many.reduce((s, x) => s + x.tax, 0) * 100) / 100);
  });
  it("no tax posts nothing", () => expect(taxPostings([coded(100, { ...code(9), treatment: "exempt" })])).toEqual({ components: [], control: 0 }));
});
