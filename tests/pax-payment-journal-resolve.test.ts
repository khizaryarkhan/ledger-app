import { describe, expect, it } from "vitest";
import { resolvePayment } from "@/lib/pax/payment-resolve";
import { resolveJournal } from "@/lib/pax/journal-resolve";
import { allocationsKey, proposalKey } from "@/lib/pax/duplicates";
import { resolveDocument } from "@/lib/pax/document-resolve";

const parties = [{ id: "s1", name: "Anthropic , PBC" }, { id: "s2", name: "UBIQUITI" }];
const accounts = [
  { id: "b1", name: "HSBC Commercial Card 8265 4513", type: "Bank" },
  { id: "e1", name: "Software Expense", type: "Expense" },
  { id: "e2", name: "Prepayments", type: "Other Current Asset" },
  { id: "ap", name: "Creditors-1", type: "Accounts Payable" },
];

describe("resolvePayment", () => {
  const base = { type: "BillPayment", party: "UBIQUITI", date: "2026-11-26", amount: 20.4, bankAccount: "HSBC Commercial Card 8265 4513" };

  it("settles the one open bill with exactly that balance", () => {
    const r = resolvePayment(base, { parties, accounts, openDocs: [{ id: "d1", docNumber: "BILL-0014", open: 20.4 }, { id: "d2", docNumber: "BILL-0015", open: 186 }] });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.body).toMatchObject({ partyType: "Vendor", partyId: "s2", bankAccountId: "b1", amount: 20.4, allocations: [{ targetId: "d1", amount: 20.4 }] });
      expect(r.note).toContain("BILL-0014");
    }
  });

  it("refuses to pick between two bills of the same balance", () => {
    const r = resolvePayment({ ...base, party: "Anthropic , PBC", amount: 150 }, { parties, accounts, openDocs: [{ id: "d1", docNumber: "BILL-0028", open: 150 }, { id: "d2", docNumber: "BILL-0029", open: 150 }] });
    expect(r.ok).toBe(false);
    if (r.ok === false) expect(r.problems[0]).toContain("BILL-0028");
  });

  it("uses the documents the user names, even when the balances tie", () => {
    const r = resolvePayment({ ...base, party: "Anthropic , PBC", amount: 150, applyTo: [{ document: "BILL-0029" }] }, { parties, accounts, openDocs: [{ id: "d1", docNumber: "BILL-0028", open: 150 }, { id: "d2", docNumber: "BILL-0029", open: 150 }] });
    expect(r.ok && (r.body.allocations as any[])[0].targetId).toBe("d2");
  });

  it("records on account when nothing matches, and says so", () => {
    const r = resolvePayment({ ...base, amount: 99 }, { parties, accounts, openDocs: [{ id: "d1", docNumber: "BILL-0014", open: 20.4 }] });
    expect(r.ok).toBe(true);
    if (r.ok) { expect(r.body.allocations).toEqual([]); expect(r.note).toContain("on account"); }
  });

  it("refuses more than is open and an unknown document", () => {
    const lists = { parties, accounts, openDocs: [{ id: "d1", docNumber: "BILL-0014", open: 20.4 }] };
    expect(resolvePayment({ ...base, amount: 50, applyTo: [{ document: "BILL-0014", amount: 50 }] }, lists).ok).toBe(false);
    expect(resolvePayment({ ...base, applyTo: [{ document: "BILL-9999" }] }, lists).ok).toBe(false);
  });

  it("refuses a bad amount, date, party or bank account", () => {
    const lists = { parties, accounts, openDocs: [] };
    expect(resolvePayment({ ...base, amount: 0 }, lists).ok).toBe(false);
    expect(resolvePayment({ ...base, date: "26/11/2026" }, lists).ok).toBe(false);
    expect(resolvePayment({ ...base, party: "Nobody" }, lists).ok).toBe(false);
    expect(resolvePayment({ ...base, bankAccount: "Nowhere" }, lists).ok).toBe(false);
  });
});

describe("resolveJournal", () => {
  const ok = { date: "2026-11-30", docNumber: "20519", reason: "prepayment", memo: "m", lines: [{ account: "Software Expense", debit: 208.25, description: "Constructionline" }, { account: "Prepayments", credit: 208.25 }] };

  it("builds the body with ids and the entry date", () => {
    const r = resolveJournal(ok, accounts);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.body).toMatchObject({ entryDate: "2026-11-30", reasonCode: "prepayment", docNumber: "20519", lines: [{ accountId: "e1", debit: 208.25 }, { accountId: "e2", credit: 208.25 }] });
  });

  it("refuses an unbalanced journal and says by how much", () => {
    const r = resolveJournal({ ...ok, lines: [{ account: "Software Expense", debit: 100 }, { account: "Prepayments", credit: 99.5 }] }, accounts);
    expect(r.ok).toBe(false);
    if (r.ok === false) expect(r.problems.join(" ")).toContain("0.50");
  });

  it("refuses a payable account, an unknown purpose, and a line that is both or neither", () => {
    expect(resolveJournal({ ...ok, lines: [{ account: "Creditors-1", debit: 5 }, { account: "Prepayments", credit: 5 }] }, accounts).ok).toBe(false);
    expect(resolveJournal({ ...ok, reason: "whatever" }, accounts).ok).toBe(false);
    expect(resolveJournal({ ...ok, lines: [{ account: "Software Expense", debit: 5, credit: 5 }, { account: "Prepayments", credit: 5 }] }, accounts).ok).toBe(false);
    expect(resolveJournal({ ...ok, lines: [{ account: "Software Expense" }, { account: "Prepayments", credit: 5 }] }, accounts).ok).toBe(false);
  });
});

describe("expense bank account", () => {
  const lists = { parties, items: [], taxRates: [], accounts };
  it("needs a bank account and sends its id", () => {
    const req = { type: "Expense", party: "UBIQUITI", date: "2026-11-26", lines: [{ account: "Software Expense", rate: 7.04 }] };
    expect(resolveDocument(req, lists).ok).toBe(false);
    const r = resolveDocument({ ...req, bankAccount: "HSBC Commercial Card 8265 4513" }, lists);
    expect(r.ok && r.body.bankAccountId).toBe("b1");
  });
});

describe("duplicate keys for payments and journals", () => {
  const pay = (alloc: unknown) => ({ partyId: "s1", date: "2026-11-30", amount: 150, allocations: alloc });
  it("keeps two same-day, same-amount payments to different bills apart", () => {
    const a = proposalKey("POST", "/api/documents/BillPayment", pay([{ targetId: "d1", amount: 150 }]));
    const b = proposalKey("POST", "/api/documents/BillPayment", pay([{ targetId: "d2", amount: 150 }]));
    expect(a).not.toBe(b);
    expect(a).toBe(proposalKey("POST", "/api/documents/BillPayment", pay([{ targetId: "d1", amount: 150 }])));
  });
  it("orders allocations canonically", () => {
    expect(allocationsKey([{ targetId: "b", amount: 1 }, { targetId: "a", amount: 2 }])).toBe(allocationsKey([{ targetId: "a", amount: 2 }, { targetId: "b", amount: 1 }]));
  });
  it("keys a journal by number, else by date, memo and total", () => {
    expect(proposalKey("POST", "/api/ledger/journal", { docNumber: "20519", entryDate: "2026-11-30" })).toBe("journal:no:20519");
    expect(proposalKey("POST", "/api/ledger/journal", { entryDate: "2026-11-30", memo: "Rent", lines: [{ debit: 5 }, { credit: 5 }] })).toBe("journal:2026-11-30:rent:5.00");
  });
});
