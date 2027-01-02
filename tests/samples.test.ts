import { describe, expect, it } from "vitest";
import { fabricReceived, weightProblem, findingsText, fibreMismatch, readFabricTest, readSample, sampleEnd, sampleStage, sampleSteps, resultTable, standing } from "@/lib/dyeing/samples";
import { TOLERANCES, isUsualTolerance, toleranceText, limitsText, lightsText, readMeasured, resultRows, testsMissing, foundBefore, resultLines, gradesOf, RESULT_PARTS, SAMPLE_METRICS, countFound, saveWords } from "@/lib/dyeing/sample-request";
import { NO_LIMITS } from "@/lib/dyeing/testing";
import { BUILT_IN, parseFibres, parseSpec } from "@/lib/dyeing/material-spec";

const ID = "11111111-1111-4111-8111-111111111111";
const FIBRES = BUILT_IN.fibre;
const sample = (p: object = {}) => readSample({ receivedDate: "2026-12-29", colour: "Bottle green", ...p });
const test = (p: object = {}) => readFabricTest({ testDate: "2026-12-29", itemId: ID, gsm: "182", ...p }, FIBRES);
const errorOf = (r: object) => ("error" in r ? (r as { error: string }).error : "");

describe("a sample as it is received", () => {
  it("needs a day and a colour, and nothing else", () => {
    const r = sample();
    expect("sample" in r && r.sample).toMatchObject({ colour: "Bottle green", itemId: null, grams: null, hasFabric: true });
    expect(errorOf(sample({ colour: " " }))).toMatch(/which colour/);
    expect(errorOf(sample({ receivedDate: "2026-02-30" }))).toMatch(/day it was received/);
  });
  it("a shade record replaces the typed colour", () => {
    const r = sample({ shadeId: ID });
    expect("sample" in r && [r.sample.shadeId, r.sample.colour]).toEqual([ID, null]);
  });
  it("a colour reference alone keeps nothing about a fabric", () => {
    const r = sample({ hasFabric: false, itemId: ID, grams: 40, statedFabric: "jersey", size: "A4" });
    expect("sample" in r && r.sample).toMatchObject({ hasFabric: false, itemId: null, grams: null, statedFabric: null, size: null });
  });
  it("refuses a weight, a date or a text that cannot be right, never cuts it short in silence", () => {
    expect(errorOf(sample({ grams: "0" }))).toMatch(/grams/);
    expect(errorOf(sample({ grams: "ten" }))).toMatch(/grams/);
    expect(errorOf(sample({ neededBy: "2026-12-01" }))).toMatch(/before the day/);
    expect(errorOf(sample({ statedFabric: "x".repeat(256) }))).toMatch(/under 255/);
  });
  it("stands at: to test, then ready to dye a lab dip", () => {
    const at = (tests: number, hasFabric = true, status = "Open") => sampleStage({ status, hasFabric, tests, dips: [] });
    expect([at(0), at(1), at(0, false), at(1, true, "Closed"), at(0, true, "Cancelled")]).toEqual(["test", "formula", "formula", "closed", "cancelled"]);
  });
});

