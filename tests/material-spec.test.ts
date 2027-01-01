import { describe, expect, it } from "vitest";
import {
  BUILT_IN, QUICK_BLENDS, QUICK_STRUCTURES, blendKey, blendLabel, compareSpecs, fibresUnknown, lockViolation, mostUsed, normaliseAliases, normaliseListValue, parseSpec, specKey, specName, usualProcesses, withElastane, type MaterialSpec,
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
  it("needs the fibres of a fabric, or that nobody knows them, but not of a trim", () => {
    expect(errorOf({ type: "fabric", structure: "Single Jersey" })).toMatch(/made of/);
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

describe("the tap form", () => {
  const jersey = (more: object) => spec({ type: "fabric", structure: "Single Jersey", ...more });
  it("reads elastane from the fibres, so nobody is asked", () => {
    expect(jersey({ fibres: [{ fibre: "Cotton", pct: 100 }] }).lycra).toBe(false);
    expect(jersey({ fibres: [{ fibre: "Cotton", pct: 95 }, { fibre: "Elastane", pct: 5 }] }).lycra).toBe(true);
  });
  it("keeps a fabric nobody could name the fibres of apart, and never fills it in once goods stand on it", () => {
    const u = jersey({ fibresUnknown: true }), cotton = jersey({ fibres: [{ fibre: "Cotton", pct: 100 }] });
    expect([u.lycra, fibresUnknown(u), specName(u)]).toEqual([null, true, "Single Jersey · fibres not known"]);
    expect(compareSpecs(u, cotton)).toBe("differs");
    expect(lockViolation(u, cotton)).toMatch(/fabric test/);
    expect(lockViolation(u, jersey({ fibresUnknown: true, yarns: [ne(30)] }))).toBeNull();
    expect(fibresUnknown(jersey({ fibresUnknown: true, fibres: [{ fibre: "Cotton" }] }))).toBe(false);
    expect(fibresUnknown(spec({ type: "trim", structure: "Twill Tape" }))).toBe(false);
    expect(fibresUnknown(sj())).toBe(false);
  });
  it("offers only what can be saved", () => {
    for (const b of QUICK_BLENDS) expect(errorOf({ type: "fabric", structure: "Pique", fibres: b.fibres }), b.label).toBeNull();
    expect(QUICK_STRUCTURES.filter(s => !BUILT_IN.structure.includes(s))).toEqual([]);
  });
  it("puts what this company uses first, then the usual ones", () => {
    expect(mostUsed(["a", "b", "c"], new Map([["z", 5], ["c", 2]]), 3)).toEqual(["z", "c", "a"]);
    expect(mostUsed(["a", "b", "c"], new Map(), 2)).toEqual(["a", "b"]);
  });
  it("names a blend the same whatever order it was entered in", () => {
    const cvc = [{ fibre: "Polyester", pct: 40 }, { fibre: "Cotton", pct: 60 }];
    expect(blendLabel(cvc)).toBe("CVC (60/40)");
    expect(blendKey(cvc)).toBe(blendKey([...cvc].reverse()));
    expect(blendLabel([{ fibre: "Modal", pct: 100 }])).toBe("100% Modal");
  });
  it("suggests the usual dye method, and nothing where it would be a guess", () => {
    const of = (...f: string[]) => usualProcesses(f.map(fibre => ({ fibre })));
    expect(of("Cotton", "Elastane")).toEqual(["Reactive"]);
    expect(of("Polyester", "Cotton")).toEqual(["Reactive", "Disperse"]);
    expect(of("Polyamide")).toEqual(["Acid"]);
    expect([of("Cotton", "Acrylic"), of("Hemp"), of("Elastane"), of()]).toEqual([null, null, null, null]);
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

describe("making room for elastane", () => {
  const rows = (...r: [string, string][]) => r.map(([fibre, pct]) => ({ fibre, pct }));
  const shares = (r: { pct: string }[]) => r.map(x => x.pct);
  it("takes it from the largest fibre", () => {
    expect(shares(withElastane(rows(["Cotton", "100"], ["Elastane", ""]), "5"))).toEqual(["95", "5"]);
    expect(shares(withElastane(rows(["Polyester", "40"], ["Cotton", "60"], ["Elastane", ""]), "5"))).toEqual(["40", "55", "5"]);
    expect(shares(withElastane(rows(["Cotton", "95"], ["Elastane", "5"]), "4.5"))).toEqual(["95.5", "4.5"]);
  });
  it("gives it back when elastane is cleared or removed", () => {
    expect(shares(withElastane(rows(["Cotton", "95"], ["Elastane", "5"]), ""))).toEqual(["100", ""]);
    expect(withElastane(rows(["Cotton", "55"], ["Polyester", "40"], ["Elastane", "5"]), null)).toEqual(rows(["Cotton", "60"], ["Polyester", "40"]));
  });
  it("leaves figures alone that were not complete, and never goes to zero or below", () => {
    expect(shares(withElastane(rows(["Cotton", "95"], ["Elastane", ""]), "5"))).toEqual(["95", "5"]);
    expect(shares(withElastane(rows(["Cotton", ""], ["Elastane", ""]), "5"))).toEqual(["", "5"]);
    expect(shares(withElastane(rows(["Cotton", "100"], ["Elastane", ""]), "100"))).toEqual(["100", "100"]);
    expect(shares(withElastane(rows(["Cotton", "100"], ["Elastane", ""]), "-5"))).toEqual(["100", "-5"]);
    expect(withElastane(rows(["Cotton", "100"]), null)).toEqual(rows(["Cotton", "100"]));
  });
});
