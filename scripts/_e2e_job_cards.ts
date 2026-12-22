/**
 * Dev-database check of job cards (0171): saved at goods-in, carried by re-lot and merge, shown on the dashboard,
 * and gone with a voided receipt. Creates its own receipts and lots and removes them. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_job_cards.ts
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
  const M = await import("../lib/dyeing/merge-server");
  const J = await import("../lib/dyeing/job-cards-server");
  const D = await import("../lib/dyeing/dyehouse-server");
  const { kindOf } = await import("../lib/inventory/item-kinds");

  const stockable = (await db.select().from(S.apItems)).filter(i => kindOf(i.productType).tracked);
  let orgId = "", item: (typeof stockable)[number] | undefined, customerId = "";
  for (const it of stockable) {
    const [c] = await db.select().from(S.parties).where(and(eq(S.parties.orgId, it.orgId), eq(S.parties.partyType, "customer"))).limit(1);
    if (c) { orgId = it.orgId; item = it; customerId = c.id; break; }
  }
  if (!item) throw new Error("No org on dev with a stocked item and a customer");

  const lotIds: string[] = [];
  const receiptIds: string[] = [];
  const stamp = Date.now();
  try {
    const bad = await refused(O.postClientReceipt(orgId, {
      partyId: customerId, receivedDate: "2026-12-22",
      lines: [{ itemId: item.id, qty: 5, sourceLotNo: `J-BAD-${stamp}`, promisedDate: "2026-12-01" }],
    }, null));
    check("a promise before the goods arrived is refused", !!bad && /before the goods arrived/.test(bad), bad ?? "accepted");

    const rc = await O.postClientReceipt(orgId, {
      partyId: customerId, receivedDate: "2026-12-22",
      lines: [
        { itemId: item.id, qty: 100, sourceLotNo: `J-A-${stamp}`, shade: "Navy", wash: "Soft", promisedDate: "2026-12-23" },
        { itemId: item.id, qty: 40, sourceLotNo: `J-B-${stamp}`, shade: "Navy", promisedDate: "2026-12-28" },
      ],
    }, null);
    receiptIds.push(rc.id);
    lotIds.push(...rc.lots.map(l => l.id));
    const rows = await db.select({ id: S.inventoryLots.id, src: S.inventoryLots.sourceLotNo }).from(S.inventoryLots).where(inArray(S.inventoryLots.id, lotIds));
    const a = rows.find(l => l.src === `J-A-${stamp}`)!, b = rows.find(l => l.src === `J-B-${stamp}`)!;
    const saved = await J.cardsByLot(orgId, [a.id, b.id]);
    check("each line's card lands on its own lot", saved.get(a.id)?.wash === "Soft" && saved.get(b.id)?.promisedDate === "2026-12-28", JSON.stringify([...saved.values()]));

    const rl = await O.relotLot(orgId, { lotId: a.id, date: "2026-12-22", targets: [{ qty: 30 }] }, null);
    lotIds.push(...rl.lots.map(l => l.id));
    const carried = (await J.cardsByLot(orgId, [rl.lots[0].id])).get(rl.lots[0].id);
    check("a re-lot carries the card", carried?.shade === "Navy" && carried?.promisedDate === "2026-12-23", JSON.stringify(carried));

    await J.setJobCard(orgId, rl.lots[0].id, { shade: "Red", promisedDate: "2026-12-30" }, null);
    check("a card can be changed", (await J.cardsByLot(orgId, [rl.lots[0].id])).get(rl.lots[0].id)?.shade === "Red");

    const mg = await M.mergeLots(orgId, { date: "2026-12-22", sources: [{ lotId: rl.lots[0].id, qty: 30 }, { lotId: b.id, qty: 40 }] }, null);
    lotIds.push(mg.lot.id);
    const merged = (await J.cardsByLot(orgId, [mg.lot.id])).get(mg.lot.id);
    check("a merge drops differing shades and keeps the earliest promise", merged?.shade === null && merged?.promisedDate === "2026-12-28", JSON.stringify(merged));

    const dash = await D.dyehouseDashboard(orgId, "2026-12-22", 0);
    const risk = dash.promises.find(p => p.lotId === a.id);
    check("the dashboard names the lot due soon and not yet planned", risk?.risk === "soon" && risk.stands === "Not planned", JSON.stringify(risk));

    await J.setJobCard(orgId, a.id, {}, null);
    check("clearing every field removes the card", !(await J.cardsByLot(orgId, [a.id])).has(a.id));

    const rc2 = await O.postClientReceipt(orgId, { partyId: customerId, receivedDate: "2026-12-22", lines: [{ itemId: item.id, qty: 7, sourceLotNo: `J-V-${stamp}`, shade: "Green" }] }, null);
    receiptIds.push(rc2.id); lotIds.push(...rc2.lots.map(l => l.id));
    await O.voidClientReceipt(orgId, rc2.id);
    check("a voided receipt takes its card with it", (await J.cardsByLot(orgId, rc2.lots.map(l => l.id))).size === 0);
  } finally {
    if (lotIds.length) {
      await db.delete(S.lotRelots).where(and(eq(S.lotRelots.orgId, orgId), or(inArray(S.lotRelots.fromLotId, lotIds), inArray(S.lotRelots.toLotId, lotIds))));
      await db.delete(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), inArray(S.inventoryMovements.lotId, lotIds)));
      await db.delete(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), inArray(S.inventoryLots.id, lotIds)));
    }
    if (receiptIds.length) await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.id, receiptIds));
    await V.recalcItemCache(orgId, item.id);
    console.log("cleaned up");
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