describe("a fabric test", () => {
  it("keeps the findings and the fabric chosen", () => {
    const r = test({ fibres: [{ fibre: "elastane", pct: "5" }, { fibre: "Cotton", pct: "95" }, { fibre: "", pct: "" }], width: "60" });
    expect("test" in r && r.test.itemId).toBe(ID);
    expect("test" in r && findingsText(r.test.figures)).toBe("95% Cotton 5% Elastane · 182 gsm · 60 in open");
  });
  it("is not a test without a finding, nor without a fabric", () => {
    expect(errorOf(test({ gsm: "" }))).toMatch(/at least one result/);
    expect(errorOf(test({ itemId: "" }))).toMatch(/fabric this is/);
  });
  it("shares add up to 100 or are left out", () => {
    expect(errorOf(test({ fibres: [{ fibre: "Cotton", pct: 60 }, { fibre: "Polyester", pct: 30 }] }))).toMatch(/add up to 90/);
    expect(errorOf(test({ fibres: [{ fibre: "Cotton", pct: 60 }, { fibre: "Polyester" }] }))).toMatch(/every fibre, or for none/);
    expect(errorOf(test({ gsm: "", fibres: [{ fibre: "Cotton" }] }))).toBe("");
  });
  it("asks when the fibres do not look like the fabric chosen", () => {
    const cvc = [{ fibre: "Cotton", pct: 60 }, { fibre: "Polyester", pct: 40 }];
    expect(fibreMismatch([{ fibre: "Cotton", pct: 100 }], cvc)).toMatch(/lists Polyester/);
    expect(fibreMismatch([...cvc, { fibre: "Elastane" }], cvc)).toMatch(/found Elastane/);
    expect(fibreMismatch([{ fibre: "Cotton", pct: 52 }, { fibre: "Polyester", pct: 48 }], cvc)).toMatch(/52% Cotton/);
    expect(fibreMismatch([{ fibre: "Cotton", pct: 58 }, { fibre: "Polyester", pct: 42 }], cvc)).toBeNull();
    expect(fibreMismatch([], cvc)).toBeNull();
    expect(fibreMismatch(cvc, [])).toBeNull();
  });
  it("reads fibres by the same rule a material does", () => {
    const rows = [{ fibre: "Polyester", pct: 40 }, { fibre: "Cotton", pct: 60 }];
    const spec = parseSpec({ type: "fabric", structure: "Interlock", lycra: false, fibres: rows }, BUILT_IN), own = parseFibres(rows, FIBRES);
    expect("spec" in spec && spec.spec.fibres).toEqual("fibres" in own && own.fibres);
  });
});

