import { describe, expect, it } from "vitest";
import { collectIds } from "@/lib/pax/names";
import { readFileSync } from "node:fs";
import { debitCreditLast, describeRequest, lookupLabel, plural } from "@/lib/pax/plain-request";

const C = "51ed17cf-c662-4080-8fcf-47f9b6ceae7c";
const P = "1d0a0508-6293-4546-a69a-94c52140db5e";

describe("collectIds", () => {
  it("finds every id in nested bodies, lower-cased and once", () => {
    const ids = collectIds({ partyId: C, projectId: P.toUpperCase(), lines: [{ itemId: C, amount: 5, note: "not-an-id" }] });
    expect([...ids].sort()).toEqual([C, P].sort());
  });
  it("ignores plain strings and numbers", () => {
    expect(collectIds({ a: "hello", b: 12, c: null }).size).toBe(0);
  });
});

describe("describeRequest with names", () => {
  const body = { partyId: C, projectId: P, lines: [{ itemId: C, description: "D1", qty: 1, rate: 100, amount: 100 }] };
  it("shows the record's name instead of an id fragment", () => {
    const named = describeRequest({ method: "POST", path: "/api/documents/Invoice", body }, { [C]: "Ark Mechanical & Electrical Services Ltd", [P]: "L26010 · 36-46 Albert Embankment" });
    const text = JSON.stringify(named);
    expect(text).toContain("Ark Mechanical & Electrical Services Ltd");
    expect(text).toContain("L26010");
    expect(text).not.toContain("linked record");
  });
  it("falls back to the short wording when a name is unknown, and does not leak names between calls", () => {
    describeRequest({ method: "POST", path: "/api/documents/Invoice", body }, { [C]: "Ark" });
    const plain = JSON.stringify(describeRequest({ method: "POST", path: "/api/documents/Invoice", body }));
    expect(plain).toContain("linked record");
    expect(plain).not.toContain("Ark");
  });
});

describe("plural", () => {
  it("makes readable activity labels", () => {
    expect(plural("search")).toBe("searches");
    expect(plural("customer")).toBe("customers");
    expect(plural("customers")).toBe("customers");
    expect(lookupLabel("/api/search")).toBe("Looked up searches");
  });
});

describe('journal card columns', () => {
  it('puts Debit then Credit side by side after the descriptive columns', () => {
    expect(debitCreditLast(['debit', 'accountId', 'description', 'credit'])).toEqual(['accountId', 'description', 'debit', 'credit']);
    expect(debitCreditLast(['accountId', 'description', 'credit'])).toEqual(['accountId', 'description', 'credit']);
    expect(debitCreditLast(['qty', 'rate'])).toEqual(['qty', 'rate']);
  });
  it('lists them in that order on a real journal body', () => {
    const body = { lines: [{ debit: 5, accountId: 'x', description: 'a' }, { accountId: 'y', description: 'a', credit: 5 }] };
    const t = describeRequest({ method: 'POST', path: '/api/ledger/journal', body }).tables[0];
    expect(t.columns.slice(-2)).toEqual(['Debit', 'Credit']);
  });
});

describe('Apply all locks the individual buttons', () => {
  const card = readFileSync('components/pax-action-card.tsx', 'utf8');
  const con = readFileSync('components/pax-console.tsx', 'utf8');
  it('disables Apply and Reject on every card while a run is going, and says why', () => {
    expect(card).toMatch(/onClick=\{\(\) => decide\("apply"\)\} disabled=\{busy \|\| locked\}/);
    expect(card).toMatch(/onClick=\{\(\) => decide\("reject"\)\} disabled=\{busy \|\| locked\}/);
    expect(card).toContain('Included in Apply all');
    expect(con).toContain('locked={applyingAll}');
  });
  it('re-reads a card status from refreshed props', () => {
    expect(card).toMatch(/useEffect\(\(\) => \{ setStatus\(action\.status\)/);
  });
});

describe('reason inference', () => {
  it('chooses a journal purpose from the wording and falls back to other', async () => {
    const { inferJournalReason, inferCreditReason } = await import('@/lib/pax/reasons');
    expect(inferJournalReason(['Salaries', 'PAYE/NIC Payable'])).toBe('payroll');
    expect(inferJournalReason(['Month end', 'Accruals'])).toBe('accrual');
    expect(inferJournalReason(['VAT payment', 'VAT Suspense'])).toBe('reclass');
    expect(inferJournalReason(['Software Expense', 'Prepayments'])).toBe('prepayment');
    expect(inferJournalReason(['Office', 'Cash'])).toBe('other');
    expect(inferCreditReason(['Duplicate invoice'])).toBe('billing_error');
    expect(inferCreditReason(['10% early payment discount'])).toBe('discount');
    expect(inferCreditReason([undefined, ''])).toBe('other');
  });
});

describe('a freshly raised card carries its names', () => {
  it('sends names with the streamed proposal and keeps them on the card', () => {
    const route = readFileSync('app/api/pax-console/chat/route.ts', 'utf8');
    expect(route).toMatch(/nameMap\(orgId!, collectIds\(\[p\.path, p\.body\]\)\)/);
    expect(route).toMatch(/type: "proposal"[^\n]*names,/);
    expect(readFileSync('components/pax-console.tsx', 'utf8')).toContain('names: ev.names');
  });
});

describe('name lookup covers every id a card can carry', () => {
  it('looks up native tax codes as well as flat rates', () => {
    const src = readFileSync('lib/pax/names.ts', 'utf8');
    for (const t of ['customers', 'apSuppliers', 'accounts', 'apItems', 'apTaxRates', 'taxCodes', 'projects']) {
      expect(src, t).toMatch(new RegExp(`from\\(${t}\\)`));
    }
  });
});
