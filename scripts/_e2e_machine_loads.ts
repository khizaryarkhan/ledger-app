/**
 * Dev-database check of machine capacity and load splitting (0160). Proves, against real tables, that loads
 * respect the machine's limits, hold quantity so a lot cannot be planned twice, mix lots of one owner only,
 * stop a re-lot from taking planned quantity, and free it on cancel. Creates its own data and removes it.
 * Refuses to run against anything but the dev endpoint.
 *
 *   npx tsx scripts/_e2e_machine_loads.ts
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
  const { and, eq, inArray, or } = await import("drizzle-orm");
  const V = await import("../lib/inventory/valuation");
  const O = await import("../lib/dyeing/owned-stock-server");
  const B = await import("../lib/dyeing/batches-server");
  const { kindOf } = await import("../lib/inventory/item-kinds");

  const stockable = (await db.select().from(S.apItems)).filter(i => kindOf(i.productType).tracked);
  let orgId = "", item: (typeof stockable)[number] | undefined, customerId = "";
  for (const it of stockable) {
    const [c] = await db.select().from(S.parties).where(and(eq(S.parties.orgId, it.orgId), eq(S.parties.partyType, "customer"))).limit(1);
    if (c) { orgId = it.orgId; item = it; customerId = c.id; break; }
  }
  if (!item) throw new Error("No org on dev with a stocked item and a customer");
  console.log(`org ${orgId} · item ${item.name}`);

  const stamp = Date.now();
  const lotIds: string[] = [], receiptIds: string[] = [], wcIds: string[] = [];
  try {
    const [big] = await db.insert(S.workCentres).values({ orgId, name: `E2E Winch ${stamp}`, maxLoad: "500", minLoad: "100", loadUom: "kg", kind: "winch", parallelUnits: 2 } as any).returning();
    const [small] = await db.insert(S.workCentres).values({ orgId, name: `E2E Jet ${stamp}`, maxLoad: "200" } as any).returning();
    const [idle] = await db.insert(S.workCentres).values({ orgId, name: `E2E Off ${stamp}`, status: "Inactive" } as any).returning();
    wcIds.push(big.id, small.id, idle.id);

    const own = await V.commitReceipt(orgId, { itemId: item.id, qty: 1200, unitCost: 1, productType: item.productType, receivedDate: "2026-12-01", refType: "E2E", refId: crypto.randomUUID(), locationId: null });
    lotIds.push(own);
    const rc = await O.postClientReceipt(orgId, { partyId: customerId, receivedDate: "2026-12-21", lines: [
      { itemId: item.id, qty: 400, sourceLotNo: `L1-${stamp}` }, { itemId: item.id, qty: 300, sourceLotNo: `L2-${stamp}` }] }, null);
    receiptIds.push(rc.id); lotIds.push(...rc.lots.map(l => l.id));

    // ── suggestion ──
    const sug = await B.suggestLoads(orgId, { lotIds: [own], workCentreId: big.id });
    check("1,200 on a 500 machine suggests three even loads of 400", sug.loads.length === 3 && sug.loads.every(q => Math.abs(q - 400) < 1e-6), JSON.stringify(sug.loads));
    check("the suggestion fills every load from the lot", sug.sources.length === 3 && sug.sources.every(s => s.length === 1));
    const sugNone = await B.suggestLoads(orgId, { lotIds: [own] });
    check("a machine with no limit suggests one load", sugNone.loads.length === 1 && sugNone.loads[0] === 1200);

    // ── guards on creating ──
    const over = await refused(B.createLoads(orgId, { lotIds: [own], loads: [{ workCentreId: big.id, qty: 600 }] }, null));
    check("a load over the machine's largest is refused", !!over && /over this machine's largest batch of 500/.test(over), over ?? "");
    const inactive = await refused(B.createLoads(orgId, { lotIds: [own], loads: [{ workCentreId: idle.id, qty: 50 }] }, null));
    check("an inactive machine is refused", !!inactive && /inactive/.test(inactive), inactive ?? "");
    const baddate = await refused(B.createLoads(orgId, { lotIds: [own], loads: [{ workCentreId: big.id, qty: 50, plannedStart: "21/12/2026" }] }, null));
    check("a non-ISO date is refused", !!baddate && /YYYY-MM-DD/.test(baddate), baddate ?? "");
    const tooMuch = await refused(B.createLoads(orgId, { lotIds: [own], loads: [{ workCentreId: big.id, qty: 500 }, { workCentreId: big.id, qty: 500 }, { workCentreId: big.id, qty: 500 }] }, null));
    check("more than the lot holds is refused, naming what is free", !!tooMuch && /only 1200/.test(tooMuch), tooMuch ?? "");
    const mixed = await refused(B.createLoads(orgId, { lotIds: [own, rc.lots[0].id], loads: [{ workCentreId: big.id, qty: 100 }] }, null));
    check("our stock and a customer's cannot share a load", !!mixed && /different owners/.test(mixed), mixed ?? "");
    const none = await refused(B.createLoads(orgId, { lotIds: [own], loads: [] }, null));
    check("no loads is refused", !!none, none ?? "");

    // ── a real plan: 3 x 400 ──
    const made = await B.createLoads(orgId, { lotIds: [own], loads: [
      { workCentreId: big.id, qty: 400, plannedStart: "2026-12-22" }, { workCentreId: big.id, qty: 400, plannedStart: "2026-12-22" }, { workCentreId: big.id, qty: 400 }] }, null);
    check("three loads were planned with run-lot numbers", made.loads.length === 3 && made.loads.every(l => /^PB-/.test(l.batchNo ?? "")), made.loads.map(l => l.batchNo).join(","));
    const lotRow = (await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, own)))[0];
    check("planning moves no stock: the lot still holds 1,200", Number(lotRow.remainingQty) === 1200);
    const stockMoves = await db.select({ id: S.inventoryMovements.id }).from(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), eq(S.inventoryMovements.lotId, own)));
    check("and writes no movement beyond the receipt", stockMoves.length === 1, String(stockMoves.length));
    const listed = await B.listLoads(orgId, { lotId: own });
    check("the loads list with machine, lots and load factor", listed.length === 3 && listed.every(l => l.machine === big.name && l.sources[0].lotId === own) && listed.some(l => l.loadFactor === 0.8));

    const again = await refused(B.createLoads(orgId, { lotIds: [own], loads: [{ workCentreId: big.id, qty: 100 }] }, null));
    check("the lot is fully planned: another load is refused", !!again && /only 0/.test(again), again ?? "");
    const relot = await refused(O.relotLot(orgId, { lotId: own, date: "2026-12-21", targets: [{ qty: 10 }] }, null));
    check("a re-lot cannot take quantity that loads hold", !!relot && /free|nothing/i.test(relot), relot ?? "");

    const issue = await refused(V.planIssue(orgId, { id: item.id, name: item.name, productType: item.productType, baseUom: item.baseUom, tracked: true, lotTracked: false,
      assetAccountId: null, cogsAccountId: null, incomeAccountId: null, expenseAccountId: null, unitCost: null, accounts: null, canBeSold: true, canBePurchased: true } as any, 10, { restrictLotIds: [own] }));
    check("an ordinary issue cannot draw quantity a load holds", !!issue && /only 0/.test(issue), issue ?? "");
    const badDay = await refused(B.createLoads(orgId, { lotIds: [rc.lots[0].id], loads: [{ workCentreId: big.id, qty: 50, plannedStart: "2026-13-45" }] }, null));
    check("an impossible date is a validation error, not a crash", !!badDay && /real day/.test(badDay), badDay ?? "");
    const junk = await refused(B.createLoads(orgId, { lotIds: "nope" as any, loads: [{ workCentreId: big.id, qty: 5 }] }, null));
    check("malformed input is refused cleanly", !!junk && /at least one lot/.test(junk), junk ?? "");

    // ── status ──
    const first = made.loads[0].id;
    const skip = await refused(B.setLoadStatus(orgId, first, "Done"));
    check("a planned load cannot jump to done", !!skip && /cannot become done/.test(skip), skip ?? "");
    await B.setLoadStatus(orgId, first, "Running");
    await B.setLoadStatus(orgId, first, "Done");
    const reopen = await refused(B.setLoadStatus(orgId, first, "Cancelled"));
    check("a finished load is final", !!reopen, reopen ?? "");

    // ── cancel frees quantity; a freed lot can be re-planned ──
    await B.setLoadStatus(orgId, made.loads[1].id, "Cancelled");
    const sug2 = await B.suggestLoads(orgId, { lotIds: [own], workCentreId: small.id });
    check("cancelling a load frees its quantity", sug2.total === 400, String(sug2.total));
    check("a 400 total on a 200 machine splits into two loads", sug2.loads.length === 2 && sug2.loads.every(q => q === 200), JSON.stringify(sug2.loads));
    const re = await B.createLoads(orgId, { lotIds: [own], loads: sug2.loads.map(q => ({ workCentreId: small.id, qty: q })) }, null);
    check("the freed quantity can be planned again", re.loads.length === 2);

    // ── a load mixes pieces of several lots of one owner ──
    const mix = await B.createLoads(orgId, { lotIds: rc.lots.map(l => l.id), loads: [{ workCentreId: big.id, qty: 500 }, { workCentreId: big.id, qty: 200 }] }, null);
    const mixList = await B.listLoads(orgId, { lotId: rc.lots[0].id });
    check("customer lots of 400 and 300 become loads of 500 and 200", mix.loads.length === 2 && mixList.length >= 1);
    const first500 = (await B.listLoads(orgId)).find(l => l.id === mix.loads[0].id)!;
    check("the first load takes pieces of both lots", first500.sources.length === 2 && Math.abs(first500.sources.reduce((s, x) => s + x.qty, 0) - 500) < 1e-6);
    check("and is stamped with the customer as owner", first500.ownerPartyId === customerId);

    // ── planner modes: combine, full loads first, keep lots apart ──
    const rc3 = await O.postClientReceipt(orgId, { partyId: customerId, receivedDate: "2026-12-21", lines: [
      { itemId: item.id, qty: 700, sourceLotNo: `AP1-${stamp}` }, { itemId: item.id, qty: 300, sourceLotNo: `AP2-${stamp}` }] }, null);
    receiptIds.push(rc3.id); lotIds.push(...rc3.lots.map(l => l.id));
    const ids3 = rc3.lots.map(l => l.id);
    const even = await B.suggestLoads(orgId, { lotIds: ids3, workCentreId: big.id, mode: "even" });
    check("even mode combines both lots: 1,000 on a 500 machine is two loads of 500", even.loads.length === 2 && even.loads.every(q => q === 500), JSON.stringify(even.loads));
    const full = await B.suggestLoads(orgId, { lotIds: ids3, workCentreId: small.id, mode: "fill" });
    check("full-loads-first on a 200 machine is five full loads", full.loads.length === 5 && full.loads.every(q => q === 200), JSON.stringify(full.loads));
    const apart = await B.suggestLoads(orgId, { lotIds: ids3, workCentreId: big.id, mode: "apart" });
    check("keep-apart plans each lot on its own: 700 -> 350+350, 300 -> 300", JSON.stringify([...apart.loads].sort((x, y) => x - y)) === "[300,350,350]", JSON.stringify(apart.loads));
    check("and no suggested load mixes lots", apart.sources.every((s, i) => s.length === 1 && s[0].lotId === apart.loadLots[i]));
    const wrongLot = await refused(B.createLoads(orgId, { lotIds: [ids3[0]], loads: [{ workCentreId: big.id, qty: 5, lotId: ids3[1] }] }, null));
    check("a load keyed to a lot that is not being planned is refused", !!wrongLot && /not one of the lots/.test(wrongLot), wrongLot ?? "");
    const made3 = await B.createLoads(orgId, { lotIds: ids3, loads: apart.loads.map((q, i) => ({ workCentreId: big.id, qty: q, lotId: apart.loadLots[i] })) }, null);
    check("loads keyed to a lot draw only from that lot", made3.loads.every((l, i) => l.sources.length === 1 && l.sources[0].lotId === apart.loadLots[i]));
    const overKeyed = await refused(B.createLoads(orgId, { lotIds: ids3, loads: [{ workCentreId: big.id, qty: 400, lotId: ids3[1] }] }, null));
    check("a keyed load cannot take more than its lot has free", !!overKeyed, overKeyed ?? "");

    // ── two plans at once for the same free quantity ──
    const rc2 = await O.postClientReceipt(orgId, { partyId: customerId, receivedDate: "2026-12-21", lines: [{ itemId: item.id, qty: 400, sourceLotNo: `RACE-${stamp}` }] }, null);
    receiptIds.push(rc2.id); lotIds.push(...rc2.lots.map(l => l.id));
    const race = await Promise.allSettled([
      B.createLoads(orgId, { lotIds: [rc2.lots[0].id], loads: [{ workCentreId: big.id, qty: 400 }] }, null),
      B.createLoads(orgId, { lotIds: [rc2.lots[0].id], loads: [{ workCentreId: big.id, qty: 400 }] }, null),
    ]);
    const planned = (await B.plannedByLot(orgId, [rc2.lots[0].id])).get(rc2.lots[0].id) ?? 0;
    check("two simultaneous plans of one lot never over-book it", planned <= 400 + 1e-6 && race.filter(r => r.status === "fulfilled").length <= 1, `${planned} · ${race.map(r => r.status).join(",")}`);
  } finally {
    const batches = await db.select({ id: S.processBatches.id }).from(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), inArray(S.processBatches.workCentreId, wcIds)));
    if (batches.length) await db.delete(S.processBatches).where(inArray(S.processBatches.id, batches.map(b => b.id)));
    if (lotIds.length) {
      await db.delete(S.lotRelots).where(and(eq(S.lotRelots.orgId, orgId), or(inArray(S.lotRelots.fromLotId, lotIds), inArray(S.lotRelots.toLotId, lotIds))));
      await db.delete(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), inArray(S.inventoryMovements.lotId, lotIds)));
      await db.delete(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), inArray(S.inventoryLots.id, lotIds)));
    }
    if (receiptIds.length) await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.id, receiptIds));
    if (wcIds.length) await db.delete(S.workCentres).where(inArray(S.workCentres.id, wcIds));
    await V.recalcItemCache(orgId, item.id);
    console.log("cleaned up");
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