describe("what the customer asks for", () => {
  const ok = (p: object = {}) => { const r = sample(p); if ("error" in r) throw new Error(r.error); return r.sample; };
  it("a swatch or a colour file is enough: no number has to be invented", () => {
    expect(ok({ colour: "", hasStandard: true }).colour).toBeNull();
    expect(errorOf(sample({ colour: "", hasReading: true }))).toBe("");
    expect(errorOf(sample({ colour: "" }))).toMatch(/swatch came/);
  });
  it("testing only needs tests and a piece of fabric, and keeps nothing about a colour", () => {
    expect(errorOf(sample({ kind: "test" }))).toMatch(/Tick the tests/);
    expect(ok({ kind: "test", tests: ["ph", "gsm"], hasFabric: false, shadeId: "junk", light1: "D65", optionsWanted: 3, hasStandard: true, returnSwatch: true }))
      .toMatchObject({ tests: ["gsm", "ph"], hasFabric: true, shadeId: null, colour: null, light1: null, optionsWanted: null, hasStandard: false, returnSwatch: false });
  });
  it("fills in nothing that was not said", () => {
    expect(ok()).toMatchObject({ kind: "dip", light1: null, light2: null, optionsWanted: null, tolerance: null, rush: false, processes: null, tests: null, endUse: null, incomingState: null });
  });
  it("refuses what is not on a list or cannot be right", () => {
    for (const [p, why] of [[{ kind: "bulk" }, /request type/], [{ light1: "SUN" }, /from its list/], [{ light2: "TL84" }, /first light/], [{ light1: "D65", light2: "D65" }, /same as the first/], [{ optionsWanted: 7 }, /1 to 6/], [{ optionsWanted: "2.5" }, /1 to 6/],
      [{ tolerance: "0" }, /tolerance/], [{ processes: ["Magic"] }, /from their lists/], [{ tests: "ph" }, /from their lists/], [{ washTemp: 41 }, /wash temperature/], [{ brand: "x".repeat(121) }, /under 120/]] as [object, RegExp][]) expect(errorOf(sample(p)), JSON.stringify(p)).toMatch(why);
  });
  it("keeps an earlier sample only for a repeat, and a return only for what came", () => {
    expect(ok({ repeatOfId: ID }).repeatOfId).toBeNull();
    expect(ok({ kind: "repeat", repeatOfId: ID }).repeatOfId).toBe(ID);
    expect(ok({ kind: "repeat", repeatOfId: ID, colour: "" }).colour).toBeNull();
    expect(errorOf(sample({ kind: "repeat", colour: "" }))).toMatch(/which colour/);
    expect(ok({ returnSwatch: true, returnFabric: true, hasFabric: false })).toMatchObject({ returnSwatch: false, returnFabric: false });
  });
  it("a tested piece that is testing only waits for its results to be sent, never for a lab dip", () => {
    const at = (kind: string, tests: number) => sampleStage({ kind, status: "Open", hasFabric: true, tests, dips: [] });
    expect([at("test", 0), at("test", 1), at("repeat", 1), at("dip", 1)]).toEqual(["test", "report", "formula", "formula"]);
  });
  it("figures are kept with the test, and what is missing is named", () => {
    const r = test({ gsm: "", measured: { washChange: "4.5", rubDry: "", light: 6, junk: 3 } });
    expect("test" in r && r.test.figures.measured).toEqual({ washChange: 4.5, light: 6 });
    expect("test" in r && findingsText(r.test.figures)).toMatch(/Wash: colour change 4.5/);
    expect(readMeasured({ rubWet: 6 })).toEqual({ error: "Rubbing: wet must be between 1 and 5." });
    expect(errorOf(test({ measured: { rubWet: 3.2 } }))).toMatch(/half grades/);
    expect(testsMissing(["washing", "gsm", "light"], [{ measured: { washChange: 4 } }, { gsm: 180, measured: { light: 5 } }])).toEqual(["Fastness to washing"]);
  });
  it("prints the newest figure of each test", () => {
    const rows = resultRows([{ figures: { measured: { ph: 6.5 } }, testDate: "2027-01-02", method: null }, { figures: { gsm: 180, measured: { ph: 8 } }, testDate: "2027-01-01", method: "ISO" }], () => "");
    expect(rows.map(x => `${x.label} ${x.value}`)).toEqual(["GSM 180", "Core pH 6.5"]);
  });
  it("says the lights and the saved limits in words", () => {
    expect(lightsText("D65", "TL84")).toBe("D65, daylight, then TL84, store light"); expect(lightsText(null)).toBeNull();
    expect(limitsText(NO_LIMITS)).toEqual([]);
    expect(limitsText({ ...NO_LIMITS, minFastness: 4, phMin: 4, phMax: 7.5 })).toEqual(["fastness at least grade 4", "pH 4 to 7.5"]);
  });
});

describe("the buyer's tolerance list", () => {
  it("offers limits the form accepts, strictest first, each with its meaning", () => {
    const figures = TOLERANCES.map(x => Number(x.value));
    expect(figures).toEqual([...figures].sort((a, b) => a - b));
    for (const x of TOLERANCES) {
      expect(x.meaning).not.toBe("");
      expect(errorOf(sample({ tolerance: x.value })), x.value).toBe("");
    }
  });
  it("knows a usual figure however it is written, and leaves others to be typed", () => {
    expect(["1", "1.0", "0.50"].map(isUsualTolerance)).toEqual([true, true, true]);
    expect(["", " ", "1.1", "abc"].map(isUsualTolerance)).toEqual([false, false, false, false]);
    expect([toleranceText(1), toleranceText("1.2"), toleranceText(2)]).toEqual(["1.0", "1.2", "2.0"]);
  });
});

