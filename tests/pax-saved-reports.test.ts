// Saved reports, pure rules (Stage 2): what a saved definition may hold, how a name is checked, and how
// "always up to date" resolves dates on refresh. A definition is DATA the live `analyze` schema must accept:
// nothing is stored that the tool itself would refuse, and a stored value is untrusted when it is read back.

import { describe, expect, it } from "vitest";
import { ANALYZE_BODY } from "@/lib/pax/analyze-schema";
import {
  MAX_REPORTS_PER_USER, MAX_TITLE, describeDefinition, parseSaveInput, parseStoredDefinition, plausibleToday, resolveBody, suggestDates,
  type AnalyzeDefinition,
} from "@/lib/pax/saved-reports";

const def = (body: Record<string, unknown>, dates: "fixed" | "rolling" = "rolling"): AnalyzeDefinition => ({ v: 1, body: body as AnalyzeDefinition["body"], dates });
const save = (over: Record<string, unknown> = {}) => parseSaveInput({ title: "Overdue by customer", definition: def({ dataset: "receivables", groupBy: "customer" }), ...over });

describe("saving: what is accepted", () => {
  it("accepts a lookup the live tool accepts, and trims the name", () => {
    const r = save({ title: "  Overdue by customer  " });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.title).toBe("Overdue by customer");
  });
  it("accepts every dataset the live schema has", () => {
    for (const body of [{ dataset: "receivables" }, { dataset: "payments", from: "2026-12-01", to: "2026-12-15" }, { dataset: "payables" }, { dataset: "bank" }]) {
      expect(save({ definition: def(body) }).ok, JSON.stringify(body)).toBe(true);
    }
  });
  it("a saved body is exactly what ANALYZE_BODY accepts (one schema, never a second description)", () => {
    const r = save({ definition: def({ dataset: "receivables", filters: { minDaysPastDue: 60, type: "Invoice" }, withRows: true, limit: 20 }) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(ANALYZE_BODY.safeParse((r.value.definition as AnalyzeDefinition).body).success).toBe(true);
  });
});

describe("saving: what is refused", () => {
  const refused = (raw: unknown) => { const r = parseSaveInput(raw); expect(r.ok).toBe(false); return r.ok === false ? r.error : ""; };
  it("a body the live tool would refuse: unknown key, unknown dataset, bad date, wrong group, out-of-range limit", () => {
    for (const body of [
      { dataset: "receivables", surprise: 1 },
      { dataset: "payroll" },
      { dataset: "payments", from: "15/12/2026" },
      { dataset: "receivables", groupBy: "nonsense" },
      { dataset: "receivables", limit: 100000 },
      { dataset: "receivables", filters: { orgId: "someone-else" } },
    ]) refused({ title: "x", definition: def(body) });
  });
  it("an extra key anywhere: on the save, on the definition", () => {
    refused({ title: "x", definition: def({ dataset: "bank" }), owner: "someone" });
    refused({ title: "x", definition: { ...def({ dataset: "bank" }), extra: true } });
  });
  it("a wrong version, an unknown date mode, or no definition", () => {
    refused({ title: "x", definition: { ...def({ dataset: "bank" }), v: 2 } });
    refused({ title: "x", definition: { ...def({ dataset: "bank" }), dates: "sometimes" } });
    refused({ title: "x" });
    refused(null);
  });
  it("a missing, blank, over-long or control-character name", () => {
    expect(refused({ definition: def({ dataset: "bank" }) })).toMatch(/name/i);
    expect(refused({ title: "   ", definition: def({ dataset: "bank" }) })).toMatch(/name/i);
    refused({ title: "x".repeat(MAX_TITLE + 1), definition: def({ dataset: "bank" }) });
    refused({ title: "bad\u0000name", definition: def({ dataset: "bank" }) });
  });
  it("the per-person cap is a stated number", () => {
    expect(MAX_REPORTS_PER_USER).toBe(50);
  });
});

describe("reading a stored definition back: it is untrusted, and never partly run", () => {
  it("accepts what was saved", () => {
    expect(parseStoredDefinition(def({ dataset: "receivables", groupBy: "stage" })).ok).toBe(true);
  });
  it("refuses a stored value that no longer fits the live schema (a field removed, a hand edit, a corrupt row)", () => {
    for (const raw of [def({ dataset: "receivables", groupBy: "retired_field" }), { v: 1, body: { dataset: "bank", evil: 1 }, dates: "fixed" }, "not json", null, 42, { v: 1 }]) {
      expect(parseStoredDefinition(raw).ok, JSON.stringify(raw)).toBe(false);
    }
  });
});

describe("dates on refresh: a fixed report stays put, a rolling one follows today", () => {
  const today = "2026-12-17";
  it("fixed: the body is returned as it was saved", () => {
    const b = { dataset: "receivables", asOf: "2026-11-30", groupBy: "customer" };
    expect(resolveBody(def(b, "fixed"), today)).toEqual(b);
    const p = { dataset: "payments", from: "2026-12-01", to: "2026-12-07" };
    expect(resolveBody(def(p, "fixed"), today)).toEqual(p);
  });
  it("rolling receivables and payables: as at today", () => {
    expect(resolveBody(def({ dataset: "receivables", groupBy: "stage" }), today)).toEqual({ dataset: "receivables", groupBy: "stage", asOf: today });
    expect(resolveBody(def({ dataset: "payables", asOf: "2026-11-01" }), today)).toEqual({ dataset: "payables", asOf: today });
  });
  it("rolling payments keep the length of the saved window and end today", () => {
    expect(resolveBody(def({ dataset: "payments", from: "2026-12-01", to: "2026-12-07", groupBy: "method" }), today)).toEqual({ dataset: "payments", groupBy: "method", from: "2026-12-11", to: today });
    expect(resolveBody(def({ dataset: "payments", to: "2026-12-07" }), today)).toEqual({ dataset: "payments", from: today, to: today });
  });
  it("rolling across a month and year end is calendar-correct", () => {
    expect(resolveBody(def({ dataset: "payments", from: "2026-12-01", to: "2026-12-31" }), "2027-01-10")).toEqual({ dataset: "payments", from: "2026-12-11", to: "2027-01-10" });
  });
  it("bank balances take no date", () => {
    expect(resolveBody(def({ dataset: "bank" }), today)).toEqual({ dataset: "bank" });
  });
  it("never changes the saved definition (a new object each time)", () => {
    const d = def({ dataset: "receivables" });
    const before = JSON.stringify(d);
    resolveBody(d, today);
    expect(JSON.stringify(d)).toBe(before);
  });
  it("the resolved body always passes the live schema", () => {
    for (const b of [{ dataset: "receivables" }, { dataset: "payments", from: "2026-12-01", to: "2026-12-31" }, { dataset: "payables", filters: { overdueOnly: true } }, { dataset: "bank" }]) {
      expect(ANALYZE_BODY.safeParse(resolveBody(def(b), today)).success, JSON.stringify(b)).toBe(true);
    }
  });
});

describe("the viewer's own date is believed only within a day of the server's", () => {
  const now = Date.UTC(2026, 11, 17, 12, 0, 0);
  it("accepts today, yesterday and tomorrow (every timezone)", () => {
    for (const d of ["2026-12-16", "2026-12-17", "2026-12-18"]) expect(plausibleToday(d, now), d).toBe(true);
  });
  it("refuses a far date, a malformed one, or an impossible one", () => {
    for (const d of ["2026-12-25", "2025-12-17", "2026-13-01", "2026-02-30", "17/12/2026", "", "x"]) expect(plausibleToday(d, now), d).toBe(false);
  });
});

describe("what the user is offered when saving", () => {
  it("no dates in the lookup means always up to date; explicit dates mean keep them (the user can switch)", () => {
    expect(suggestDates({ dataset: "receivables", groupBy: "customer" })).toBe("rolling");
    expect(suggestDates({ dataset: "bank" })).toBe("rolling");
    expect(suggestDates({ dataset: "receivables", asOf: "2026-11-30" })).toBe("fixed");
    expect(suggestDates({ dataset: "payments", from: "2026-12-01", to: "2026-12-07" })).toBe("fixed");
  });
  it("describes a lookup in words, never the field names or the filters' text", () => {
    expect(describeDefinition(def({ dataset: "receivables", groupBy: "customer" }))).toBe("Receivables by customer");
    expect(describeDefinition(def({ dataset: "payables", groupBy: "supplier", filters: { overdueOnly: true } }))).toBe("Supplier bills by supplier, overdue only");
    expect(describeDefinition(def({ dataset: "payments", groupBy: "method" }))).toBe("Payments received by method");
    expect(describeDefinition(def({ dataset: "bank" }))).toBe("Bank and card balances");
    expect(describeDefinition(def({ dataset: "receivables", filters: { customer: "Northwind" } }))).not.toContain("Northwind");
  });
});
