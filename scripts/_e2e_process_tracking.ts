/**
 * Dev-database check of process tracking and loss. Proves, against real tables, that a load is finished with the actual
 * quantities, loss is shared back to each source lot and judged against the right tolerance (a warning, not a block), checks
 * derive the quality status, a re-run is linked and never holds the lots twice, stoppage time overlapping a load is counted,
 * and another organisation sees none of it. Creates its own data and removes it. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_process_tracking.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: any) => String(e?.message ?? e));
const near = (a: number | null | undefined, b: number, eps = 1e-6) => a != null && Math.abs(a - b) < eps;

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { and, eq, inArray, isNull } = await import("drizzle-orm");
  const T = await import("../lib/dyeing/tracking-server");
  const B = await import("../lib/dyeing/batches-server");
  const V = await import("../lib/inventory/valuation");

  const lots = await db.select().from(S.inventoryLots).where(isNull(S.inventoryLots.ownerPartyId)).limit(50);
  const byOrg = new Map<string, typeof lots>();
  for (const l of lots) byOrg.set(l.orgId, [...(byOrg.get(l.orgId) ?? []), l]);
  const pick = [...byOrg.entries()].find(([, ls]) => ls.length >= 2);
  if (!pick) { console.log("Need two of our own lots in one organisation on dev; nothing to check."); return; }
  const orgId = pick[0], [lotA, lotB] = pick[1];
  const otherOrg = "00000000-0000-0000-0000-000000000000";

  const prevRules = await db.select().from(S.lossTolerances).where(eq(S.lossTolerances.orgId, orgId));
  const made: { wc?: string; batches: string[]; downtime: string[] } = { batches: [], downtime: [] };
  try {
    await db.delete(S.lossTolerances).where(eq(S.lossTolerances.orgId, orgId));
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E-TRK-${Date.now().toString(36)}`, labourRate: "0", overheadRate: "0", loadUom: "kg", maxLoad: "500" } as any).returning();
    made.wc = wc.id;
    const hourAgo = new Date(Date.now() - 2 * 3600 * 1000);
    const [bA] = await db.insert(S.processBatches).values({ orgId, batchNo: "E2E-A", workCentreId: wc.id, plannedQty: "500", status: "Planned" } as any).returning();
    made.batches.push(bA.id);
    await db.insert(S.processBatchLots).values([{ orgId, batchId: bA.id, lotId: lotA.id, qty: "300" }, { orgId, batchId: bA.id, lotId: lotB.id, qty: "200" }] as any);

    check("a load that has not started cannot be finished", /Start the batch/.test(String(await refused(T.completeLoad(orgId, bA.id, { inQty: 500, outQty: 470 })))));
    await B.setLoadStatus(orgId, bA.id, "Running");
    await db.update(S.processBatches).set({ startedAt: hourAgo }).where(eq(S.processBatches.id, bA.id));
    check("nothing in is refused", !!(await refused(T.completeLoad(orgId, bA.id, { inQty: 0, outQty: 5 }))));
    check("a negative out is refused", !!(await refused(T.completeLoad(orgId, bA.id, { inQty: 500, outQty: -1 }))));
    check("an absurd out is refused as a typing slip", /typing slip/.test(String(await refused(T.completeLoad(orgId, bA.id, { inQty: 100, outQty: 450 })))));

    // Stoppage on the machine during the load: 30 minutes, an hour ago.
    const [dt] = await db.insert(S.productionDowntime).values({ orgId, workCentreId: wc.id, startedAt: new Date(Date.now() - 90 * 60000), endedAt: new Date(Date.now() - 60 * 60000), reason: "maintenance" } as any).returning();
    made.downtime.push(dt.id);

    // Default tolerance 4 %: a 6 % loss is abnormal, and still goes through.
    await T.setTolerance(orgId, null, 4);
    const done = await T.completeLoad(orgId, bA.id, { inQty: 500, outQty: 470, operator: "Operator One", note: "ok" });
    check("finished with the actual quantities", done.status === "Done" && done.inQty === 500 && done.outQty === 470 && near(done.lossPct, 6));
    const la = done.lots.find(l => l.lotId === lotA.id), lb = done.lots.find(l => l.lotId === lotB.id);
    check("loss is shared back to each lot by its share (300 / 200)", near(la?.lossQty, 18) && near(lb?.lossQty, 12), `${la?.lossQty} / ${lb?.lossQty}`);
    check("6 % against a 4 % default is abnormal (a warning, not a refusal)", la?.verdict === "abnormal" && near(la?.abnormalQty, 6) && done.abnormal.length >= 2, `${la?.abnormalQty}`);
    check("it cannot be finished twice", !!(await refused(T.completeLoad(orgId, bA.id, { inQty: 500, outQty: 470 }))));

    // A customer's own rule is stored beside the default.
    const [party] = await db.select().from(S.parties).where(eq(S.parties.orgId, orgId)).limit(1);
    if (party) {
      await T.setTolerance(orgId, party.id, 10);
      const rules = await T.listTolerances(orgId);
      check("a customer tolerance is stored beside the default", rules.length === 2 && rules.some(r => r.partyId === party.id && r.pct === 10) && rules.some(r => r.partyId == null && r.pct === 4));
      await T.setTolerance(orgId, party.id, null);
    }
    check("a tolerance above 100 is refused", !!(await refused(T.setTolerance(orgId, null, 101))));

    // Checks derive the quality status.
    let d = await T.loadDetail(orgId, bA.id);
    check("no checks: quality None and deliverable", d.quality === "None" && d.deliverable === true);
    await T.addCheck(orgId, bA.id, { name: "Strength", result: "Fail", value: "12" }, null);
    d = await T.loadDetail(orgId, bA.id);
    check("a failed check fails the load and blocks delivery", d.quality === "Failed" && d.deliverable === false);
    await new Promise(r => setTimeout(r, 15));
    await T.addCheck(orgId, bA.id, { name: "strength", result: "Pass" }, null);
    d = await T.loadDetail(orgId, bA.id);
    check("a later pass for the same check clears it", d.quality === "Passed" && d.deliverable === true);
    const hold = await T.addCheck(orgId, bA.id, { name: "Appearance", result: "Hold" }, null);
    d = await T.loadDetail(orgId, bA.id);
    check("a hold holds the load back from delivery", d.quality === "Hold" && d.deliverable === false);
    await T.deleteCheck(orgId, hold.id);
    check("a check recorded by mistake can be removed", (await T.loadDetail(orgId, bA.id)).quality === "Passed");
    check("a result other than pass, fail or hold is refused", !!(await refused(T.addCheck(orgId, bA.id, { name: "x", result: "Maybe" }, null))));
    check("another organisation cannot see the load", !!(await refused(T.loadDetail(otherOrg, bA.id))));

    // The list carries it all.
    const list = (await B.listLoads(orgId)).find(l => l.id === bA.id) as any;
    check("the loads list shows quality, actuals and loss", list?.quality === "Passed" && list.inQty === 500 && list.outQty === 470 && near(list.lossPct, 6) && list.operator === "Operator One");
    check("it counts the stoppage that overlapped the load (about 30 min)", list?.downtimeMinutes >= 29 && list.downtimeMinutes <= 31, `${list?.downtimeMinutes} min`);

    // Re-run: linked, never holds the lots twice.
    const heldBefore = await V.allocatedByLot(orgId, [lotA.id, lotB.id]);
    check("a re-run needs a reason", !!(await refused(T.createRerun(orgId, { fromId: bA.id, reason: "nope", qty: 100 }, null))));
    const re = await T.createRerun(orgId, { fromId: bA.id, reason: "uneven", qty: 100 }, null);
    made.batches.push(re.id);
    const heldAfter = await V.allocatedByLot(orgId, [lotA.id, lotB.id]);
    check("a re-run does not hold the source lots a second time", near(heldAfter.get(lotA.id) ?? 0, heldBefore.get(lotA.id) ?? 0) && near(heldAfter.get(lotB.id) ?? 0, heldBefore.get(lotB.id) ?? 0));
    const rd = await T.loadDetail(orgId, re.id);
    check("it is linked to the original with its reason and takes the lots in proportion", rd.rerunOfNo === "E2E-A" && rd.rerunReason === "Uneven result" && near(rd.sources.find(s => s.lotId === lotA.id)?.qty, 60) && near(rd.sources.find(s => s.lotId === lotB.id)?.qty, 40));
    check("it cannot run more than what came out", /left to run again/.test(String(await refused(T.createRerun(orgId, { fromId: bA.id, reason: "uneven", qty: 400 }, null)))));
    check("a planned load cannot be run again", /finished batch/.test(String(await refused(T.createRerun(orgId, { fromId: re.id, reason: "other", qty: 10 }, null)))));
    check("the original knows what is left to re-run", near((await T.loadDetail(orgId, bA.id)).rerunLeft, 370));

    // Finish the re-run: its own loss adds to the lot's loss without counting as new material.
    await B.setLoadStatus(orgId, re.id, "Running");
    await T.completeLoad(orgId, re.id, { inQty: 100, outQty: 98 });
    const rep = await T.lossReport(orgId);
    const ra = rep.find(r => r.lotId === lotA.id)!;
    check("a re-run adds its loss but not its quantity (300 loaded, 19.2 lost)", near(ra.loadedQty, 300) && near(ra.lossQty, 19.2) && near(ra.lossPct, 6.4) && ra.loads === 2, `${ra.loadedQty} ${ra.lossQty} ${ra.lossPct}%`);
    check("the report applies the tolerance (4 % default)", ra.tolerancePct === 4 && ra.verdict === "abnormal");
    await T.setTolerance(orgId, null, null);
    check("with no tolerance a loss is only reported", (await T.lossReport(orgId)).find(r => r.lotId === lotA.id)?.verdict === "report");
    check("another organisation's report is empty", (await T.lossReport(otherOrg)).length === 0);
  } finally {
    if (made.batches.length) await db.delete(S.processBatches).where(inArray(S.processBatches.id, made.batches)).catch(() => {});
    if (made.downtime.length) await db.delete(S.productionDowntime).where(inArray(S.productionDowntime.id, made.downtime)).catch(() => {});
    if (made.wc) await db.delete(S.workCentres).where(eq(S.workCentres.id, made.wc)).catch(() => {});
    await db.delete(S.lossTolerances).where(eq(S.lossTolerances.orgId, orgId)).catch(() => {});
    if (prevRules.length) await db.insert(S.lossTolerances).values(prevRules).catch(() => {});
    void and;
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
