import { describe, expect, it } from "vitest";
import { BOARD_STAGES, TILES, daysBetween, dueWords, firstFirst, groupSamples, nextStep, onBoard, testProgress, type BoardSample } from "@/lib/dyeing/sample-board";
import { SAMPLE_STAGE, type SampleStage } from "@/lib/dyeing/samples";
import { familyOf, screenColour } from "@/lib/dyeing/colour-reading";

const TODAY = "2027-01-02";
const of = (p: Partial<BoardSample> = {}): BoardSample => ({
  id: "a", sampleNo: "SMP-0001", partyName: "Primark", colour: "Navy", colourFamily: "navy", depth: "dark", kind: "dip", status: "Open", stage: "formula", rush: false, neededBy: null, receivedDate: "2027-01-01",
  grams: 100, hasFabric: true, itemName: "Jersey", tests: 1, askedTests: null, testsLeft: [], sentOn: null, customerSaid: null, ...p,
});
const tile = (key: string) => TILES.find(t => t.key === key)!.is;

describe("the samples board", () => {
  it("has a column for every open stage, and none for what is over", () => {
    const over: SampleStage[] = ["closed", "cancelled"];
    expect(BOARD_STAGES.map(b => b.key).sort()).toEqual((Object.keys(SAMPLE_STAGE) as SampleStage[]).filter(s => !over.includes(s)).sort());
    expect(over.map(stage => onBoard({ stage }))).toEqual([false, false]);
  });
  it("offers the next step of every open stage, and nothing for what is over", () => {
    for (const b of BOARD_STAGES) expect(nextStep(of({ stage: b.key })), b.key).not.toBeNull();
    expect(nextStep(of({ stage: "closed" }))).toBeNull();
    const at = (tests: number, testsLeft: string[]) => nextStep({ stage: "test", tests, testsLeft })!.label;
    expect([at(0, ["pH"]), at(1, ["pH"]), at(1, [])]).toEqual(["Test the fabric", "Record the other tests", "Choose the fabric"]);
  });
  it("says when it is due in words, and nothing once it is closed", () => {
    const due = (neededBy: string | null, status = "Open") => dueWords({ neededBy, status }, TODAY);
    expect([due("2026-12-30"), due("2027-01-01"), due(TODAY), due("2027-01-03"), due("2027-02-02")].map(d => d!.text)).toEqual(["3 days late", "1 day late", "Due today", "Due tomorrow", "Due in 31 days"]);
    expect([due(TODAY)!.tone, due("2027-02-02")!.tone]).toEqual(["late", "ok"]);
    expect([due(null), due(TODAY, "Closed")]).toEqual([null, null]);
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
  });
  it("puts late work first, then a rush, then the nearest date", () => {
    const rows = [of({ id: "none" }), of({ id: "later", neededBy: "2027-01-20" }), of({ id: "rush", rush: true }), of({ id: "late", neededBy: "2027-01-01" })];
    expect(rows.sort(firstFirst(TODAY)).map(r => r.id)).toEqual(["late", "rush", "later", "none"]);
  });
  it("counts an answered lab dip once, and nothing that is closed", () => {
    const waits = of({ stage: "answer" }), said = of({ stage: "answer", customerSaid: { text: "Yes to A" } });
    expect([tile("customer")(waits, TODAY), tile("customer")(said, TODAY), tile("said")(said, TODAY)]).toEqual([true, false, true]);
    for (const t of TILES) expect(t.is(of({ status: "Closed", stage: "closed", rush: true, neededBy: TODAY, customerSaid: { text: "x" } }), TODAY), t.key).toBe(false);
  });
  it("shows test progress only when tests were asked for", () => {
    expect([testProgress({ askedTests: null, testsLeft: [] }), testProgress({ askedTests: ["gsm", "ph"], testsLeft: ["pH"] })]).toEqual([null, { done: 1, of: 2 }]);
  });
});

describe("groups of the list", () => {
  it("keeps every row, in the order of the work or of the calendar, with its totals", () => {
    const rows = [of({ id: "1", neededBy: "2027-01-20", stage: "answer" }), of({ id: "2", neededBy: TODAY, rush: true }), of({ id: "3", stage: "test", grams: null }), of({ id: "4", neededBy: "2026-12-01", stage: "closed", status: "Closed" })];
    const due = groupSamples(rows, "due", TODAY);
    expect(due.map(g => g.key)).toEqual(["Due today", "Later", "No date", "Closed or cancelled"]);
    expect(due[0]).toMatchObject({ due: 1, rush: 1, grams: 100 });
    expect(groupSamples(rows, "stage", TODAY).map(g => g.key)).toEqual(["To test", "Ready to dye a lab dip", "Waiting for the customer", "Closed"]);
    for (const by of ["none", "customer", "stage", "due", "colour", "fabric"] as const) expect(groupSamples(rows, by, TODAY).flatMap(g => g.rows).length, by).toBe(rows.length);
  });
  it("goes by name, with what is not known at the end", () => {
    const rows = [of({ colourFamily: null }), of({ colourFamily: "red" }), of({ colourFamily: "blue" }), of({ colourFamily: null, kind: "test" })];
    expect(groupSamples(rows, "colour", TODAY).map(g => g.key)).toEqual(["Blue", "Red", "Not set", "Testing only"]);
  });
});

describe("a measured colour on a screen", () => {
  it("shows white, black and grey as they are, and a red as red", () => {
    expect([screenColour({ L: 100, a: 0, b: 0 }), screenColour({ L: 0, a: 0, b: 0 })]).toEqual(["#ffffff", "#000000"]);
    expect(screenColour({ L: 53.585, a: 0, b: 0 })).toMatch(/^#(7f|80|81)(7f|80|81)(7f|80|81)$/);
    const red = { L: 53.24, a: 80.09, b: 67.2 };
    expect(screenColour(red)).toMatch(/^#f[d-f]0[0-4]0[0-4]$/);
    expect(familyOf(red)).toBe("red");
  });
  it("a colour no screen can show is still a colour", () => expect(screenColour({ L: 60, a: -120, b: 90 })).toMatch(/^#[0-9a-f]{6}$/));
});
