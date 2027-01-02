/**
 * Dev-database check of the lab standards: each dye's solution (0206), a recipe typed in and approved, and the standard chemical sets (0205): saved, changed and removed; one name each; another organisation's are out of reach;
 * a chemical a set names cannot be deleted; a lab dip filled from a set keeps its amounts when the set changes. Cleans up.
 *   npx tsx scripts/_e2e_chemical_sets.ts
 */
import { loadEnvConfig } from "@next/env"; loadEnvConfig(process.cwd(), true);
let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => "", (e: any) => String(e?.message ?? e));
async function main() {
  if (!/ep-ancient-math/.test(process.env.DATABASE_URL ?? "")) throw new Error("Dev database only");
  const { db } = await import("../db"), S = await import("../db/schema"), { and, eq, inArray, like } = await import("drizzle-orm");
  const C = await import("../lib/dyeing/chemical-sets-server"), { linesFor } = await import("../lib/dyeing/chemical-sets"), X = await import("../lib/dyeing/samples-server"), L = await import("../lib/dyeing/lab-dips-server");
  const F = await import("../lib/formulas/formula-server"), { itemReferences } = await import("../lib/inventory/references");
  const [org, other] = await db.select({ id: S.organisations.id }).from(S.organisations).limit(2), orgId = org.id, N = `E2E Set ${Date.now()}`, made: string[] = [], formulas: string[] = [], people: string[] = [];
  const item = async (o: string, name: string, extra: object = {}) => { const [i] = await db.insert(S.apItems).values({ orgId: o, source: "native", name: `${N} ${name}`, productType: "RawMaterial", baseUom: "kg", status: "Active", ...extra } as any).returning({ id: S.apItems.id }); made.push(i.id); return i.id; };
  try {
    const [salt, red, cloth, foreign] = [await item(orgId, "salt"), await item(orgId, "red"), await item(orgId, "cloth", { customerMaterial: true }), await item(other.id, "salt")];
    const body = (amounts: number[], name = N) => ({ name, process: "Reactive", ratio: 20, limits: [1, 3], lines: [{ itemId: salt, unit: "g", amounts }] });
    const a = await C.saveSet(orgId, null, body([40, 60, 80]), null), back = (await C.listSets(orgId)).find(s => s.id === a.id)!;
    check("saved and read back", back.ratio === 20 && back.limits.join() === "1,3" && back.lines[0].amounts.join() === "40,60,80");
    check("one name each, whatever the capitals", /already have a set/.test(await refused(C.saveSet(orgId, null, body([1, 1, 1], N.toUpperCase()), null))));
    check("another organisation's chemical is refused", /not found/.test(await refused(C.saveSet(orgId, null, { ...body([1, 1, 1], `${N} b`), lines: [{ itemId: foreign, unit: "g", amounts: [1, 1, 1] }] }, null))));
    check("another organisation cannot see, change or remove it", !(await C.listSets(other.id)).some(s => s.id === a.id) && (await refused(C.saveSet(other.id, a.id, { ...body([1, 1, 1]), lines: [{ itemId: foreign, unit: "g", amounts: [1, 1, 1] }] }, null))) !== "" && /not found/.test(await refused(C.removeSet(other.id, a.id))));
    check("a chemical in a set cannot be deleted", (await itemReferences(orgId, salt)).some(b => b.label === "standard chemical sets"));
    const [p] = await db.insert(S.parties).values({ orgId, partyType: "customer", name: N } as any).returning({ id: S.parties.id }); people.push(p.id);
    const s = await X.createSample(orgId, { grams: 10, partyId: p.id, receivedDate: "2027-01-01", colour: "Navy", itemId: cloth, processes: ["Reactive"] }, null);
    await X.testSample(orgId, s.id, { testDate: "2027-01-01", gsm: 180, itemId: cloth }, null);
    await L.addDip(orgId, s.id, { grams: 10, ratio: back.ratio, lines: [{ itemId: red, basis: "pct_weight", amount: 2, stockPct: 1 }, ...linesFor(back, 2)] }, null);
    await C.saveSet(orgId, a.id, body([1, 2, 3]), null);
    const dip = (await X.sampleDetail(orgId, s.id)).labDips[0];
    check("a lab dip filled from a set keeps its amounts when the set changes", dip.recipe.lines.some(l => l.itemId === salt && l.amount === 60) && (await C.listSets(orgId)).find(x => x.id === a.id)!.lines[0].amounts.join() === "1,2,3");
    const strength = async (id: string) => (await db.select({ v: S.apItems.labStrength }).from(S.apItems).where(eq(S.apItems.id, id)))[0].v;
    await C.saveStrength(orgId, red, 0.1); const weak = await strength(red); await C.saveStrength(orgId, red, 0); const dry = await strength(red); await C.saveStrength(orgId, red, null);
    check("a dye's solution is kept, dry is not the same as never set", Number(weak) === 0.1 && dry !== null && Number(dry) === 0 && (await strength(red)) === null);
    check("a wrong strength, a customer's fabric or another organisation's dye is refused", (await refused(C.saveStrength(orgId, red, 101))) !== "" && (await refused(C.saveStrength(orgId, red, "x"))) !== "" && /not found/.test(await refused(C.saveStrength(orgId, cloth, 1))) && /not found/.test(await refused(C.saveStrength(other.id, red, 1))));
    const old = await F.createFormula(orgId, { name: N, mediumRatio: 8, lines: [{ itemId: red, basis: "pct_weight", amount: 2 }, { itemId: salt, basis: "per_litre", amount: 60, unit: "g" }] } as any, null); formulas.push(old.id);
    await F.setFormulaStatus(orgId, old.id, "Approved", null);
    const row = (await F.listFormulas(orgId, { q: N })).find(x => x.id === old.id)!;
    check("an old recipe is typed in and approved, and is known as typed in", row.status === "Approved" && row.fromDip === false && row.trialCount === 0);
    await db.insert(S.shades).values({ orgId, partyId: p.id, name: "Navy", nameKey: "navy", depth: "dark" } as any).returning({ id: S.shades.id }).then(async ([sh]) => {
      await L.sendDips(orgId, s.id, "2027-01-01"); await L.answerDip(orgId, dip.id, { decision: "Approved", decidedOn: "2027-01-01", shadeId: sh.id, bulkRatio: 8 }, null);
    });
    const made2 = (await F.listFormulas(orgId, { partyId: p.id })); formulas.push(...made2.map(x => x.id));
    check("an approved lab dip makes its formula by itself", made2.length === 1 && made2[0].fromDip === true && made2[0].status === "Approved");
    await C.removeSet(orgId, a.id);
    check("removed", !(await C.listSets(orgId)).some(x => x.id === a.id) && (await X.sampleDetail(orgId, s.id)).labDips.length === 1);
  } finally {
    await db.delete(S.chemicalSets).where(and(eq(S.chemicalSets.orgId, orgId), like(S.chemicalSets.name, "E2E Set%")));
    if (people.length) { await db.delete(S.colourApprovals).where(inArray(S.colourApprovals.partyId, people)).catch(() => {}); await db.delete(S.dyeSamples).where(inArray(S.dyeSamples.partyId, people)); await db.delete(S.colourApprovals).where(inArray(S.colourApprovals.partyId, people)); if (formulas.length) await db.delete(S.formulas).where(inArray(S.formulas.id, formulas)); await db.delete(S.shades).where(inArray(S.shades.partyId, people)); await db.delete(S.parties).where(inArray(S.parties.id, people)); }
    if (made.length) await db.delete(S.apItems).where(inArray(S.apItems.id, made));
  }
  console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
