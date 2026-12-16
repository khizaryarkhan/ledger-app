import { readFileSync } from "fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/db", () => ({ db: {} }));
import { pendingDuplicate, proposalKey } from "@/lib/pax/duplicates";
import { restoreTypedNames, typedSpan } from "@/lib/pax/exact-names";

describe("proposalKey", () => {
  it("keys a numbered document by type and number, ignoring case and spacing", () => {
    const a = proposalKey("POST", "/api/documents/Invoice", { docNumber: "INV 4642", partyId: "c1" });
    const b = proposalKey("POST", "/api/documents/Invoice", { docNumber: " inv   4642 ", partyId: "c2" });
    expect(a).toBe(b);
    expect(proposalKey("POST", "/api/documents/Bill", { docNumber: "INV 4642" })).not.toBe(a);
  });

  it("keys a purchase document by supplier reference only when it has no number", () => {
    expect(proposalKey("POST", "/api/documents/Bill", { reference: "S-9", partyId: "s1" })).toBe("doc:Bill:ref:s1:s-9");
    expect(proposalKey("POST", "/api/documents/Invoice", { reference: "PO-1", partyId: "c1" })).toBeNull();
  });

  it("keys named records by name and leaves edits, emails and notes unguarded", () => {
    expect(proposalKey("POST", "/api/parties/customers", { name: "  JMK  Group " })).toBe(proposalKey("POST", "/api/parties/customers", { name: "jmk group" }));
    expect(proposalKey("PATCH", "/api/parties/customers/1", { name: "X" })).toBeNull();
    expect(proposalKey("POST", "/api/communications", { subject: "hi" })).toBeNull();
  });
});

describe("pendingDuplicate", () => {
  it("refuses a change identical to one already waiting", () => {
    const key = proposalKey("POST", "/api/documents/Invoice", { docNumber: "4642" });
    expect(pendingDuplicate(key, [key])).toMatch(/already waiting/);
    expect(pendingDuplicate(key, [proposalKey("POST", "/api/documents/Invoice", { docNumber: "4643" })])).toBeNull();
    expect(pendingDuplicate(null, [key])).toBeNull();
  });
});

describe("the guard is wired where changes run", () => {
  it("is checked when a proposal is made and again right before Apply", () => {
    const chat = readFileSync("app/api/pax-console/chat/route.ts", "utf8");
    const apply = readFileSync("app/api/pax-console/actions/[id]/route.ts", "utf8");
    expect(chat).toContain("duplicateRefusal(");
    expect(chat).toContain("pendingDuplicate(");
    // The Apply check must come before the claim that runs the change.
    expect(apply.indexOf("duplicateRefusal(")).toBeGreaterThan(0);
    expect(apply.indexOf("duplicateRefusal(")).toBeLessThan(apply.indexOf("One atomic claim"));
  });
});

describe("exact names", () => {
  it("restores the user's own spacing when the model tidied it", () => {
    const msg = "Create supplier zChristopher  Scott and zGary Marshall.";
    expect(typedSpan("zChristopher Scott", msg)).toBe("zChristopher  Scott");
    expect(restoreTypedNames({ name: "zChristopher Scott", email: "a@b.co" }, msg)).toEqual({ name: "zChristopher  Scott", email: "a@b.co" });
  });

  it("never invents or rewrites a name the user did not write, and does not mutate", () => {
    const body = { name: "Someone Else" };
    expect(restoreTypedNames(body, "Create supplier JMK Group")).toEqual({ name: "Someone Else" });
    expect(body).toEqual({ name: "Someone Else" });
  });

  it("does nothing when the span is ambiguous", () => {
    expect(typedSpan("Ark", "Ark and ark again")).toBeNull();
  });
});
