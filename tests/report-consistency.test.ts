import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (f: string) => readFileSync(f, "utf8");

/**
 * The reports read as one product: they share one frame (period controls, centred title block, centred sheet, and
 * for the grouped reports the Customise panel). These checks stop a report quietly going back to its own chrome.
 */
describe("report consistency", () => {
  const GROUPED = [
    "app/(app)/accounting/reports/journal/page.tsx",
    "app/(app)/accounting/reports/general-ledger/page.tsx",
    "app/(app)/accounting/reports/trial-balance/page.tsx",
  ];
  const STATEMENT_LIKE = [
    "app/(app)/accounting/reports/[statement]/page.tsx",
    "components/cash-flow-report.tsx",
    "components/finance-reports.tsx",
    ...GROUPED,
  ];

  it("the Journal, General Ledger and Trial Balance have the same toolbar: period, collapse, Customise, columns drawer", () => {
    for (const f of GROUPED) {
      const src = read(f);
      expect(src, f).toMatch(/ReportToolbar/);
      expect(src, f).toMatch(/CollapseButtons/);
      expect(src, f).toMatch(/CustomiseButton/);
      expect(src, f).toMatch(/ColumnsDrawer/);
      expect(src, f).toMatch(/ReportTitleBlock/);
      expect(src, f).toMatch(/useStoredColumns/);
    }
  });

  it("every statement-style report sits in the shared centred sheet with the shared title block", () => {
    for (const f of STATEMENT_LIKE) {
      const src = read(f);
      expect(src, f).toMatch(/ReportSheet|ReportToolbar/);
    }
    for (const f of ["app/(app)/accounting/reports/[statement]/page.tsx", "components/cash-flow-report.tsx"]) {
      expect(read(f), f).toMatch(/<ReportSheet narrow>/);
      expect(read(f), f).toMatch(/<ReportTitleBlock/);
    }
  });

  it("no report card is pinned to the left with a fixed max width and no centring", () => {
    for (const f of STATEMENT_LIKE) {
      expect(read(f), f).not.toMatch(/max-w-(xl|2xl|3xl)\b/);
    }
  });

  it("the shared sheet and the report canvas are centred", () => {
    expect(read("components/report-frame.tsx")).toMatch(/mx-auto w-full/);
    expect(read("components/ui.tsx")).toMatch(/mx-auto w-full max-w-\[1400px\]/);
  });

  it("no report builds its own From/To date inputs next to its title any more (the shared period controls do)", () => {
    for (const f of [...GROUPED, "app/(app)/accounting/reports/[statement]/page.tsx", "components/cash-flow-report.tsx"]) {
      expect(read(f), f).not.toMatch(/<input type="date"/);
    }
  });
});
