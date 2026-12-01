import { describe, it, expect } from "vitest";
import { groupComingUp, type ComingEvent } from "@/lib/workspace-queue";

const ev = (custId: string, kind: ComingEvent["kind"], date: string, amt = 100): ComingEvent =>
  ({ custId, name: custId, kind, date, amount: { EUR: amt }, count: 1 });

describe("groupComingUp", () => {
  it("folds several chases on one day into one row with the combined amount", () => {
    const rows = groupComingUp([ev("a", "chase", "2026-12-02", 100), ev("b", "chase", "2026-12-02", 50), ev("c", "chase", "2026-12-02", 25)]);
    expect(rows).toHaveLength(1);
    const r = rows[0];
    expect(r.type).toBe("chases");
    if (r.type === "chases") {
      expect(r.events.map(e => e.custId)).toEqual(["a", "b", "c"]);
      expect(r.amount).toEqual({ EUR: 175 });
    }
  });

  it("leaves a lone chase, commitments and due dates as plain rows", () => {
    const rows = groupComingUp([ev("a", "commitment", "2026-12-02"), ev("b", "chase", "2026-12-02"), ev("c", "due", "2026-12-02")]);
    expect(rows.map(r => r.type)).toEqual(["single", "single", "single"]);
  });

  it("keeps different days apart and keeps the input order", () => {
    const rows = groupComingUp([
      ev("a", "chase", "2026-12-02"), ev("b", "commitment", "2026-12-02"), ev("c", "chase", "2026-12-02"),
      ev("d", "chase", "2026-12-03"),
    ]);
    expect(rows.map(r => r.type)).toEqual(["chases", "single", "single"]);
    const first = rows[0];
    if (first.type === "chases") expect(first.events).toHaveLength(2);
  });

  it("never adds money across currencies", () => {
    const a = ev("a", "chase", "2026-12-02", 10);
    const b = { ...ev("b", "chase", "2026-12-02"), amount: { USD: 5 } };
    const r = groupComingUp([a, b])[0];
    if (r.type === "chases") expect(r.amount).toEqual({ EUR: 10, USD: 5 });
  });
});
