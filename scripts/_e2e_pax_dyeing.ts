/**
 * Dev-database check of PAX Intelligence for dyeing: a small plant with re-dyes, checks, stoppages and chemicals used, then what each person
 * may see through the real route.   npx tsx scripts/_e2e_pax_dyeing.ts | keep | clean     (the access part needs the dev server)
 */
import { loadEnvConfig } from "@next/env"; loadEnvConfig(process.cwd(), true);
let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const NAME = "E2E Pax";
async function main() {
  if (!/ep-ancient-math/.test(process.env.DATABASE_URL ?? "")) throw new Error("Dev database only");
  const { db } = await import("../db"), S = await import("../db/schema"), { and, eq, inArray, like, ne } = await import("drizzle-orm"), { SUITE_MODULES } = await import("../lib/org-product");
  const { readFacts } = await import("../lib/pax/dyeing/facts-server"), { runReport, datasetRefusal } = await import("../lib/pax/dyeing/run-server"), { DATASET_IDS } = await import("../lib/pax/dyeing/catalog");
  const [org] = await db.select().from(S.organisations).where(like(S.organisations.name, "QA%")), orgId = org.id, mode = process.argv[2];
  const [other] = await db.select({ id: S.organisations.id }).from(S.organisations).where(ne(S.organisations.id, orgId)).limit(1);
  async function clean() {
    const people = (await db.select({ id: S.parties.id }).from(S.parties).where(and(eq(S.parties.orgId, orgId), like(S.parties.name, `${NAME}%`)))).map(p => p.id);
    const items = (await db.select({ id: S.apItems.id }).from(S.apItems).where(and(eq(S.apItems.orgId, orgId), like(S.apItems.name, `${NAME}%`)))).map(i => i.id);
    if (people.length) { await db.delete(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), inArray(S.processBatches.ownerPartyId, people))); await db.delete(S.dyeLots).where(inArray(S.dyeLots.partyId, people)); await db.delete(S.shades).where(inArray(S.shades.partyId, people)); }
    if (items.length) { await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.itemId, items)); await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.itemId, items)); await db.delete(S.apItems).where(inArray(S.apItems.id, items)); }
    await db.delete(S.productionDowntime).where(and(eq(S.productionDowntime.orgId, orgId), like(S.productionDowntime.notes, `${NAME}%`)));
    await db.delete(S.workCentres).where(and(eq(S.workCentres.orgId, orgId), like(S.workCentres.name, `${NAME}%`)));
    if (people.length) await db.delete(S.parties).where(inArray(S.parties.id, people));
  }
  await clean();
  if (mode === "clean") { console.log("clean"); process.exit(0); }
  try {
    const today = new Date().toISOString().slice(0, 10), ago = (n: number, h = 8) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86400000 + h * 3600000);
    const party = async (n: string) => (await db.insert(S.parties).values({ orgId, partyType: "customer", name: `${NAME} ${n}` } as any).returning({ id: S.parties.id }))[0].id;
    const item = async (n: string, on: number, min: number) => { const [i] = await db.insert(S.apItems).values({ orgId, source: "native", name: `${NAME} ${n}`, productType: "RawMaterial", baseUom: "kg", status: "Active", onHandQty: String(on), minOhQty: String(min), invValue: String(on * 400), canBePurchased: true } as any).returning({ id: S.apItems.id }); return i.id; };
    const wc = async (n: string, max = 500) => (await db.insert(S.workCentres).values({ orgId, name: `${NAME} ${n}`, loadUom: "kg", maxLoad: String(max), cycleHours: "8", hoursPerDay: "16" } as any).returning({ id: S.workCentres.id }))[0].id;
    const [alpha, beta] = [await party("Alpha"), await party("Beta")], [navyDye, salt] = [await item("Reactive Navy", 14, 25), await item("Glauber Salt", 2600, 1000)], [w1, w2] = [await wc("Winch 1"), await wc("Winch 2", 400)];
    const lotOf = async (p: string, shade: string, colour: string, depth: string, no: string) => { const [s] = await db.insert(S.shades).values({ orgId, partyId: p, name: shade, nameKey: `${NAME}-${no}`.toLowerCase(), colour, depth } as any).returning({ id: S.shades.id }); const [d] = await db.insert(S.dyeLots).values({ orgId, partyId: p, shadeId: s.id, dyeLotNo: no, noKey: no.toLowerCase() } as any).returning({ id: S.dyeLots.id }); return d.id; };
    const n = String(Date.now()).slice(-6), [navy, red] = [await lotOf(alpha, "Midnight Navy", "navy", "dark", `XN${n}`), await lotOf(beta, "Fiery Red", "red", "medium", `XR${n}`)];
    let k = 0;
    const batch = async (p: string, lot: string, m: string, day: number, i: number, o: number, hours: number, op: string, use: [string, string, number, number, number][], more: object = {}) => {
      const end = ago(day, 16), start = new Date(+end - hours * 3600000), cost = use.reduce((s, u) => s + u[4], 0);
      const [b] = await db.insert(S.processBatches).values({ orgId, batchNo: `PX-${n}-${++k}`, workCentreId: m, dyeLotId: lot, ownerPartyId: p, plannedQty: String(i), actualInQty: String(i), actualOutQty: String(o), status: "Done", startedAt: start, endedAt: end, operator: op, consumedAt: end,
        formulaSnapshot: { code: "F-1", name: "Navy", lines: use.map(u => ({ itemId: u[0], itemName: u[1], qty: u[2], baseUom: "kg" })) }, ingredientCost: cost.toFixed(4), serviceCost: "912.5", ...more } as any).returning({ id: S.processBatches.id });
      if (use.length) await db.insert(S.inventoryMovements).values(use.map(u => ({ orgId, itemId: u[0], movementType: "issue_production", qty: String(-u[3]), unitCost: String(u[4] / u[3]), totalCost: String(-u[4]), refType: "ProcessLoad", refId: b.id, movementDate: end.toISOString().slice(0, 10) })) as any);
      return b.id;
    };
    const ND = `${NAME} Reactive Navy`, GS = `${NAME} Glauber Salt`;
    const b1 = await batch(alpha, navy, w1, 6, 450, 421.5, 8.25, "Imran", [[navyDye, ND, 9, 10.2, 4080], [salt, GS, 180, 180, 1790.5]]);
    const b2 = await batch(beta, red, w2, 5, 310, 298, 7, "Salma", [[salt, GS, 124, 124.05, 1240.5]]);
    await batch(alpha, navy, w1, 4, 421.5, 410, 8, "Imran", [[navyDye, ND, 2, 2.6, 1040]], { rerunOfId: b1, rerunReason: "off_target" });
    await batch(beta, red, w2, 3, 298, 290, 6.5, "Salma", [], { rerunOfId: b2, rerunReason: "uneven", ingredientCost: null, serviceCost: null, consumedAt: null });
    await batch(alpha, navy, w1, 2, 300, 288, 8, "Tariq", [[navyDye, ND, 6, 6, 2400]]);
    await db.insert(S.loadChecks).values([{ orgId, batchId: b1, name: "Shade", result: "Fail", value: "dE 1.9", checkedAt: ago(6, 17) }, { orgId, batchId: b2, name: "Shade", result: "Fail", checkedAt: ago(5, 17) }, { orgId, batchId: b2, name: "GSM", result: "Pass", checkedAt: ago(5, 17) }] as any);
    await db.insert(S.productionDowntime).values([{ orgId, workCentreId: w1, startedAt: ago(5, 6), endedAt: ago(5, 12.5), reason: "breakdown", notes: NAME }, { orgId, workCentreId: w2, startedAt: ago(4, 22), endedAt: ago(3, 2), reason: "maintenance", notes: NAME }] as any);

    const who = { orgId, role: "company_admin", job: null, custom: null }, from = new Date(+ago(20)).toISOString().slice(0, 10), modules = [...new Set([...(org.enabledModules as string[]), ...SUITE_MODULES, "pax_console"])] as any;   // only ever adds: "keep" cannot put them back
    await db.update(S.organisations).set({ enabledModules: modules }).where(eq(S.organisations.id, orgId));
    const run = (r: any, w: any = who) => runReport(w, { from, to: today, ...r }, today, 0), at = (r: any, row: string, key: string) => r.rows.find((x: any) => x.cells[0] === row)?.cells[r.columns.findIndex((c: any) => c.key === key)];
    const rd = await run({ dataset: "redyes", groupBy: ["shade", "machine"], measures: ["redyes", "kg", "cost"], filters: { customer: [NAME] } });
    check("re-dyeing by shade and machine, with its cost", at(rd, "Midnight Navy", "cost") === 1952.5 && at(rd, "Fiery Red", "kg") === 298, JSON.stringify(rd.rows.map((x: any) => x.cells)));
    check("a re-dye with no cost on record is said, not hidden", rd.notes.some((x: string) => /no full cost on record/.test(x)));
    const use = await run({ dataset: "consumption", groupBy: ["item"], filters: { item: [NAME] } });
    const imran = await run({ dataset: "redyes", measures: ["redyes", "cost"], filters: { shade: ["Midnight Navy"], customer: [NAME] } });
    check("and not said where every cost is there; no cost at all is a gap, never 0.00", !imran.notes.some((x: string) => /no full cost/.test(x)) && at(rd, "Fiery Red", "cost") === null);
    check("standard against actual, with the small variance kept", at(use, ND, "variance") === 1.8 && at(use, GS, "variance") === 0.05 && use.rows.find((x: any) => x.cells[0] === GS)!.flag === "small");
    const stop = await run({ dataset: "stoppages", groupBy: ["machine", "reason"], filters: { machine: [NAME] } });
    check("stoppages in hours, across midnight", at(stop, `${NAME} Winch 1`, "hours") === 6.5 && at(stop, `${NAME} Winch 2`, "hours") === 4);
    const cut = await run({ dataset: "stoppages", view: "kpi", filters: { machine: [`${NAME} Winch 2`] }, from: new Date(+ago(3)).toISOString().slice(0, 10) });
    check("only the hours inside the period", cut.rows[0].cells[1] === 2);
    const list = await run({ dataset: "redyes", filters: { shade: ["Midnight Navy"], customer: [NAME] }, exact: ["shade"] });
    check("a row opens to its records, each with a link", list.rows.length === 1 && String(list.rows[0].href).startsWith("/supply-chain/dye-lots/"));
    const lab = await run({ dataset: "stock", filters: { item: [NAME] }, measures: ["on_hand", "below"] });
    check("stock against its minimum", at(lab, ND, "below") === 11 || lab.rows.some((x: any) => x.cells.includes(11)));
    check("another organisation has none of it", (await Promise.all(DATASET_IDS.map(d => readFacts(d, { orgId: other.id, from, to: today, today, tz: 0 })))).every(x => !JSON.stringify(x).includes(NAME)));
    const store = { ...who, role: "company_user", job: ["store"] as any }, dm = { ...who, role: "company_user", job: ["quality"] as any };
    check("a job without that screen is refused by the server", await run({ dataset: "redyes" }, store).then(() => false, (e: any) => /does not/.test(e.message)));
    const noMoney = await run({ dataset: "redyes", groupBy: ["shade"], measures: ["redyes", "cost"], filters: { customer: [NAME] } }, dm);
    check("quality sees re-dyes without the money", noMoney.rows.length > 0 && !noMoney.columns.some((c: any) => c.key === "cost") && !JSON.stringify(noMoney).includes("1952.5"));
    check("reps, view-less roles and missing modules are refused", !!datasetRefusal("stock", { ...who, role: "rep" }, modules) && !!datasetRefusal("stock", { ...who, role: "company_user", custom: { id: "x", name: "Books", baseRole: "company_user", modules: { accounting: "edit", pax_console: "edit" }, peopleScope: "self", job: null } as any }, modules) && !!datasetRefusal("stock", who, ["accounting"]));
    if (mode === "keep") console.log("kept");
  } finally { if (mode !== "keep") { await clean(); await db.update(S.organisations).set({ enabledModules: org.enabledModules }).where(eq(S.organisations.id, orgId)); } }
  console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
