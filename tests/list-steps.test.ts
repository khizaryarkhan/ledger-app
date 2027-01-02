import { describe, expect, it } from "vitest";
import { claimStep, claimTab, formulaStep, reworkTab } from "@/lib/dyeing/list-steps";

describe("the step offered on a formula", () => {
  const step = (status: string, latestTrial: string | null) => formulaStep({ status, latestTrial })?.label ?? null;
  it("is approved as it is, or after the customer's answer where a lab dip was recorded on it", () => {
    expect(step("Draft", null)).toBe("Approve");
    expect(step("Trial", "Pending")).toBe("Record answer");
    expect(step("Trial", "Approved")).toBe("Approve");
  });
  it("never offers approval of what the customer turned down", () => {
    expect(step("Trial", "Rejected")).toBe("See what was wrong");
    expect(step("Trial", "Adjust")).toBe("See what was wrong");
  });
  it("offers nothing once approved or retired", () => {
    expect(step("Approved", "Approved")).toBeNull();
    expect(step("Retired", null)).toBeNull();
  });
});

describe("where a returned line stands", () => {
  const tab = (o: object) => reworkTab({ returnStatus: "Posted", pending: 0, batches: [], ...o });
  it("waits for a batch while any of it is unplanned", () => {
    expect(tab({ pending: 5, batches: [{ status: "Running" }] })).toBe("plan");
  });
  it("is in work until every batch is done, and a cancelled batch does not count", () => {
    expect(tab({ batches: [{ status: "Done" }, { status: "Planned" }] })).toBe("work");
    expect(tab({ batches: [{ status: "Done" }, { status: "Cancelled" }] })).toBe("done");
  });
  it("is void with its return", () => expect(tab({ returnStatus: "Void", pending: 5 })).toBe("void"));
});

describe("loss claims", () => {
  it("puts waived, withdrawn and credited claims together with no step", () => {
    for (const s of ["Waived", "Withdrawn", "Credited"]) { expect(claimTab(s)).toBe("settled"); expect(claimStep(s)).toBeNull(); }
    expect(claimStep("Open")).toBe("Agree amount");
    expect(claimStep("Agreed")).toBe("Issue credit note");
  });
});
