import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  DEFAULT_JOURNAL_COLUMNS, JOURNAL_COLUMNS, addColumn, cellValue, grandTotals, groupByEntry, moveColumn, removeColumn,
  sanitizeColumns, sortGroups, typesPresent, type JournalLine,
} from "@/lib/accounting/journal-report";
import { buildJournalModel } from "@/lib/reports/builders/journal";

const line = (o: Partial<JournalLine>): JournalLine => ({
  entryId: "e1", date: "2026-09-07", sourceType: "Bill", docNumber: "B-1", txnNo: 141, reference: null, entryMemo: null,
  status: "Posted", lineNo: 1, description: null, name: null, nameType: null, accountCode: null, accountName: "Software Expense",
  accountType: null, className: null, locationName: null, costCentreName: null, customerName: null, projectName: null,
  currency: null, exchangeRate: null, fxDebit: null, fxCredit: null, debit: 0, credit: 0, ...o,
});

const sample: JournalLine[] = [
  line({ entryId: "e1", txnNo: 141, lineNo: 1, accountName: "Creditors", credit: 41.72 }),
  line({ entryId: "e1", txnNo: 141, lineNo: 2, accountName: "Software Expense", debit: 41.72 }),
  line({ entryId: "e2", txnNo: 110, date: "2026-09-06", sourceType: "Payment", docNumber: null, lineNo: 1, accountName: "HSBC", debit: 18008.87 }),
  line({ entryId: "e2", txnNo: 110, date: "2026-09-06", sourceType: "Payment", docNumber: null, lineNo: 2, accountName: "Debtors", credit: 18008.87 }),
];

describe("journal column registry", () => {
  it("has unique keys, and the defaults are QuickBooks' own eight columns", () => {
    const keys = JOURNAL_COLUMNS.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(DEFAULT_JOURNAL_COLUMNS).toEqual(["date", "type", "no", "name", "description", "account", "debit", "credit"]);
    for (const k of DEFAULT_JOURNAL_COLUMNS) expect(keys).toContain(k);
  });

  it("treats a stored column list as untrusted: unknown and repeated keys are dropped, empty falls back to default", () => {
    expect(sanitizeColumns(["credit", "bogus", "credit", "date", 7])).toEqual(["credit", "date"]);
    expect(sanitizeColumns([])).toEqual([...DEFAULT_JOURNAL_COLUMNS]);
    expect(sanitizeColumns("date")).toEqual([...DEFAULT_JOURNAL_COLUMNS]);
    expect(sanitizeColumns(null)).toEqual([...DEFAULT_JOURNAL_COLUMNS]);
  });

  it("adds each column once, appends it, and never removes the last column", () => {
    expect(addColumn(["date"], "class")).toEqual(["date", "class"]);
    expect(addColumn(["date"], "date")).toEqual(["date"]);
    expect(addColumn(["date"], "nope")).toEqual(["date"]);
    expect(removeColumn(["date", "class"], "class")).toEqual(["date"]);
    expect(removeColumn(["date"], "date")).toEqual(["date"]);
  });

  it("moves a column one place and stops at the ends", () => {
    expect(moveColumn(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(moveColumn(["a", "b", "c"], "a", -1)).toEqual(["a", "b", "c"]);
    expect(moveColumn(["a", "b", "c"], "c", 1)).toEqual(["a", "b", "c"]);
  });
});

describe("journal grouping", () => {
  it("groups the lines of one entry, keeps incoming order, and totals each transaction", () => {
    const g = groupByEntry(sample);
    expect(g.map((x) => x.heading)).toEqual(["TXN-000141", "TXN-000110"]);
    expect(g[0]).toMatchObject({ debit: 41.72, credit: 41.72 });
    expect(g[1]).toMatchObject({ debit: 18008.87, credit: 18008.87 });
    expect(grandTotals(g)).toEqual({ debit: 18050.59, credit: 18050.59 });
  });

  it("shows a blank, not zero, for an empty debit or credit and not a foreign amount without a currency", () => {
    expect(cellValue(sample[0], "debit")).toBeNull();
    expect(cellValue(sample[0], "credit")).toBe(41.72);
    expect(cellValue(line({ fxDebit: 5, exchangeRate: 0.88 }), "fxDebit")).toBeNull();
    expect(cellValue(line({ currency: "USD", fxDebit: 5, exchangeRate: 0.88 }), "fxDebit")).toBe(5);
  });

  it("lists only the transaction types present, by their screen label", () => {
    expect(typesPresent(sample)).toEqual([{ value: "Bill", label: "Bill" }, { value: "Payment", label: "Payment" }]);
  });

  it("sorts whole transactions by a column, blanks last in either direction", () => {
    const g = groupByEntry(sample);
    expect(sortGroups(g, "date", "asc").map((x) => x.entryId)).toEqual(["e2", "e1"]);
    expect(sortGroups(g, "date", "desc").map((x) => x.entryId)).toEqual(["e1", "e2"]);
    // e2 has no document number: it stays last whichever way "No." is sorted
    expect(sortGroups(g, "no", "asc").map((x) => x.entryId)).toEqual(["e1", "e2"]);
    expect(sortGroups(g, "no", "desc").map((x) => x.entryId)).toEqual(["e1", "e2"]);
  });
});

describe("journal export model", () => {
  const info = { periodLine: "p", params: [], entity: "Acme", currency: "GBP", truncated: false, limit: 5000 };

  it("exports exactly the chosen columns in the chosen order, with a total per transaction and a grand total", () => {
    const m = buildJournalModel(sample, { ...info, columns: ["credit", "account", "debit"] });
    const sec = m.sections[0];
    expect(sec.columns.map((c) => c.key)).toEqual(["credit", "account", "debit"]);
    const kinds = sec.rows.map((r) => r.kind);
    expect(kinds).toEqual(["heading", "line", "line", "subtotal", "heading", "line", "line", "subtotal", "total"]);
    // the label sits in the first NON-money column, so it never overwrites a figure
    expect(sec.rows[3].cells).toEqual([41.72, "Total for TXN-000141", 41.72]);
    expect(sec.rows[8].cells).toEqual([18050.59, "TOTAL", 18050.59]);
  });

  it("states a truncated report and an empty one in the notes, and keeps a header-only section", () => {
    expect(buildJournalModel(sample, { ...info, columns: ["date"], truncated: true }).notes[0]).toMatch(/first 5,000 lines/);
    const empty = buildJournalModel([], { ...info, columns: ["date"] });
    expect(empty.notes).toEqual(["No postings in this period."]);
    expect(empty.sections[0].columns).toHaveLength(1);
  });

  it("never builds a Date or reads the clock", () => {
    for (const f of ["lib/accounting/journal-report.ts", "lib/reports/builders/journal.ts"]) {
      const src = readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      expect(src, f).not.toMatch(/new Date|Date\.now/);
    }
  });
});
