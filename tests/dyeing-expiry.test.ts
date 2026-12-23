import { describe, expect, it } from "vitest";
import { expiryHorizon, expiryRisk } from "@/lib/dyeing/expiry";

describe("dye and chemical expiry", () => {
  it("is expired only after the expiry date", () => {
    expect(expiryRisk("2026-12-22", "2026-12-23")).toBe("expired");
    expect(expiryRisk("2026-12-23", "2026-12-23")).toBe("soon");
  });

  it("warns up to 30 days ahead, across a year end", () => {
    expect(expiryHorizon("2026-12-23")).toBe("2027-01-22");
    expect(expiryRisk("2027-01-22", "2026-12-23")).toBe("soon");
    expect(expiryRisk("2027-01-23", "2026-12-23")).toBeNull();
  });

  it("says nothing about a lot with no expiry date", () => {
    expect(expiryRisk(null, "2026-12-23")).toBeNull();
    expect(expiryRisk("", "2026-12-23")).toBeNull();
  });
});