describe("the test form", () => {
  it("offers every graded figure as half grades, best first, and each one the server takes", () => {
    for (const m of SAMPLE_METRICS) {
      expect(RESULT_PARTS[m.key], m.key).toBeTruthy();
      for (const g of gradesOf(m) ?? []) expect("error" in readMeasured({ [m.key]: g.value }), `${m.key} ${g.value}`).toBe(false);
    }
    const g = gradesOf(SAMPLE_METRICS.find(m => m.key === "washChange")!)!;
    expect([g.length, g[0].label, g[1].label, g.at(-1)!.label]).toEqual([9, "5, best", "4.5", "1, worst"]);
    expect(gradesOf(SAMPLE_METRICS.find(m => m.key === "ph")!)).toBeNull();
  });
  it("writes results one test to a line, half a test included", () => {
    expect(resultLines({ measured: { shrinkL: -3, shrinkW: -2, washStain: 4, ph: 6.8 } })).toEqual([{ label: "Shrinkage", value: "length -3%, width -2%" }, { label: "Fastness to washing", value: "staining on white cloth 4" }, { label: "pH", value: "6.8" }]);
    expect(resultLines({})).toEqual([]);
  });
  it("says what was found before, by the newest test that has it", () => {
    expect(foundBefore([{ gsm: 180 }, { measured: { washChange: 4 } }, { measured: { washChange: 3, washStain: 3, ph: 7 } }])).toEqual({ washing: "4 / 3", ph: "7" });
  });
});

describe("tests done on different days", () => {
  const entry = (testDate: string, testedBy: string | null, figures: object) => ({ testDate, testedBy, figures: { fibres: [], gsm: null, width: null, widthForm: null, construction: null, ...figures } });
  it("stays in testing until all asked for are in, and a colour waits only for the fabric", () => {
    const at = (kind: string, left: number, fabricKnown = true) => sampleStage({ kind, status: "Open", hasFabric: true, tests: 1, left, fabricKnown, dips: [] });
    expect([at("test", 4), at("test", 0), at("test", 0, false), at("dip", 4), at("dip", 0, false)]).toEqual(["test", "report", "report", "formula", "test"]);
  });
  it("says how far it is", () => {
    const s = { stage: "test" as const, tests: 1, askedTests: ["gsm", "ph"], testsLeft: ["pH"] };
    expect([standing(s), standing({ ...s, tests: 0 }), standing({ ...s, testsLeft: [] }), standing({ ...s, stage: "formula" })]).toEqual(["Testing, 1 of 2 done", "To test", "Tested: say which fabric it is", "Ready to dye a lab dip"]);
  });
  it("puts two halves of one test together, each with who did it", () => {
    const tests = [entry("2027-01-04", "Sara", { measured: { washStain: 4.5 } }), entry("2027-01-02", "Ali", { gsm: 180, measured: { washChange: 4 } })];
    expect(testsMissing(["washing"], tests.map(x => x.figures))).toEqual([]);
    const rows = resultTable(["gsm", "washing", "ph"], tests);
    expect(rows.map(r => [r.key, r.value])).toEqual([["gsm", "180"], ["washing", "colour change 4, staining on white cloth 4.5"], ["ph", null]]);
    expect(rows[1].by.map(b => b.testedBy)).toEqual(["Ali", "Sara"]);
  });
  it("shows the newest of a repeated test, a half-done one, and one nobody asked for", () => {
    const rows = resultTable(["washing"], [entry("2027-01-04", null, { gsm: 185 }), entry("2027-01-02", "Ali", { gsm: 180, measured: { washChange: 4 } })]);
    expect(rows[0]).toMatchObject({ key: "gsm", value: "185", asked: false, by: [{ testDate: "2027-01-04", testedBy: null }] });
    expect(rows[1]).toMatchObject({ key: "washing", left: "staining on white cloth" });
  });
  it("saves without a fabric only while nobody knows it, and names it alone only after a result", () => {
    const bare = { testDate: "2027-01-02", measured: { ph: 7 } }, only = { testDate: "2027-01-02", itemId: ID };
    expect(errorOf(readFabricTest(bare, FIBRES))).toMatch(/Choose the fabric/);
    const r = readFabricTest(bare, FIBRES, { unknown: true }); expect("test" in r && r.test.itemId).toBeNull();
    expect(errorOf(readFabricTest({ ...bare, itemId: "x" }, FIBRES, { unknown: true }))).toMatch(/Choose the fabric/);
    expect([errorOf(readFabricTest(only, FIBRES, { unknown: true })), errorOf(readFabricTest(only, FIBRES, { earlier: true }))]).toEqual(["Enter at least one result.", "Enter at least one result."]);
    expect(errorOf(readFabricTest(only, FIBRES, { unknown: true, earlier: true }))).toBe("");
  });
  it("the button says what it will do", () => {
    expect(countFound({ gsm: 180, construction: "", measured: { washChange: 4, washStain: 4, ph: 7 } })).toBe(3);
    expect([saveWords(2, 5, 3), saveWords(1, 1, 0), saveWords(1, 0, 0), saveWords(0, 5, 5)]).toEqual(["Save 2 results, 3 still to do", "Save 1 result, all done", "Save 1 result", "Save"]);
  });
});

