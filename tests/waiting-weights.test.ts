import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decide, fingerprint, readWaiting, withEntry, type Waiting } from "@/lib/dyeing/waiting-weights";

const lines = (qty: number) => [{ itemId: "dye", picks: [{ lotId: "a", qty }] }];
const entry = (over: Partial<Waiting> = {}): Waiting => ({ batchId: "b1", lines: lines(2.5), before: "", ...over });

describe("weights kept while the internet is down", () => {
  it("sends only when nobody changed the batch meanwhile", () => {
    expect(decide(entry(), { consumed: false, saved: "" })).toBe("send");
    expect(decide(entry(), { consumed: false, saved: fingerprint(lines(3)) })).toBe("changed");
    expect(decide(entry(), { consumed: true, saved: "" })).toBe("used");
  });
  it("sees that the first try had arrived after all", () => {
    expect(decide(entry(), { consumed: false, saved: fingerprint(lines(2.5)) })).toBe("done");
    expect(decide(entry(), { consumed: true, saved: fingerprint(lines(2.5)) })).toBe("done");
  });
  it("a fingerprint ignores order", () => {
    const two = [{ itemId: "x", picks: [{ lotId: "1", qty: 1 }, { lotId: "2", qty: 2 }] }];
    expect(fingerprint(two)).toBe(fingerprint([{ itemId: "x", picks: [...two[0].picks].reverse() }]));
  });
  it("keeps the newest weights of a batch, compared with the first starting point", () => {
    const list = withEntry([entry({ before: "start" })], entry({ lines: lines(4), before: "later" }));
    expect(list).toEqual([entry({ lines: lines(4), before: "start" })]);
  });
  it("survives damaged storage", () => {
    expect(readWaiting({ getItem: () => "{oops" })).toEqual([]);
    expect(readWaiting({ getItem: () => "{}" })).toEqual([]);
  });
  it("only weights are ever sent again", () => {
    const src = readFileSync("components/loads/waiting-weights.tsx", "utf8");
    expect(src).not.toMatch(/method: "(POST|PATCH|DELETE)"/);
  });
});
