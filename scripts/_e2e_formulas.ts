/**
 * Dev-database check of formulas, trials and putting a formula on a machine load. Proves, against real tables, that a
 * draft cannot go on a load, approval waits for the customer's trial, an approved formula cannot be edited, the load's
 * quantities are frozen at the moment of choosing, a new version is a copy, and another organisation sees none of it.
 * Creates its own data and removes it. Refuses to run against anything but the dev endpoint.
 *
 *   npx tsx scripts/_e2e_formulas.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: any) => String(e?.message ?? e));

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { and, eq, inArray } = await import("drizzle-orm");
  const F = await import("../lib/formulas/formula-server");
  const { kindOf } = await import("../lib/inventory/item-kinds");
  const { dimensionOf, convert } = await import("../lib/inventory/uom");

  const items = (await db.select().from(S.apItems)).filter(i => kindOf(i.productType).tracked && i.baseUom && dimensionOf(i.baseUom) === "mass");
  if (!items.length) { console.log("No stocked item measured by weight on dev; nothing to check."); return; }
  const item = items[0], orgId = item.orgId;
  const orgParties = await db.select().from(S.parties).where(eq(S.parties.orgId, orgId));
  const party = orgParties[0] ?? null, stranger = orgParties.find(p => p.id !== party?.id) ?? null;
  const otherOrg = "00000000-0000-0000-0000-000000000000";
  const made: { wc?: string; batches: string[]; formulas: string[] } = { batches: [], formulas: [] };

  try {
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E-FM-${Date.now().toString(36)}`, labourRate: "0", overheadRate: "0", loadUom: "kg", maxLoad: "500" } as any).returning();
    made.wc = wc.id;
    const [batch] = await db.insert(S.processBatches).values({ orgId, batchNo: "E2E-PB", workCentreId: wc.id, plannedQty: "400", status: "Planned", ownerPartyId: party?.id ?? null }).returning();
    made.batches.push(batch.id);

    const lines = [
      { itemId: item.id, basis: "pct_weight", amount: 2.5, step: "Main" },
      { itemId: item.id, basis: "per_litre", amount: 5, unit: "g", step: "Rinse" },
    ];
    check("a per-litre line without a medium ratio is refused", !!(await refused(F.createFormula(orgId, { name: "E2E", lines }, null))));
    const created = await F.createFormula(orgId, { name: "E2E formula", partyId: party?.id ?? null, reference: "REF-1", mediumRatio: 10, lines }, null);
    made.formulas.push(created.id);
    check("created as version 1 with an automatic code", created.version === 1 && /^FM-/.test(created.code), created.code);

    let f = await F.getFormula(orgId, created.id);
    check("starts as a draft with both ingredients", f.status === "Draft" && f.lines.length === 2);
    check("an empty formula is refused", !!(await refused(F.createFormula(orgId, { name: "x", lines: [] }, null))));
    check("another organisation cannot read it", !!(await refused(F.getFormula(otherOrg, created.id))));
    check("a draft cannot go on a load", /only an approved/.test(String(await refused(F.attachFormula(orgId, batch.id, created.id)))));

    const trial = await F.addTrial(orgId, created.id, { sampleRef: "S-1", sentDate: "2026-12-21" }, null);
    f = await F.getFormula(orgId, created.id);
    check("recording a sample puts the formula on trial", f.status === "Trial" && f.trials.length === 1);
    check("a bad sent date is refused", !!(await refused(F.addTrial(orgId, created.id, { sentDate: "2026-02-31" }, null))));
    check("approval waits for the customer's answer", /waiting/.test(String(await refused(F.setFormulaStatus(orgId, created.id, "Approved", null)))));
    await F.decideTrial(orgId, trial.id, { decision: "Adjust", decidedDate: "2026-12-22" });
    check("an 'adjust' answer blocks approval", /adjustment/.test(String(await refused(F.setFormulaStatus(orgId, created.id, "Approved", null)))));
    await F.updateFormula(orgId, created.id, { lines: [{ ...lines[0], amount: 3 }, lines[1]] });
    check("a trial formula can still be edited", (await F.getFormula(orgId, created.id)).lines.some(l => l.amount === 3));
    const t2 = await F.addTrial(orgId, created.id, { sampleRef: "S-2" }, null);
    await F.decideTrial(orgId, t2.id, { decision: "Approved", decidedDate: "2026-12-23" });
    await F.setFormulaStatus(orgId, created.id, "Approved", null);
    f = await F.getFormula(orgId, created.id);
    check("approved once the latest trial is approved", f.status === "Approved" && !!f.approvedAt);
    check("an approved formula cannot be edited", /cannot be changed/.test(String(await refused(F.updateFormula(orgId, created.id, { name: "changed" })))));
    check("an approved formula takes no more trials", !!(await refused(F.addTrial(orgId, created.id, {}, null))));
    check("an approved formula cannot be deleted", !!(await refused(F.deleteFormula(orgId, created.id))));

    // A formula for one customer refuses a load owned by another.
    if (party && stranger) {
      const [b2] = await db.insert(S.processBatches).values({ orgId, batchNo: "E2E-PB2", workCentreId: wc.id, plannedQty: "100", status: "Planned", ownerPartyId: stranger.id }).returning();
      made.batches.push(b2.id);
      check("another customer's load is refused", /different customer/.test(String(await refused(F.attachFormula(orgId, b2.id, created.id)))));
    }

    const att = await F.attachFormula(orgId, batch.id, created.id);
    const [row] = await db.select().from(S.processBatches).where(eq(S.processBatches.id, batch.id));
    check("the load keeps the formula and a snapshot", row.formulaId === created.id && !!row.formulaSnapshot);
    // 3 % of 400 kg = 12 kg; 5 g x (400 x 10) L = 20,000 g = 20 kg  (converted into the item's own unit)
    const toBase = (kg: number) => { const c = convert(kg, "kg", item.baseUom!); return c.ok ? c.qty : NaN; };
    const q = att.snapshot.lines.map(l => l.qty);
    check("quantities are scaled to the load (3% of 400 kg)", Math.abs(q[0] - toBase(12)) < 1e-6, `${q[0]} ${item.baseUom}`);
    check("per-litre quantities use the medium (4,000 L x 5 g)", Math.abs(q[1] - toBase(20)) < 1e-6, `${q[1]} ${item.baseUom}`);
    check("the medium volume is recorded", att.snapshot.mediumLitres === 4000);

    const v2 = await F.newVersion(orgId, created.id, null);
    made.formulas.push(v2.id);
    const v2f = await F.getFormula(orgId, v2.id);
    check("a new version is a draft copy with the next number", v2.version === 2 && v2f.status === "Draft" && v2f.lines.length === 2 && v2f.code === f.code);
    check("a code cannot be reused for a different formula", !!(await refused(F.createFormula(orgId, { name: "dup", code: f.code, mediumRatio: 10, lines }, null))));
    check("the new draft cannot be put on a load", !!(await refused(F.attachFormula(orgId, batch.id, v2.id))));

    // The snapshot is frozen: retiring the formula never moves the load's figures.
    await F.setFormulaStatus(orgId, created.id, "Retired", null);
    const sheet = await F.weighOutSheet(orgId, batch.id);
    check("the weigh-out sheet shows the frozen quantities", sheet.lines.length === 2 && Math.abs(sheet.lines[0].qty - q[0]) < 1e-9);
    check("it says what stock can cover and what is short", sheet.lines.every(l => typeof l.available === "number" && l.short >= 0));
    check("it names the load and formula", sheet.formula.code === f.code && sheet.load.batchNo === "E2E-PB");
    check("a retired formula cannot be put on another load", !!(await refused(F.attachFormula(orgId, batch.id, created.id))));

    await F.detachFormula(orgId, batch.id);
    check("taking the formula off clears the snapshot", (await db.select().from(S.processBatches).where(eq(S.processBatches.id, batch.id)))[0].formulaSnapshot == null);
    check("a load with no formula has no weigh-out sheet", !!(await refused(F.weighOutSheet(orgId, batch.id))));
    check("the weigh-out sheet is not visible to another organisation", !!(await refused(F.weighOutSheet(otherOrg, batch.id))));

    const draft = await F.createFormula(orgId, { name: "E2E deletable", lines: [lines[0]] }, null);
    made.formulas.push(draft.id);
    await F.deleteFormula(orgId, draft.id);
    check("an unused draft can be deleted", !(await db.select().from(S.formulas).where(eq(S.formulas.id, draft.id))).length);
    made.formulas = made.formulas.filter(x => x !== draft.id);
    check("the list finds our formulas by code", (await F.listFormulas(orgId, { q: f.code })).some(x => x.id === created.id));
  } finally {
    if (made.batches.length) await db.delete(S.processBatches).where(inArray(S.processBatches.id, made.batches)).catch(() => {});
    if (made.wc) await db.delete(S.workCentres).where(eq(S.workCentres.id, made.wc)).catch(() => {});
    if (made.formulas.length) await db.delete(S.formulas).where(inArray(S.formulas.id, made.formulas)).catch(() => {});
    void and;
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
