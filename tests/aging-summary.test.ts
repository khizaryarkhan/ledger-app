import { describe, expect, it } from "vitest";
import { groupAging, grandTotals } from "@/lib/accounting/aging-summary";

const row = (o: Partial<Parameters<typeof groupAging>[0][number]>) =>
  ({ party: "Acme", partyId: "p1", project: "", docNumber: "INV-1", bucket: "current" as const, open: 10, ...o });

describe("aging summary", () => {
  it("groups by customer, one line per project, and totals each block", () => {
    const g = groupAging([
      row({ project: "P1", bucket: "1-30", open: 100 }), row({ project: "P1", bucket: "31-60", open: 50 }),
      row({ project: "P2", bucket: "current", open: 25.5 }),
      row({ party: "Zed", partyId: "p2", bucket: "90+", open: 7 }),
    ]);
    expect(g.map((x) => x.name)).toEqual(["Acme", "Zed"]);
    expect(g[0].lines.map((l) => l.label)).toEqual(["P1", "P2"]);
    expect(g[0].lines[0].amounts).toMatchObject({ "1-30": 100, "31-60": 50, total: 150 });
    expect(g[0].totals).toMatchObject({ current: 25.5, "1-30": 100, total: 175.5 });
  });
  it("lists an invoice with no project on its own line so nothing hides inside a total", () => {
    const g = groupAging([row({ docNumber: "INV-9", open: 5 }), row({ docNumber: "INV-2", open: 6 })]);
    expect(g[0].lines.map((l) => l.label)).toEqual(["INV-2", "INV-9"]);
  });
  it("a customer with no party id is grouped by its name, and grand totals add every block", () => {
    const g = groupAging([row({ partyId: null, party: "Cash", open: 1 }), row({ partyId: null, party: "Cash", open: 2 }), row({ open: 4 })]);
    expect(g).toHaveLength(2);
    expect(grandTotals(g).total).toBe(7);
  });
});
