import { describe, it, expect } from "vitest";
import {
  defaultSettings, reconcileSettings, setColumnVisible, moveItem, visibleColumns,
  addSortRule, setSortBy, setSortDir, removeSortRule, sortRows, pageOf, isDefaultSettings,
  type SettingsSchema,
} from "@/lib/table-settings";

const SCHEMA: SettingsSchema = {
  columns: [
    { id: "date", label: "Date", defaultOn: true },
    { id: "type", label: "Type", defaultOn: true },
    { id: "memo", label: "Memo", defaultOn: false },
    { id: "total", label: "Total", defaultOn: true },
  ],
  sortable: ["date", "type", "total"],
  defaultSort: [{ by: "date", dir: "desc" }],
};

describe("table settings: reading a stored value", () => {
  it("starts from the screen's own defaults", () => {
    const s = defaultSettings(SCHEMA);
    expect(s.columns.map(c => c.visible)).toEqual([true, true, false, true]);
    expect(s.sort).toEqual([{ by: "date", dir: "desc" }]);
    expect(s.rowsPerPage).toBe(50);
    expect(s.rowHeight).toBe("cozy");
    expect(s.altRows).toBe(false);
  });

  it("keeps a valid stored value", () => {
    const stored = {
      columns: [
        { id: "total", visible: true }, { id: "date", visible: false },
        { id: "type", visible: true }, { id: "memo", visible: true },
      ],
      sort: [{ by: "total", dir: "asc" }],
      rowsPerPage: 100, rowHeight: "compact", altRows: true,
    };
    expect(reconcileSettings(SCHEMA, stored)).toEqual(stored);
  });

  it("drops removed columns and appends new ones at their default", () => {
    const s = reconcileSettings(SCHEMA, { columns: [{ id: "gone", visible: true }, { id: "date", visible: true }] });
    expect(s.columns.map(c => c.id)).toEqual(["date", "type", "memo", "total"]);
    expect(s.columns.find(c => c.id === "memo")?.visible).toBe(false);
  });

  it("rejects values the screen does not offer", () => {
    const s = reconcileSettings(SCHEMA, {
      sort: [{ by: "memo", dir: "asc" }, { by: "date", dir: "sideways" }],
      rowsPerPage: 7, rowHeight: "huge", altRows: "yes",
    });
    expect(s.sort).toEqual([{ by: "date", dir: "desc" }]); // fell back to default
    expect(s.rowsPerPage).toBe(50);
    expect(s.rowHeight).toBe("cozy");
    expect(s.altRows).toBe(false);
  });

  it("survives junk of any shape", () => {
    for (const junk of [null, undefined, 5, "x", [], { columns: "no" }]) {
      expect(reconcileSettings(SCHEMA, junk).columns).toHaveLength(4);
    }
  });

  it("never leaves a table with no visible column", () => {
    const allOff = { columns: SCHEMA.columns.map(c => ({ id: c.id, visible: false })) };
    expect(reconcileSettings(SCHEMA, allOff).columns.filter(c => c.visible)).toHaveLength(1);
  });

  it("caps the number of sort rules and ignores duplicates", () => {
    const s = reconcileSettings(SCHEMA, {
      sort: [{ by: "date", dir: "asc" }, { by: "date", dir: "desc" }, { by: "type", dir: "asc" }, { by: "total", dir: "asc" }],
    });
    expect(s.sort.map(r => r.by)).toEqual(["date", "type", "total"]);
    expect(s.sort[0].dir).toBe("asc");
  });
});

