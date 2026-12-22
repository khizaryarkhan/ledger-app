/**
 * Dev-database check of roll lists (0172): goods weighed at goods-in, batches made of whole rolls, rolls freed by a
 * cancelled batch, and the guards. Creates its own receipt, machine and batches and removes them. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_rolls.ts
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
  const V = await import("../lib/inventory/valuation");
  const O = await import("../lib/dyeing/owned-stock-server");
  const B = await import("../lib/dyeing/batches-server");
  const R = await import("../lib/dyeing/rolls-server");
  const { kindOf } = await import("../lib/inventory/item-kinds");

  const stockable = (await db.select().from(S.apItems)).filter(i => kindOf(i.productType).tracked);
  let orgId = "", item: (typeof stockable)[number] | undefined, customerId = "";
  for (const it of stockable) {
    const [c] = await db.select().from(S.parties).where(and(eq(S.parties.orgId, it.orgId), eq(S.parties.partyType, "customer"))).limit(1);
    if (c) { orgId = it.orgId; item = it; customerId = c.id; break; }
  }
  if (!item) throw new Error("No org on dev with a stocked item and a customer");

  const lotIds: string[] = [], receiptIds: string[] = [], batchIds: string[] = [];
  const stamp = Date.now();
  let machineId = "";
  try {
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E rolls ${stamp}`, status: "Active", maxLoad: "100", loadUom: item.baseUom } as any).returning({ id: S.workCentres.id });
    machineId = wc.id;

    const rc = await O.postClientReceipt(orgId, {
      partyId: customerId, receivedDate: "2026-12-22",
      lines: [{ itemId: item.id, sourceLotNo: `R-${stamp}`, rolls: "R1=40 30 30 25 25" }],
    }, null);
    receiptIds.push(rc.id); lotIds.push(...rc.lots.map(l => l.id));
    const lotId = lotIds[0];
    const [lot] = await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, lotId));
    check("quantity and package count come from the roll list", Number(lot.origQty) === 150 && Number(lot.packageCount) === 5, `${lot.origQty} / ${lot.packageCount}`);

    const s = await B.suggestLoads(orgId, { lotIds: [lotId], workCentreId: machineId }) as any;
    check("the suggestion is whole rolls within the machine", s.byRolls === true && s.loads.every((q: number) => q <= 100) && s.loads.reduce((a: number, b: number) => a + b, 0) === 150, JSON.stringify(s.loads));

    const noRolls = await refused(B.createLoads(orgId, { lotIds: [lotId], loads: [{ workCentreId: machineId, qty: 75 }] }, null));
    check("a listed lot cannot be planned by quantity", !!noRolls && /roll by roll/.test(noRolls), noRolls ?? "accepted");

    const made = await B.createLoads(orgId, { lotIds: [lotId], loads: s.loads.map((q: number, i: number) => ({ workCentreId: machineId, qty: q, rollIds: s.rollLoads[i].rollIds })) }, null);
    batchIds.push(...made.loads.map(l => l.id));
    const after = await R.lotRollState(orgId, lotId);
    check("every roll is in a batch and nothing is free", after.rolls.every(r => !r.free && !!r.batchNo) && after.free === 0, `${after.free}`);

    const again = await refused(B.createLoads(orgId, { lotIds: [lotId], loads: [{ workCentreId: machineId, qty: 1, rollIds: s.rollLoads[0].rollIds }] }, null));
    check("a taken roll cannot be planned again", !!again, again ?? "accepted");

    await B.setLoadStatus(orgId, batchIds[0], "Cancelled");
    const freed = await R.lotRollState(orgId, lotId);
    check("cancelling a batch frees its rolls", freed.rolls.filter(r => r.free).length === s.rollLoads[0].rollIds.length);

    const relot = await refused(O.relotLot(orgId, { lotId, date: "2026-12-22", targets: [{ qty: 10 }] }, null));
    check("a listed lot cannot be converted", !!relot && /roll by roll/.test(relot), relot ?? "accepted");

    const wrong = await refused(R.setLotRolls(orgId, lotId, "10 10"));
    check("a list that does not add up is refused", !!wrong && /add up to/.test(wrong), wrong ?? "accepted");
    const cleared = await R.setLotRolls(orgId, lotId, "");
    check("clearing removes free rolls and keeps the ones in batches", cleared.rolls.length > 0 && cleared.rolls.every(r => !r.free));
  } finally {
    if (batchIds.length) await db.delete(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), inArray(S.processBatches.id, batchIds)));
    if (lotIds.length) {
      await db.delete(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), inArray(S.inventoryMovements.lotId, lotIds)));
      await db.delete(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), inArray(S.inventoryLots.id, lotIds)));
    }
    if (receiptIds.length) await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.id, receiptIds));
    if (machineId) await db.delete(S.workCentres).where(eq(S.workCentres.id, machineId));
    await V.recalcItemCache(orgId, item.id);
    console.log("cleaned up");
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
