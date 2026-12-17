import { describe, expect, it } from "vitest";
import { matchName, resolveDocument, type ResolveLists } from "@/lib/pax/document-resolve";
import { checkProposal } from "@/lib/pax/policy";

const lists: ResolveLists = {
  parties: [
    { id: "c1", name: "Ark Mechanical & Electrical Services Ltd" },
    { id: "c2", name: "Ark M&E Services Ltd" },
    { id: "c3", name: "JMK Group" },
  ],
  items: [{ id: "i1", name: "Design Fees" }, { id: "i2", name: "Salt" }],
  taxRates: [{ id: "t1", name: "VAT 23%", rate: 23 }],
};
const base = { type: "Invoice", party: "Ark Mechanical & Electrical Services Ltd", date: "2026-11-29", docNumber: "4642" };

describe("resolveDocument", () => {
  it("resolves names to ids and totals the net", () => {
    const r = resolveDocument({ ...base, lines: [{ item: "design fees", description: "D1", rate: 9680, taxRate: "VAT 23%" }] }, lists);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body).toMatchObject({ partyType: "Customer", partyId: "c1", docNumber: "4642", date: "2026-11-29" });
      expect((r.body.lines as any[])[0]).toMatchObject({ itemId: "i1", qty: 1, rate: 9680, amount: 9680, taxRateId: "t1" });
      expect(r.net).toBe(9680);
    }
  });

  it("produces a body the proposal policy accepts", () => {
    const r = resolveDocument({ ...base, lines: [{ item: "Design Fees", rate: 10 }] }, lists);
    if (r.ok === false) throw new Error("expected ok");
    expect(checkProposal({ method: "POST", path: "/api/documents/Invoice", body: r.body, summary: r.summary }).ok).toBe(true);
  });

  it("never guesses: an unknown or ambiguous name is a problem, not a proposal", () => {
    const unknown = resolveDocument({ ...base, party: "Nobody Ltd", lines: [{ item: "Design Fees", rate: 1 }] }, lists);
    expect(unknown.ok).toBe(false);
    const ambiguous = resolveDocument({ ...base, party: "Ark", lines: [{ item: "Design Fees", rate: 1 }] }, lists);
    expect(ambiguous.ok).toBe(false);
    const noItem = resolveDocument({ ...base, lines: [{ item: "Widgets", rate: 1 }] }, lists);
    expect(noItem.ok).toBe(false);
    const noTax = resolveDocument({ ...base, lines: [{ item: "Salt", rate: 1, taxRate: "VAT 20%" }] }, lists);
    expect(noTax.ok).toBe(false);
  });

  it("rejects bad dates, empty lines and an unknown document type", () => {
    expect(resolveDocument({ ...base, date: "29/11/2026", lines: [{ item: "Salt", rate: 1 }] }, lists).ok).toBe(false);
    expect(resolveDocument({ ...base, lines: [] }, lists).ok).toBe(false);
    expect(resolveDocument({ ...base, type: "Journal", lines: [{ item: "Salt", rate: 1 }] }, lists).ok).toBe(false);
  });

  it("chooses a credit's reason from the wording, and keeps one that was given", () => {
    const wording = resolveDocument({ ...base, type: "CreditNote", memo: "Goods returned damaged", lines: [{ item: "Salt", rate: 1 }] }, lists);
    expect(wording.ok).toBe(true);
    if (wording.ok) { expect(wording.body.reasonCode).toBe("goods_returned"); expect(wording.summary).toContain("chosen from the wording"); }
    const none = resolveDocument({ ...base, type: "CreditNote", lines: [{ item: "Salt", rate: 1 }] }, lists);
    if (none.ok) expect(none.body.reasonCode).toBe("other");
    const given = resolveDocument({ ...base, type: "CreditNote", reasonCode: "goodwill", memo: "returned", lines: [{ item: "Salt", rate: 1 }] }, lists);
    if (given.ok) { expect(given.body.reasonCode).toBe("goodwill"); expect(given.summary).not.toContain("chosen from the wording"); }
    const invoice = resolveDocument({ ...base, lines: [{ item: "Salt", rate: 1 }] }, lists);
    if (invoice.ok) expect(invoice.body.reasonCode).toBeUndefined();
  });

  it("uses the supplier list and Vendor party for purchase documents", () => {
    const r = resolveDocument({ type: "Bill", party: "JMK Group", date: "2026-11-29", lines: [{ item: "Salt", qty: 2, rate: 1.005 }] }, lists);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.body.partyType).toBe("Vendor");
  });

  it("matches exactly before partially, ignoring case and spacing", () => {
    expect(matchName("  ark  m&e services LTD ", lists.parties, "customer")).toMatchObject({ ok: true, row: { id: "c2" } });
  });

  it("resolves a project of THAT customer and ignores another customer's", () => {
    const withProjects = { ...lists, projects: [
      { id: "p1", name: "L26010 - 36-46 Albert Embankment", code: "L26010", customerId: "c1" },
      { id: "p2", name: "L26008 - 6-9 Eldon Street", code: "L26008", customerId: "c3" },
    ] };
    const ok = resolveDocument({ ...base, project: "L26010 - 36-46 Albert Embankment", lines: [{ item: "Salt", rate: 1 }] }, withProjects);
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.body.projectId).toBe("p1");
    const other = resolveDocument({ ...base, project: "L26008", lines: [{ item: "Salt", rate: 1 }] }, withProjects);
    expect(other.ok).toBe(false);
    expect(resolveDocument({ type: "Bill", party: "JMK Group", date: "2026-11-29", project: "L26008", lines: [{ item: "Salt", rate: 1 }] }, withProjects).ok).toBe(false);
  });

  it("passes a validated currency and refuses a bad one", () => {
    const r = resolveDocument({ ...base, currency: "gbp", lines: [{ item: "Salt", rate: 1 }] }, lists);
    expect(r.ok && r.body.currency).toBe("GBP");
    expect(resolveDocument({ ...base, currency: "pounds", lines: [{ item: "Salt", rate: 1 }] }, lists).ok).toBe(false);
  });

  it('lets a purchase line name a ledger account instead of a product', () => {
    const accounts = [{ id: 'a1', name: 'Subscriptions' }, { id: 'a2', name: 'Travel & Ent:Staff Travel Expenses - General' }];
    const r = resolveDocument({ type: 'Bill', party: 'JMK Group', date: '2026-11-26', reference: 'Nov 2026', lines: [{ account: 'Subscriptions', rate: 122.06 }, { account: 'travel & ent:staff travel expenses - general', rate: 115.64 }] }, { ...lists, accounts });
    expect(r.ok).toBe(true);
    if (r.ok) {
      const ls = r.body.lines as any[];
      expect(ls[0]).toMatchObject({ accountId: 'a1', amount: 122.06 });
      expect(ls[0].itemId).toBeUndefined();
      expect(ls[1].accountId).toBe('a2');
      expect(r.net).toBe(237.7);
    }
  });

  it('refuses an unknown account and an account on a sales document', () => {
    const accounts = [{ id: 'a1', name: 'Subscriptions' }];
    expect(resolveDocument({ type: 'Bill', party: 'JMK Group', date: '2026-11-26', lines: [{ account: 'Nothing', rate: 1 }] }, { ...lists, accounts }).ok).toBe(false);
    expect(resolveDocument({ ...base, lines: [{ account: 'Subscriptions', rate: 1 }] }, { ...lists, accounts }).ok).toBe(false);
  });
});

