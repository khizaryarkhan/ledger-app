/**
 * Dev-database check of customer materials (0173): built names and codes, duplicates, locking once in use, completing a typed one,
 * merging, list values and organisation boundaries. Creates its own records and removes them. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_material_specs.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { and, eq, inArray } = await import("drizzle-orm");
  const M = await import("../lib/dyeing/material-spec-server");

  const orgs = await db.select({ id: S.organisations.id }).from(S.organisations).limit(2);
  const [orgId, otherOrg] = [orgs[0].id, orgs[1].id];
  const made: string[] = [];
  const formulaIds: string[] = [];
  // A rib ratio nobody uses, so the run cannot collide with real records on dev.
  const ratio = "97x89";
  const rib = (more: object = {}) => ({ spec: { type: "fabric", structure: "Rib", ribRatio: ratio, lycra: true, ...more } });
  const keep = (r: any) => { if (r.ok) made.push(r.id); return r; };

  try {
    const first = await M.addListValue(orgId, "ribRatio", "97 X 89") as any;
    const second = await M.addListValue(orgId, "ribRatio", ratio) as any;
    check("a ratio is added once however it is typed", first.value === ratio && second.value === ratio && (await M.listsFor(orgId)).ribRatio.filter(v => v === ratio).length === 1);
    check("another organisation does not see it", !(await M.listsFor(otherOrg)).ribRatio.includes(ratio));

    const a = keep(await M.createMaterial(orgId, rib()));
    check("created with a built name and a code", a.ok && a.name === `Rib ${ratio} · Lycra` && /^FAB-\d{4}$/.test(a.code), JSON.stringify(a));
    const [row] = await db.select().from(S.apItems).where(eq(S.apItems.id, a.id));
    check("stored as a never-traded stocked material in kg", row.customerMaterial && row.productType === "RawMaterial" && row.baseUom === "kg" && row.canBeSold === false && row.canBePurchased === false && row.lotTracked);

    const again = await M.createMaterial(orgId, rib());
    check("an exact repeat is refused and names the record", again.ok === false && (again as any).existing?.id === a.id);
    const fibres = [{ fibre: "Cotton", pct: 95 }, { fibre: "Elastane", pct: 5 }];
    const warn = await M.createMaterial(orgId, rib({ fibres }));
    check("a record that only says more warns first", warn.ok === false && (warn as any).similar?.length === 1);
    const b = keep(await M.createMaterial(orgId, { ...rib({ fibres }), confirmSimilar: true }));
    check("and saves once confirmed", b.ok && b.name === `Rib ${ratio} · 95% Cotton 5% Elastane`, JSON.stringify(b));

    const yarned = { ...rib({ yarns: [{ count: 30, system: "ne" }] }), confirmSimilar: true };
    const both = await Promise.all([M.createMaterial(orgId, yarned), M.createMaterial(orgId, yarned)]);
    both.forEach(keep);
    check("two saves at once leave one record", both.filter(r => r.ok).length === 1, JSON.stringify(both.map(r => r.ok)));

    const edit = await M.updateMaterial(orgId, a.id, { ...rib({ lycra: false }), confirmSimilar: true });
    check("before anything uses it, any pick can change", edit.ok === true, JSON.stringify(edit));
    await M.updateMaterial(orgId, a.id, { ...rib(), confirmSimilar: true });

    const [formula] = await db.insert(S.formulas).values({ orgId, code: `E2E-${Date.now()}`, version: 1, name: "e2e material lock", itemId: a.id } as any).returning();
    formulaIds.push(formula.id);
    const locked = await M.updateMaterial(orgId, a.id, { ...rib({ lycra: false }), confirmSimilar: true });
    check("in use (a formula, no receipt): a filled pick is locked", locked.ok === false && /already in use/.test((locked as any).error), JSON.stringify(locked));
    const filled = await M.updateMaterial(orgId, a.id, { ...rib({ yarns: [{ count: 24, system: "ne" }] }), confirmSimilar: true });
    check("in use: a blank can still be filled", filled.ok === true && /24\/1/.test((filled as any).name), JSON.stringify(filled));
    check("another organisation cannot touch it", (await M.updateMaterial(otherOrg, a.id, { status: "Inactive" })).ok === false);

    const unsure = keep(await M.createMaterial(orgId, { spec: { type: "fabric", structure: "Rib", ribRatio: ratio, fibresUnknown: true } }));
    check("a fabric nobody knows the fibres of can be saved, without being called a look-alike", unsure.ok && /fibres not known/.test(unsure.name), JSON.stringify(unsure));
    const known = await M.materialsKnown(orgId);
    check("the form is told what is on file, this organisation's only", known.some(k => k.id === unsure.id && k.uses === 0) && !(await M.materialsKnown(otherOrg)).some(k => k.id === unsure.id));
    const [f2] = await db.insert(S.formulas).values({ orgId, code: `E2EU-${Date.now()}`, version: 1, name: "e2e unknown lock", itemId: unsure.id } as any).returning(); formulaIds.push(f2.id);
    const fill = await M.updateMaterial(orgId, unsure.id, { spec: { type: "fabric", structure: "Rib", ribRatio: ratio, fibres: [{ fibre: "Modal", pct: 100 }] }, confirmSimilar: true });
    check("once used it is never filled in: the test moves the goods", fill.ok === false && /fabric test/.test((fill as any).error), JSON.stringify(fill));

    const [legacy] = await db.insert(S.apItems).values({ orgId, source: "native", name: `E2E typed rib ${Date.now()}`, code: "OLD-7", customerMaterial: true, productType: "RawMaterial", baseUom: "kg", status: "Active" } as any).returning();
    made.push(legacy.id);
    const blocked = await M.updateMaterial(orgId, legacy.id, rib({ fibres }));
    check("completing into an existing cloth is refused", blocked.ok === false && (blocked as any).existing?.id === b.id, JSON.stringify(blocked));
    const merged = await M.retireInto(orgId, legacy.id, b.id);
    const [old] = await db.select().from(S.apItems).where(eq(S.apItems.id, legacy.id));
    const [surv] = await db.select().from(S.apItems).where(eq(S.apItems.id, b.id));
    check("merging switches the old one off and keeps its names", merged.ok === true && old.status === "Inactive" && (surv.materialAliases ?? []).includes(legacy.name) && (surv.materialAliases ?? []).includes("OLD-7"));

    const [typed] = await db.insert(S.apItems).values({ orgId, source: "native", name: `E2E typed tape ${Date.now()}`, customerMaterial: true, productType: "RawMaterial", baseUom: "kg", status: "Active" } as any).returning();
    made.push(typed.id);
    const done = await M.updateMaterial(orgId, typed.id, { spec: { type: "trim", structure: "Twill Tape", sizeMm: 997.5 } });
    const [after] = await db.select().from(S.apItems).where(eq(S.apItems.id, typed.id));
    check("a typed one is completed: built name, trim code, old name kept", done.ok === true && after.name === "Twill Tape 997.5 mm" && /^TRM-\d{4}$/.test(after.code ?? "") && (after.materialAliases ?? []).includes(typed.name), JSON.stringify(done));
  } finally {
    if (formulaIds.length) await db.delete(S.formulas).where(inArray(S.formulas.id, formulaIds));
    if (made.length) await db.delete(S.apItems).where(and(eq(S.apItems.orgId, orgId), inArray(S.apItems.id, made)));
    await db.delete(S.materialListValues).where(and(eq(S.materialListValues.orgId, orgId), eq(S.materialListValues.value, ratio)));
    console.log(`cleaned up ${made.length} records`);
  }
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
