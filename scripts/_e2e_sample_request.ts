/**
 * Dev-database check of the sample form (0201): everything asked for is kept and read back, a customer's last choices are offered again, testing
 * only never becomes a lab dip, and nothing of another customer or organisation can be named. Cleans up.
 *   npx tsx scripts/_e2e_sample_request.ts
 */
import { loadEnvConfig } from "@next/env"; loadEnvConfig(process.cwd(), true);
let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => "", (e: any) => String(e?.message ?? e));
const NAME = "E2E Request";
async function main() {
  if (!/ep-ancient-math/.test(process.env.DATABASE_URL ?? "")) throw new Error("Dev database only");
  const { db } = await import("../db"), S = await import("../db/schema"), { and, eq, inArray, like, ne } = await import("drizzle-orm");
  const X = await import("../lib/dyeing/samples-server"), L = await import("../lib/dyeing/lab-dips-server");
  const [org] = await db.select().from(S.organisations).where(like(S.organisations.name, "QA%")), [other] = await db.select().from(S.organisations).where(ne(S.organisations.id, org.id)).limit(1), orgId = org.id;
  const clean = async () => {
    const people = (await db.select({ id: S.parties.id }).from(S.parties).where(and(eq(S.parties.orgId, orgId), like(S.parties.name, `${NAME}%`)))).map(p => p.id);
    if (people.length) { await db.delete(S.dyeSamples).where(inArray(S.dyeSamples.partyId, people)); await db.delete(S.testLimits).where(inArray(S.testLimits.partyId, people)); await db.delete(S.parties).where(inArray(S.parties.id, people)); }
    await db.delete(S.apItems).where(and(eq(S.apItems.orgId, orgId), like(S.apItems.name, `${NAME}%`)));
  };
  await clean();
  try {
    const party = async (n: string) => (await db.insert(S.parties).values({ orgId, partyType: "customer", name: `${NAME} ${n}` } as any).returning({ id: S.parties.id }))[0].id;
    const [mine, theirs] = [await party("A"), await party("B")];
    const [cloth] = await db.insert(S.apItems).values({ orgId, source: "native", name: `${NAME} Jersey`, customerMaterial: true, productType: "RawMaterial", baseUom: "kg", status: "Active" } as any).returning({ id: S.apItems.id });
    await db.insert(S.testLimits).values({ orgId, partyId: mine, limits: { minFastness: 4 } });
    check("a new customer starts with nothing filled in", (await X.sampleStart(orgId, mine)).defaults === null && (await X.sampleStart(orgId, mine)).limits.join() === "fastness at least grade 4");
    const all = { partyId: mine, receivedDate: "2027-01-01", kind: "dip", hasStandard: true, returnSwatch: true, returnFabric: true, light1: "D65", light2: "TL84", optionsWanted: "3", tolerance: "0.8", incomingState: "bleached", processes: ["Reactive"], finishes: ["Softened"],
      brand: "Next", orderRef: "PO-1", styleNo: "ST-1", season: "S27", endUse: "baby", contact: "Ali", rush: true, tests: ["washing", "ph"], testStandard: "ISO", washTemp: "40", neededBy: "2027-01-09", grams: "18" };
    const a = await X.createSample(orgId, all, null), row = await X.sampleDetail(orgId, a.id);
    check("everything asked for is kept", row.light1 === "D65" && row.light2 === "TL84" && row.optionsWanted === 3 && row.tolerance === 0.8 && row.returnSwatch && row.returnFabric && row.incomingState === "bleached" && row.processes?.join() === "Reactive" && row.finishes?.join() === "Softened"
      && row.brand === "Next" && row.orderRef === "PO-1" && row.styleNo === "ST-1" && row.season === "S27" && row.endUse === "baby" && row.contact === "Ali" && row.rush && row.askedTests?.join() === "washing,ph" && row.testStandard === "ISO" && row.washTemp === 40 && row.colour === "As the swatch" && row.colourText === null);
    const start = await X.sampleStart(orgId, mine);
    check("their last choices, buyers and samples are offered next time", start.defaults?.light2 === "TL84" && start.defaults.optionsWanted === 3 && start.brands.join() === "Next" && start.earlier[0]?.id === a.id && (await X.sampleStart(orgId, theirs)).earlier.length === 0);
    check("another organisation is refused", (await refused(X.sampleStart(other.id, mine))) !== "");
    const b = await X.createSample(orgId, { grams: 10, partyId: mine, receivedDate: "2027-01-02", kind: "repeat", repeatOfId: a.id, colour: "Navy" }, null);
    check("a repeat names the sample it repeats", (await X.sampleDetail(orgId, b.id)).repeatOfNo === a.sampleNo);
    check("a repeat cannot name another customer's sample, or itself", /earlier sample/.test(await refused(X.createSample(orgId, { grams: 10, partyId: theirs, receivedDate: "2027-01-02", kind: "repeat", repeatOfId: a.id, colour: "x" }, null))) && /earlier sample/.test(await refused(X.updateSample(orgId, b.id, { grams: 10, receivedDate: "2027-01-02", kind: "repeat", repeatOfId: b.id, colour: "x" }))));
    const t = await X.createSample(orgId, { grams: 10, partyId: mine, receivedDate: "2027-01-02", kind: "test", tests: ["washing", "gsm"] }, null);
    check("fabric without its weight is refused", /weight of the fabric/.test(await refused(X.createSample(orgId, { partyId: mine, receivedDate: "2027-01-02", colour: "Navy" }, null))));
    check("testing only is never dyed", /testing only/.test(await refused(L.addDip(orgId, t.id, { grams: 10, lines: [{ itemId: cloth.id, basis: "pct_weight", amount: 1 }] }, null))));
    await X.testSample(orgId, t.id, { testDate: "2027-01-02", testedBy: "Ali", measured: { washChange: "4", washStain: "4.5" } }, null);
    const half = await X.sampleDetail(orgId, t.id);
    check("one result may be saved with the fabric not known, and it stays in testing", half.stage === "test" && half.tests === 1 && half.testsLeft.join() === "GSM" && half.itemId === null && half.history[0].itemAfter === null);
    check("it is not ready for its results to be sent, and closing it asks why", /Say why the other tests/.test(await refused(X.setSampleStatus(orgId, t.id, "Closed", ""))));
    const races = await Promise.allSettled([1, 2].map(() => X.testSample(orgId, t.id, { testDate: "2027-01-03", testedBy: "Sara", itemId: cloth.id, gsm: "180" }, null)));
    check("two people saving at once: one is kept, the other is told", races.filter(r => r.status === "fulfilled").length === 1 && (await X.sampleDetail(orgId, t.id)).history.length === 2, races.map(r => r.status).join());
    const row0 = (await X.listSamples(orgId)).find(r => r.id === t.id)!;
    check("the list knows its tests and has no lab dips to show", row0.tests === 2 && row0.options.length === 0 && row0.round === 0 && row0.wantedHex === null);
    check("several samples are brought forward at once", (await X.planSamples(orgId, { ids: [t.id, a.id], rush: true, neededBy: "2027-01-08" })).changed === 2 && (await X.sampleDetail(orgId, t.id)).rush && (await X.sampleDetail(orgId, a.id)).neededBy === "2027-01-08");
    check("not with a day before one was received, nor another organisation's", /received after/.test(await refused(X.planSamples(orgId, { ids: [t.id, a.id], neededBy: "2026-12-01" }))) && /not found/.test(await refused(X.planSamples(other.id, { ids: [t.id], rush: false }))) && /Say what/.test(await refused(X.planSamples(orgId, { ids: [t.id] }))));
    check("once known, the fabric cannot be left out", /Choose the fabric/.test(await refused(X.testSample(orgId, t.id, { testDate: "2027-01-03", gsm: "181" }, null))));
    const d = await X.createSample(orgId, { grams: 10, partyId: mine, receivedDate: "2027-01-02", colour: "Navy", tests: ["ph"] }, null);
    await X.testSample(orgId, d.id, { testDate: "2027-01-02", measured: { ph: "7" } }, null);
    check("a lab dip waits until the fabric is known", (await X.sampleDetail(orgId, d.id)).stage === "test" && /which fabric/.test(await refused(L.addDip(orgId, d.id, { grams: 10, lines: [{ itemId: cloth.id, basis: "pct_weight", amount: 1 }] }, null))));
    await X.testSample(orgId, d.id, { testDate: "2027-01-02", itemId: cloth.id }, null);
    check("then the fabric may be named on its own", (await X.sampleDetail(orgId, d.id)).stage === "formula" && (await X.sampleDetail(orgId, d.id)).itemId === cloth.id);
    const done = await X.sampleDetail(orgId, t.id);
    check("its figures are kept, and it waits for the results to be sent", done.stage === "report" && done.history[1].figures.measured?.washStain === 4.5);
    check("a bad colour file saves nothing", (await refused(X.createSample(orgId, { grams: 10, partyId: mine, receivedDate: "2027-01-02", qtx: { text: "not a colour file", reading: 0 } }, null))) !== "" && (await X.sampleStart(orgId, mine)).earlier.length === 3);
    await X.updateSample(orgId, a.id, { ...all, rush: false, light2: "", tests: [] });
    const after = await X.sampleDetail(orgId, a.id);
    check("it can be corrected, and cleared", !after.rush && after.light2 === null && after.askedTests === null && after.brand === "Next");
  } finally { await clean(); }
  console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