describe("how much fabric came", () => {
  it("says the weight, the size or both, and null when nobody noted it", () => {
    const of = (grams: number | null, size: string | null, hasFabric = true) => fabricReceived({ hasFabric, grams, size });
    expect([of(10, null), of(null, "A4 piece"), of(12.5, "A4 piece")]).toEqual(["10 g", "A4 piece", "12.5 g, A4 piece"]);
    expect([of(null, null), of(10, null, false)]).toEqual([null, null]);
  });
  it("fabric comes with its weight, except on a sample from before it was asked", () => {
    const none = { hasFabric: true, grams: null }, ten = { hasFabric: true, grams: 10 };
    expect(weightProblem(none)).toMatch(/weight of the fabric/);
    expect(weightProblem(none, ten)).toMatch(/weight of the fabric/);
    expect([weightProblem(ten), weightProblem(none, none), weightProblem({ hasFabric: false, grams: null })]).toEqual([null, null, null]);
  });
});

describe("how a sample is ended", () => {
  const dip = (decision: string, sentDate: string | null = null) => ({ decision, sentDate });
  const of = (dips: ReturnType<typeof dip>[], kind = "dip", tests = 1) => {
    const s = { kind, status: "Open", hasFabric: true, tests, dips };
    return { ...s, stage: sampleStage(s) };
  };
  it("speaks of an approval only when the customer has seen something", () => {
    for (const s of [of([], "dip", 0), of([]), of([dip("Pending")])]) expect(sampleEnd(s)).toMatchObject({ status: "Cancelled", label: "Cancel this sample", needsReason: true });
    for (const s of [of([dip("Pending", "2027-01-01")]), of([dip("Rejected")])]) expect(sampleEnd(s)).toMatchObject({ status: "Closed", why: "none_approved", needsReason: true });
  });
  it("closes without a question once approved, or once the results are out", () => {
    expect(sampleEnd(of([dip("Rejected"), dip("Approved")]))).toMatchObject({ why: "approved", needsReason: false });
    expect(sampleEnd(of([], "test"))).toMatchObject({ why: "results", needsReason: false });
    expect(sampleEnd(of([], "test", 0)).status).toBe("Cancelled");
    expect(sampleEnd({ kind: "test", status: "Open", hasFabric: true, tests: 1, stage: "test", dips: [] })).toMatchObject({ status: "Closed", why: "unfinished", needsReason: true });
  });
  it("shows how far it is, and no steps once it is over", () => {
    const states = (s: Parameters<typeof sampleSteps>[0]) => sampleSteps(s).map(x => x.state);
    expect(states(of([], "dip", 0))).toEqual(["now", "later", "later", "later"]);
    expect(states(of([dip("Pending", "2027-01-01")]))).toEqual(["done", "done", "done", "now"]);
    expect(states(of([dip("Rejected", "2027-01-01")]))).toEqual(["done", "now", "later", "later"]);
    expect(states(of([], "test"))).toEqual(["done", "now"]);
    expect(sampleSteps({ ...of([]), hasFabric: false }).map(x => x.label)).toEqual(["Dye a lab dip", "Send it", "Customer's answer"]);
    expect(sampleSteps({ ...of([]), stage: "closed" })).toEqual([]);
  });
});
