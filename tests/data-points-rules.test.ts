import { describe, it, expect } from "vitest";
import {
  extractQboTags, suggestMatch, invoiceSourceValue, resolveValue, rollUp, shouldWrite,
  suggestField, fieldKey, parseFieldKey, normName,
  type DiscoveredField, type EntityInvoice, type Target,
} from "@/lib/data-points/rules";

const REPS: Target[] = [
  { id: "r-sara", name: "SARA" },
  { id: "r-omar", name: "Omar Siddiqui" },
  { id: "r-priya", name: "Priya Nair" },
];

describe("extractQboTags", () => {
  it("reads class per line, location and custom fields", () => {
    const tags = extractQboTags({
      Line: [
        { Amount: 100, SalesItemLineDetail: { ClassRef: { name: "North" } } },
        { Amount: 50, SalesItemLineDetail: { ClassRef: { name: "South" } } },
        { Amount: 10, DetailType: "SubTotalLineDetail" },
      ],
      DepartmentRef: { name: "Dubai" },
      CustomField: [
        { DefinitionId: "1", Name: "Sales Rep", StringValue: "SAR" },
        { DefinitionId: "2", Name: "PO", StringValue: "  " },
      ],
    });
    expect(tags.class).toEqual([{ v: "North", amt: 100 }, { v: "South", amt: 50 }]);
    expect(tags.location).toBe("Dubai");
    expect(tags.cf).toEqual({ "1": "SAR" });
  });

  it("finds a class that QuickBooks returned as an id with no name, using the class list", () => {
    const names = new Map([["77", "North"]]);
    const qi = { Line: [{ Amount: 5, SalesItemLineDetail: { ClassRef: { value: "77" } } }] };
    expect(extractQboTags(qi, names).class).toEqual([{ v: "North", amt: 5 }]);
    expect(extractQboTags(qi).class).toBeUndefined();
  });

  it("finds a class on a discount line, inside a group, or once at the top of the invoice", () => {
    expect(extractQboTags({ Line: [{ Amount: 3, DiscountLineDetail: { ClassRef: { value: "1", name: "East" } } }] }).class)
      .toEqual([{ v: "East", amt: 3 }]);
    expect(extractQboTags({ Line: [{ GroupLineDetail: { Line: [
      { Amount: 4, SalesItemLineDetail: { ClassRef: { value: "2", name: "West" } } },
    ] } }] }).class).toEqual([{ v: "West", amt: 4 }]);
    expect(extractQboTags({ ClassRef: { value: "3", name: "South" }, TotalAmt: 9, Line: [{ Amount: 9 }] }).class)
      .toEqual([{ v: "South", amt: 9 }]);
  });

  it("returns an empty object, not null, when nothing is recorded", () => {
    expect(extractQboTags({ Line: [] })).toEqual({});
    expect(extractQboTags(null)).toEqual({});
  });
});

describe("suggestMatch", () => {
  it("matches the same name ignoring case and punctuation", () => {
    expect(suggestMatch("o. siddiqui", [{ id: "x", name: "O Siddiqui" }]).how).toBe("exact");
    expect(suggestMatch("sara", REPS)).toMatchObject({ id: "r-sara", how: "exact" });
  });

  it("suggests SARA for SAR but does not call it exact", () => {
    expect(suggestMatch("SAR", REPS)).toMatchObject({ id: "r-sara", how: "suggested" });
  });

  it("suggests by initials", () => {
    expect(suggestMatch("OS", REPS)).toMatchObject({ id: "r-omar", how: "suggested" });
  });

  it("does not guess when two reps fit", () => {
    const two: Target[] = [{ id: "a", name: "SARA" }, { id: "b", name: "SARAH" }];
    const m = suggestMatch("SAR", two);
    expect(m.id).toBeNull();
    expect(m.how).toBe("none");
    expect(m.candidates).toHaveLength(2);
  });

  it("does not match a single letter or a blank", () => {
    expect(suggestMatch("S", REPS).how).toBe("none");
    expect(suggestMatch("  ", REPS).how).toBe("none");
  });
});

