import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { weightQuestion } from "@/lib/dyeing/loss";

describe("a finished weight that looks wrong", () => {
  it("is asked about when more came out than went in", () => {
    expect(weightQuestion(306, 310, 8)).toContain("4 kg more came out than went in");
    expect(weightQuestion(306, 306, 8)).toBeNull();
  });
  it("is asked about over the customer's tolerance, or over the usual when none is set", () => {
    expect(weightQuestion(100, 95, 8)).toBeNull();
    expect(weightQuestion(100, 90, 8)).toContain("over the 8% allowed");
    expect(weightQuestion(100, 85, null)).toBeNull();
    expect(weightQuestion(100, 70, null)).toContain("over what is usual");
  });
  it("says nothing about figures not entered yet", () => { expect(weightQuestion(100, 0, 8)).toBeNull(); expect(weightQuestion(0, 10, 8)).toBeNull(); });
});

describe("correcting it after the batch is finished", () => {
  const server = readFileSync(join(__dirname, "..", "lib/dyeing/finishing-server.ts"), "utf8");
  const fn = server.slice(server.indexOf("export async function correctFinished"), server.indexOf("export async function recordShade"));
  it("is refused once goods left, were re-dyed or are in a claim, and checked again as it is written", () => {
    expect(fn).toMatch(/if \(state\.fixedBy\) fail/);
    expect(fn.match(/, free\)/g)?.length).toBe(2);
  });
  it("needs a reason, and is not open to the shared floor login", () => {
    expect(fn).toContain("Say why the weight is being corrected.");
    const route = readFileSync(join(__dirname, "..", "app/api/production/batches/[id]/finishing/route.ts"), "utf8");
    expect(route).toMatch(/"correct"\) \{[\s\S]{0,200}role === FLOOR_ROLE\) throw/);
  });
});

describe("weighed means every ingredient", () => {
  it("is not claimed for a batch half weighed", async () => {
    const { allWeighed } = await import("@/lib/dyeing/batch-list");
    const formula = { lines: [{ itemId: "a" }, { itemId: "b" }] };
    expect(allWeighed(formula, [{ itemId: "a" }])).toBe(false);
    expect(allWeighed(formula, [{ itemId: "a" }, { itemId: "b" }])).toBe(true);
    expect(allWeighed(null, null)).toBe(false);
  });
});
