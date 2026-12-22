import { describe, expect, it } from "vitest";
import {
  BUILT_IN, compareSpecs, lockViolation, normaliseAliases, normaliseListValue, parseSpec, specKey, specName, type MaterialSpec,
} from "@/lib/dyeing/material-spec";

const spec = (raw: any): MaterialSpec => {
  const r = parseSpec(raw, BUILT_IN);
  if ("error" in r) throw new Error(r.error);
  return r.spec;
};
const errorOf = (raw: any) => {
  const r = parseSpec(raw, BUILT_IN);
  return "error" in r ? r.error : null;
};
const rib = (more: object = {}) => spec({ type: "fabric", structure: "Rib", ribRatio: "1x1", lycra: true, ...more });
const sj = (more: object = {}) => spec({ type: "fabric", structure: "Single Jersey", lycra: false, ...more });
const ne = (count: number, more: object = {}) => ({ count, system: "ne", ...more });

describe("identity", () => {
  it("builds the rib name once and needs a ratio only for rib", () => {
    expect(specName(rib())).toBe("Rib 1x1 · Lycra");
    expect(errorOf({ type: "fabric", structure: "Rib", lycra: false })).toMatch(/ratio/);
    expect(sj({ ribRatio: "2x1" }).ribRatio).toBeNull();
  });
  it("requires the Lycra answer for fabrics, not for trims", () => {
    expect(errorOf({ type: "fabric", structure: "Single Jersey" })).toMatch(/Lycra/);
    expect(spec({ type: "trim", structure: "Twill Tape" }).lycra).toBeNull();
  });
  it("keeps a size for tapes and cords only", () => {
    expect(specName(spec({ type: "trim", structure: "Twill Tape", sizeMm: "12" }))).toBe("Twill Tape 12 mm");
    expect(spec({ type: "trim", structure: "Flat-Knit Collar", sizeMm: 12 }).sizeMm).toBeNull();
  });
  it("writes added list values one way", () => {
    expect(normaliseListValue("ribRatio", " 1 X 1 ")).toBe("1x1");
    expect(normaliseListValue("lycraDenier", "55D")).toBe("55");
    expect(normaliseListValue("fibre", "  hemp ")).toBe("Hemp");
    expect(normaliseListValue("ribRatio", "one by one")).toBeNull();
  });
});

describe("fibres", () => {
  const blend = (fibres: object[], lycra = false) => ({ type: "fabric", structure: "Single Jersey", lycra, fibres });
  it("takes shares for all or none, totalling exactly 100", () => {
    expect(errorOf(blend([{ fibre: "Cotton", pct: 60 }, { fibre: "Polyester" }]))).toMatch(/every fibre/);
    expect(errorOf(blend([{ fibre: "Cotton", pct: 60 }, { fibre: "Polyester", pct: 39.9 }]))).toMatch(/99\.9/);
    expect(errorOf(blend([{ fibre: "Cotton", pct: 98.55 }, { fibre: "Elastane", pct: 1.45 }]))).toMatch(/one decimal/);
    expect(errorOf(blend([{ fibre: "Cotton" }, { fibre: "cotton" }]))).toMatch(/twice/);
  });
  it("sorts by share so entry order never matters, and a swapped split stays different", () => {
    const a = spec(blend([{ fibre: "Polyester", pct: 40 }, { fibre: "Cotton", pct: 60 }]));
    const b = spec(blend([{ fibre: "Cotton", pct: 60 }, { fibre: "Polyester", pct: 40 }]));
    expect(specKey(a)).toBe(specKey(b));
    const swapped = spec(blend([{ fibre: "Cotton", pct: 40 }, { fibre: "Polyester", pct: 60 }]));
    expect(compareSpecs(a, swapped)).toBe("differs");
  });
  it("sets Lycra from elastane and refuses shares without it when Lycra is Yes", () => {
    expect(spec(blend([{ fibre: "Cotton" }, { fibre: "Elastane" }])).lycra).toBe(true);
    expect(errorOf(blend([{ fibre: "Cotton", pct: 100 }], true))).toMatch(/Elastane/);
    expect(specName(rib({ fibres: [{ fibre: "Cotton", pct: 95 }, { fibre: "Elastane", pct: 5 }] }))).toBe("Rib 1x1 · 95% Cotton 5% Elastane");
    expect(specName(sj({ fibres: [{ fibre: "Polyester" }, { fibre: "Cotton" }] }))).toBe("Single Jersey · Cotton / Polyester");
  });
});

