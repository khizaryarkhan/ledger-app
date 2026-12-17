// Tax for lines that carry a single flat rate, rounded the way a VAT return is worked out:
// once per rate on the document's total, not once per line.
//
// Why: rounding each line separately lets a document's tax drift from "net x rate" by a penny
// per awkward line, and a 28-invoice batch came out 3p away from the source books. The document
// total is now exact; any difference is put on the LAST line of that rate so the lines still add
// up to it, and downstream code that reads per-line tax keeps working unchanged.
//
// Pure: no database, no clock.

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

export interface FlatTaxInput { amount: number; pct: number }
export interface FlatTaxResult { net: number; tax: number }

export function settleFlatTax(items: readonly FlatTaxInput[], pricing: "exclusive" | "inclusive"): FlatTaxResult[] {
  const out: FlatTaxResult[] = items.map(({ amount, pct }) => {
    if (!pct) return { net: round2(amount), tax: 0 };
    const net = pricing === "inclusive" ? round2(amount / (1 + pct / 100)) : round2(amount);
    const tax = pricing === "inclusive" ? round2(amount - net) : round2((net * pct) / 100);
    return { net, tax };
  });

  const groups = new Map<number, number[]>();
  items.forEach((it, i) => { if (it.pct) groups.set(it.pct, [...(groups.get(it.pct) ?? []), i]); });

  for (const [pct, idx] of groups) {
    if (idx.length < 2) continue; // one line: its own rounding already is the document's
    const last = idx[idx.length - 1];
    if (pricing === "exclusive") {
      const target = round2((idx.reduce((s, i) => s + out[i].net, 0) * pct) / 100);
      const have = round2(idx.reduce((s, i) => s + out[i].tax, 0));
      out[last] = { ...out[last], tax: round2(out[last].tax + (target - have)) };
    } else {
      const gross = round2(idx.reduce((s, i) => s + items[i].amount, 0));
      const targetNet = round2(gross / (1 + pct / 100));
      const haveNet = round2(idx.reduce((s, i) => s + out[i].net, 0));
      const net = round2(out[last].net + (targetNet - haveNet));
      out[last] = { net, tax: round2(items[last].amount - net) };
    }
  }
  return out;
}
