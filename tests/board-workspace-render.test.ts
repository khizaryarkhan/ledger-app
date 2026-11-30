import { describe, it, expect } from "vitest";
import React, { createElement } from "react";
import { renderToString } from "react-dom/server";
import { BoardWorkspace } from "@/components/board-workspace";
import { localToday } from "@/lib/format";
import { addDaysYmd } from "@/lib/workspace-queue";
import type { BoardRow } from "@/components/board-list";

// Next compiles JSX with the automatic runtime; Vitest uses the classic one, which needs React in scope.
(globalThis as { React?: typeof React }).React = React;

/** A synthetic date relative to the viewer's today, so the test never goes stale. */
const plusDays = (n: number): string => addDaysYmd(localToday(), n);

function row(over: Partial<BoardRow> & { inv?: any } = {}): BoardRow {
  const { inv, ...rest } = over;
  return {
    inv: { id: "i1", invoiceNumber: "INV-1", currency: "EUR", dueDate: plusDays(-10), ...inv },
    custId: "c1", custName: "Acme Ltd", projName: null, regionName: null, repName: null,
    stageLabel: "New", bal: 1000, days: 10, email: "a@acme.test", lastSent: null, lastRef: null,
    ...rest,
  };
}

function render(rows: BoardRow[]): string {
  // React's server output separates adjacent text nodes with <!-- --> markers; strip them to read the text.
  return renderToString(createElement(BoardWorkspace, { rows, comments: [], refresh: () => {} })).replace(/<!-- -->/g, "");
}

describe("BoardWorkspace render", () => {
  it("says so when nothing matches the filters", () => {
    expect(render([])).toContain("No open invoices match the current filters.");
  });

  it("shows the queue, collectable cash and the coming-up list", () => {
    const html = render([
      row(),
      row({ custId: "c2", custName: "Beta Co", inv: { id: "i2", invoiceNumber: "INV-2", currency: "EUR", dueDate: plusDays(-5), promiseDate: plusDays(3) }, days: 5, bal: 400 }),
      row({ custId: "c3", custName: "Gamma Co", inv: { id: "i3", invoiceNumber: "INV-3", currency: "EUR", dueDate: plusDays(2) }, days: -2, bal: 250 }),
    ]);
    expect(html).toContain("Needs you today");
    expect(html).toContain("to collect");
    expect(html).toContain("Coming up this week");
    expect(html).toContain("Beta Co");
    expect(html).toContain("Gamma Co");
  });

  it("separates disputed money as blocked and never uses the word promise", () => {
    const html = render([
      row({ bal: 700 }),
      row({ inv: { id: "i4", invoiceNumber: "INV-4", currency: "EUR", dueDate: plusDays(-20), hasOpenDispute: true }, days: 20, bal: 300 }),
    ]);
    expect(html).toContain("disputed");
    expect(html).toContain("Blocked");
    expect(html.toLowerCase()).not.toContain("promis");
  });

  it("offers one reviewed batch send when several customers only need a reminder", () => {
    const html = render([
      row({ custId: "a", custName: "A Co", inv: { id: "a1", invoiceNumber: "A-1", currency: "EUR", dueDate: plusDays(-9) } }),
      row({ custId: "b", custName: "B Co", inv: { id: "b1", invoiceNumber: "B-1", currency: "EUR", dueDate: plusDays(-9) } }),
    ]);
    expect(html).toContain("2 customers just need a reminder");
    expect(html).toContain("You review the emails before anything is sent.");
  });
});