describe("invoiceSourceValue", () => {
  const lines = { class: [{ v: "North", amt: 100 }, { v: "South", amt: 300 }, { v: "North", amt: 150 }] };

  it("uses one class when every line agrees", () => {
    expect(invoiceSourceValue({ class: [{ v: "North", amt: 1 }, { v: "North", amt: 2 }] }, { kind: "qbo_class" }, "largest"))
      .toEqual({ value: "North", mixed: false });
  });

  it("largest: the class with the most money wins, summed across lines", () => {
    // North 250 vs South 300
    expect(invoiceSourceValue(lines, { kind: "qbo_class" }, "largest").value).toBe("South");
  });

  it("first: the first line wins", () => {
    expect(invoiceSourceValue(lines, { kind: "qbo_class" }, "first").value).toBe("North");
  });

  it("flag: disagreeing lines give no value and are marked mixed", () => {
    expect(invoiceSourceValue(lines, { kind: "qbo_class" }, "flag")).toEqual({ value: null, mixed: true });
  });

  it("reads location and a custom field by id", () => {
    const t = { location: "Dubai", cf: { "1": "SAR" } };
    expect(invoiceSourceValue(t, { kind: "qbo_location" }, "largest").value).toBe("Dubai");
    expect(invoiceSourceValue(t, { kind: "qbo_custom_field", ref: "1" }, "largest").value).toBe("SAR");
    expect(invoiceSourceValue(t, { kind: "qbo_custom_field", ref: "2" }, "largest").value).toBeNull();
  });

  it("returns nothing for an invoice that was never captured", () => {
    expect(invoiceSourceValue(null, { kind: "qbo_location" }, "largest")).toEqual({ value: null, mixed: false });
  });
});

describe("resolveValue", () => {
  const none = new Map<string, { targetId: string | null; skipped: boolean }>();

  it("applies an exact name without a saved match", () => {
    expect(resolveValue("omar siddiqui", none, REPS)).toEqual({ status: "mapped", id: "r-omar" });
  });

  it("never applies a mere suggestion", () => {
    expect(resolveValue("SAR", none, REPS)).toEqual({ status: "unmapped" });
  });

  it("applies a saved match, whatever the spelling case", () => {
    const saved = new Map([[normName("SAR"), { targetId: "r-sara", skipped: false }]]);
    expect(resolveValue("sar", saved, REPS)).toEqual({ status: "mapped", id: "r-sara" });
  });

  it("honours a skip, and ignores a saved target that no longer exists", () => {
    const skip = new Map([[normName("Shared"), { targetId: null, skipped: true }]]);
    expect(resolveValue("Shared", skip, REPS)).toEqual({ status: "skipped" });
    const gone = new Map([[normName("X"), { targetId: "deleted", skipped: false }]]);
    expect(resolveValue("X", gone, REPS)).toEqual({ status: "unmapped" });
  });
});

describe("rollUp", () => {
  const row = (entity: string, target: string | null, date: string, mixed = false): EntityInvoice =>
    ({ entity, target, date, mixed });

  it("takes the most common rep per project", () => {
    const r = rollUp([
      row("p:1", "a", "2026-01-01"), row("p:1", "a", "2026-02-01"), row("p:1", "b", "2026-03-01"),
    ]);
    expect(r).toEqual([{ entity: "p:1", winner: "a", conflicted: true }]);
  });

  it("breaks a tie with the newest invoice, comparing dates as text", () => {
    const r = rollUp([row("c:1", "a", "2026-01-31"), row("c:1", "b", "2026-02-01")]);
    expect(r[0].winner).toBe("b");
  });

  it("is not conflicted when everyone agrees, and has no winner when nothing resolves", () => {
    expect(rollUp([row("c:1", "a", "2026-01-01"), row("c:1", "a", "2026-01-02")])[0].conflicted).toBe(false);
    expect(rollUp([row("c:2", null, "2026-01-01")])[0]).toEqual({ entity: "c:2", winner: null, conflicted: false });
  });

  it("marks an entity conflicted when a line-level disagreement was flagged", () => {
    expect(rollUp([row("c:3", "a", "2026-01-01"), row("c:3", null, "2026-01-02", true)])[0].conflicted).toBe(true);
  });

  it("gives the same winner whatever order the invoices arrive in", () => {
    const a = row("c:9", "b", "2026-01-01");
    const b = row("c:9", "a", "2026-01-01");
    expect(rollUp([a, b])[0].winner).toBe("a");
    expect(rollUp([b, a])[0].winner).toBe("a");
  });

  it("keeps entities separate", () => {
    expect(rollUp([row("p:1", "a", "2026-01-01"), row("c:1", "b", "2026-01-01")])).toHaveLength(2);
  });
});

