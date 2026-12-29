import { describe, expect, it } from "vitest";
import { findingsText, fibreMismatch, readFabricTest, readSample, sampleStage } from "@/lib/dyeing/samples";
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
    expect(errorOf(test({ gsm: "" }))).toMatch(/what the test found/);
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
