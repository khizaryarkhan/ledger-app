import { describe, expect, it } from "vitest";
import { isBillable, isChargedRework } from "@/lib/dyeing/billable";

const b = (reworkLineId: string | null = null, fault: string | null = null, charge: boolean | null = null) => ({ reworkLineId, fault, charge });

describe("isBillable", () => {
  it("bills delivered goods whichever batch they came out of, a re-dye included", () => {
    expect(isBillable(b())).toBe(true);
  });
  it("bills returned goods again only when it was the customer's fault and someone chose to charge", () => {
    expect(isBillable(b("r1", "exporter", true))).toBe(true);
    expect(isBillable(b("r1", "exporter", false))).toBe(false);
    expect(isBillable(b("r1", "dyer", true))).toBe(false);
    expect(isBillable(b("r1", "review", false))).toBe(false);
    expect(isBillable(b("r1"))).toBe(false);
  });
  it("only calls it chargeable rework when goods came back", () => {
    expect(isChargedRework(b())).toBe(false);
    expect(isChargedRework(b("r1", "exporter", true))).toBe(true);
  });
});