describe("shouldWrite", () => {
  it("fill_blanks never replaces an existing value", () => {
    expect(shouldWrite(null, "a", "fill_blanks")).toBe(true);
    expect(shouldWrite("b", "a", "fill_blanks")).toBe(false);
  });
  it("overwrite replaces a different value but not the same one", () => {
    expect(shouldWrite("b", "a", "overwrite")).toBe(true);
    expect(shouldWrite("a", "a", "overwrite")).toBe(false);
  });
  it("never writes without a winner", () => {
    expect(shouldWrite("b", null, "overwrite")).toBe(false);
  });
});

describe("field keys and suggestion", () => {
  it("round-trips a field key", () => {
    expect(parseFieldKey(fieldKey("qbo_custom_field", "3"))).toEqual({ kind: "qbo_custom_field", ref: "3" });
    expect(parseFieldKey("qbo_class")).toEqual({ kind: "qbo_class", ref: null });
    expect(parseFieldKey("qbo_custom_field:")).toBeNull();
    expect(parseFieldKey("nonsense")).toBeNull();
  });

  const field = (key: string, values: [string, number][]): DiscoveredField => ({
    key, kind: "qbo_class", ref: null, label: key, level: "line",
    invoices: values.reduce((s, v) => s + v[1], 0), distinct: values.length,
    values: values.map(([value, count]) => ({ value, count })),
  });

  it("picks the field whose values look like the reps", () => {
    const f = [
      field("a", [["Head Office", 700], ["Warehouse", 300]]),
      field("b", [["SAR", 400], ["Omar Siddiqui", 300], ["Priya Nair", 100]]),
    ];
    expect(suggestField(f, REPS)).toBe("b");
  });

  it("does not guess below the threshold, and skips free text", () => {
    expect(suggestField([field("a", [["Head Office", 5]])], REPS)).toBeNull();
    const freeText = field("c", Array.from({ length: 41 }, (_, i) => [`Omar Siddiqui ${i}`, 1] as [string, number]));
    expect(suggestField([freeText], REPS)).toBeNull();
  });
});

describe("safety guards in the database half (source-level, no database needed)", () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const fs = require("fs") as typeof import("fs");
  const server = fs.readFileSync("lib/data-points/server.ts", "utf8");

  it("a sync only re-applies the mapping once the one-time invoice read has finished", () => {
    // Before that, only invoices a sync happened to touch carry values; a winner picked from that
    // handful could overwrite a rep.
    const quiet = server.slice(server.indexOf("export async function resolveOrgQuietly"));
    expect(quiet).toMatch(/backfillStatus !== "done"\) return/);
  });

  it("saving never wipes the organisation's mapping before the new one is written", () => {
    const save = server.slice(server.indexOf("export async function saveConfig"), server.indexOf("export interface ResolveSummary"));
    expect(save).not.toMatch(/db\.delete\(dataPointMappings\)\.where\(eq\(dataPointMappings\.orgId, orgId\)\)/);
    expect(save).toMatch(/onConflictDoUpdate/);
  });

  it("a running backfill that stopped reporting can be restarted", () => {
    expect(server).toMatch(/STALE_RUN_MS/);
    const route = fs.readFileSync("app/api/data-points/route.ts", "utf8");
    expect(route).toMatch(/isBackfillRunning\(settings\)/);
  });
});