describe("table settings: columns", () => {
  it("refuses to hide the last visible column", () => {
    const one = [
      { id: "date", visible: true }, { id: "type", visible: false },
      { id: "memo", visible: false }, { id: "total", visible: false },
    ];
    expect(setColumnVisible(one, "date", false)).toBe(one);
    expect(setColumnVisible(one, "type", true).filter(c => c.visible)).toHaveLength(2);
  });

  it("moves an item without mutating and clamps the target", () => {
    const base = ["a", "b", "c", "d"];
    expect(moveItem(base, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moveItem(base, 3, -9)).toEqual(["d", "a", "b", "c"]);
    expect(moveItem(base, 9, 0)).toEqual(base);
    expect(base).toEqual(["a", "b", "c", "d"]);
  });

  it("renders only visible columns, in the user's order", () => {
    const cols = moveItem(defaultSettings(SCHEMA).columns, 3, 0);
    expect(visibleColumns(SCHEMA.columns, cols).map(d => d.id)).toEqual(["total", "date", "type"]);
  });
});

describe("table settings: sort rules", () => {
  it("adds a rule on an unused sortable column, up to the limit", () => {
    const two = addSortRule(SCHEMA, SCHEMA.defaultSort);
    expect(two.map(r => r.by)).toEqual(["date", "type"]);
    const three = addSortRule(SCHEMA, two);
    expect(three).toHaveLength(3);
    expect(addSortRule(SCHEMA, three)).toBe(three);
  });

  it("will not sort twice on one column", () => {
    const two = addSortRule(SCHEMA, SCHEMA.defaultSort);
    expect(setSortBy(two, 1, "date")).toBe(two);
    expect(setSortBy(two, 1, "total")[1].by).toBe("total");
  });

  it("changes direction and keeps at least one rule", () => {
    expect(setSortDir(SCHEMA.defaultSort, 0, "asc")[0].dir).toBe("asc");
    expect(removeSortRule(SCHEMA.defaultSort, 0)).toBe(SCHEMA.defaultSort);
  });
});

describe("table settings: sorting and paging", () => {
  type Row = { id: number; date: string; type: string; total: number | null };
  const rows: Row[] = [
    { id: 1, date: "2026-01-02", type: "Bill", total: 10 },
    { id: 2, date: "2026-03-01", type: "Bill", total: 5 },
    { id: 3, date: "2026-02-01", type: "Expense", total: null },
    { id: 4, date: "2026-02-01", type: "Bill", total: 7 },
  ];
  const valueOf = (r: Row, by: string) => (r as unknown as Record<string, unknown>)[by];

  it("sorts by the first rule, then breaks ties with the next", () => {
    const out = sortRows(rows, [{ by: "date", dir: "desc" }, { by: "type", dir: "asc" }], valueOf);
    expect(out.map(r => r.id)).toEqual([2, 4, 3, 1]);
  });

  it("keeps blanks last whichever way it sorts", () => {
    expect(sortRows(rows, [{ by: "total", dir: "asc" }], valueOf).map(r => r.id)).toEqual([2, 4, 1, 3]);
    expect(sortRows(rows, [{ by: "total", dir: "desc" }], valueOf).map(r => r.id)).toEqual([1, 4, 2, 3]);
  });

  it("is stable and does not mutate its input", () => {
    const copy = rows.slice();
    const out = sortRows(rows, [{ by: "type", dir: "asc" }], valueOf);
    expect(out.map(r => r.id)).toEqual([1, 2, 4, 3]); // Bills keep their original order
    expect(rows).toEqual(copy);
  });

  it("sorts text with embedded numbers naturally", () => {
    const mixed = [{ n: "INV-10" }, { n: "INV-9" }, { n: "INV-100" }];
    const out = sortRows(mixed, [{ by: "n", dir: "asc" }], (r, by) => (r as Record<string, unknown>)[by]);
    expect(out.map(r => r.n)).toEqual(["INV-9", "INV-10", "INV-100"]);
  });

  it("pages rows and clamps the page into range", () => {
    const many = Array.from({ length: 120 }, (_, i) => i);
    expect(pageOf(many, 1, 50)).toMatchObject({ page: 1, pages: 3 });
    expect(pageOf(many, 3, 50).rows).toHaveLength(20);
    expect(pageOf(many, 99, 50).page).toBe(3);
    expect(pageOf(many, 0, 50).page).toBe(1);
    expect(pageOf([], 1, 50)).toEqual({ rows: [], page: 1, pages: 1 });
  });

  it("knows whether settings are the defaults", () => {
    expect(isDefaultSettings(SCHEMA, defaultSettings(SCHEMA))).toBe(true);
    expect(isDefaultSettings(SCHEMA, { ...defaultSettings(SCHEMA), altRows: true })).toBe(false);
  });
});