describe("yarns", () => {
  it("writes each count system so no two read alike", () => {
    expect(specName(sj({ yarns: [ne(30)] }))).toBe("Single Jersey · 30/1");
    expect(specName(sj({ yarns: [{ count: 30, system: "nm" }] }))).toBe("Single Jersey · 30/1 Nm");
    expect(specName(sj({ yarns: [{ count: 150, system: "denier", ply: 2 }] }))).toBe("Single Jersey · 150D");
    expect(specName(sj({ yarns: [ne(30, { spinning: "combed", style: "melange" })] }))).toBe("Single Jersey · 30/1 Combed Melange");
  });
  it("shows positions, allows each once, and keeps a swap distinct", () => {
    const terry = (face: number, loop: number) => spec({ type: "fabric", structure: "Loop Terry", lycra: false, yarns: [ne(loop, { position: "loop" }), ne(face, { position: "face" })] });
    expect(specName(terry(30, 20))).toBe("Loop Terry · 30/1 Face + 20/1 Loop");
    expect(compareSpecs(terry(30, 20), terry(20, 30))).toBe("differs");
    expect(errorOf({ type: "fabric", structure: "Loop Terry", lycra: false, yarns: [ne(30, { position: "face" }), ne(20, { position: "face" })] })).toMatch(/Only one/);
  });
  it("takes a count only from the list of its own system", () => {
    expect(errorOf({ type: "fabric", structure: "Single Jersey", lycra: false, yarns: [ne(31)] })).toMatch(/from the list/);
    expect(errorOf({ type: "fabric", structure: "Single Jersey", lycra: false, yarns: [{ count: 24, system: "denier" }] })).toMatch(/from the list/);
    expect(normaliseListValue("countNe", " 31.5 ")).toBe("31.5");
    expect(normaliseListValue("countNe", "thirty")).toBeNull();
  });
  it("adds the Lycra denier only when there is Lycra", () => {
    expect(specName(rib({ yarns: [ne(30)], lycraDenier: "20" }))).toBe("Rib 1x1 · Lycra · 30/1 + 20D");
    expect(sj({ lycraDenier: 20 }).lycraDenier).toBeNull();
  });
});

describe("duplicates", () => {
  it("blocks an exact repeat and warns when one record only says more", () => {
    expect(compareSpecs(rib(), rib())).toBe("same");
    expect(compareSpecs(rib(), rib({ fibres: [{ fibre: "Cotton", pct: 95 }, { fibre: "Elastane", pct: 5 }] }))).toBe("maybe");
    expect(compareSpecs(sj({ yarns: [ne(30)] }), sj())).toBe("maybe");
    expect(compareSpecs(sj({ yarns: [ne(30)] }), sj({ yarns: [ne(24)] }))).toBe("differs");
    expect(compareSpecs(sj({ yarns: [ne(30, { spinning: "carded" })] }), sj({ yarns: [ne(30, { spinning: "combed" })] }))).toBe("differs");
    expect(compareSpecs(sj(), rib())).toBe("differs");
  });
});

describe("locking once in use", () => {
  it("lets blanks be filled, including shares on fibres already listed", () => {
    const bare = sj({ fibres: [{ fibre: "Cotton" }, { fibre: "Polyester" }] });
    const shared = sj({ fibres: [{ fibre: "Cotton", pct: 60 }, { fibre: "Polyester", pct: 40 }] });
    expect(lockViolation(bare, shared)).toBeNull();
    expect(lockViolation(sj(), sj({ yarns: [ne(30)] }))).toBeNull();
    expect(lockViolation(sj({ yarns: [ne(30)] }), sj({ yarns: [ne(30, { spinning: "combed" })] }))).toBeNull();
  });
  it("lets a Lycra fabric add its Elastane along with the missing shares, and nothing else", () => {
    const bare = sj({ lycra: true, fibres: [{ fibre: "Cotton" }] });
    expect(lockViolation(bare, sj({ lycra: true, fibres: [{ fibre: "Cotton", pct: 95 }, { fibre: "Elastane", pct: 5 }] }))).toBeNull();
    expect(lockViolation(bare, sj({ lycra: true, fibres: [{ fibre: "Polyester", pct: 95 }, { fibre: "Elastane", pct: 5 }] }))).toMatch(/fibres/);
    expect(lockViolation(bare, sj({ lycra: true, fibres: [{ fibre: "Cotton" }, { fibre: "Elastane" }] }))).toMatch(/fibres/);
  });
  it("refuses to change or clear what is filled", () => {
    expect(lockViolation(rib(), rib({ ribRatio: "2x1" }))).toMatch(/rib ratio/);
    expect(lockViolation(sj({ fibres: [{ fibre: "Cotton" }] }), sj())).toMatch(/fibres/);
    expect(lockViolation(sj({ yarns: [ne(30, { spinning: "combed" })] }), sj({ yarns: [ne(30)] }))).toMatch(/yarns/);
  });
});

describe("also known as", () => {
  it("tidies and removes repeats whatever the capitals", () => {
    expect(normaliseAliases(["  Peach   Jersey ", "peach jersey", "", "PJ"])).toEqual(["Peach Jersey", "PJ"]);
  });
});