describe("native tax codes", () => {
  const withCodes: ResolveLists = { ...lists, taxRates: [{ id: "t1", name: "VAT 20%", rate: 20 }], taxCodes: [{ id: "k1", name: "VAT 20%" }, { id: "k2", name: "Zero rated" }] };
  const line = (taxRate: string) => ({ ...base, lines: [{ item: "Salt", rate: 100, taxRate }] });

  it("uses the native tax code when its name matches exactly, so VAT posts to its agency's account", () => {
    const r = resolveDocument(line("vat 20%"), withCodes);
    expect(r.ok).toBe(true);
    if (r.ok) {
      const l = (r.body.lines as any[])[0];
      expect(l.taxCodeId).toBe("k1");
      expect(l.taxRateId).toBeUndefined();
    }
  });

  it("falls back to the flat rate when there is no such code, and when codes are not offered", () => {
    const flat = resolveDocument(line("VAT 20%"), { ...withCodes, taxCodes: [] });
    expect(flat.ok && (flat.body.lines as any[])[0].taxRateId).toBe("t1");
    const none = resolveDocument(line("VAT 20%"), { ...withCodes, taxCodes: undefined });
    expect(none.ok && (none.body.lines as any[])[0].taxRateId).toBe("t1");
  });

  it("does not guess between two codes with the same name", () => {
    const dup = resolveDocument(line("VAT 20%"), { ...withCodes, taxCodes: [{ id: "k1", name: "VAT 20%" }, { id: "k9", name: "VAT 20%" }] });
    expect(dup.ok && (dup.body.lines as any[])[0].taxCodeId).toBeFalsy();
  });
});
