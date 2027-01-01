/**
 * Dev-database check of samples and fabric tests (0187): a sample whose fabric is not known is tested and corrected, a received lot is moved
 * to the fabric the lab found (with its stock movement and its order line), and everything that must be refused is. Cleans up.
 *
 *   npx tsx scripts/_e2e_samples.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => "", (e: any) => String(e?.message ?? e));

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { and, eq, inArray, sql } = await import("drizzle-orm");
  const X = await import("../lib/dyeing/samples-server");
  const O = await import("../lib/dyeing/orders-server");
  const R = await import("../lib/dyeing/receiving-server");
  const H = await import("../lib/dyeing/shades-server");
  const D = await import("../lib/dyeing/dye-lot-server");
  const Own = await import("../lib/dyeing/owned-stock-server");
  const { itemReferences } = await import("../lib/inventory/references");

  const [org, other] = await db.select({ id: S.organisations.id }).from(S.organisations).limit(2);
  const orgId = org.id, stamp = Date.now(), items: string[] = [], people: string[] = [];
  const journals = async () => Number((await db.select({ n: sql<number>`count(*)::int` }).from(S.journalEntries).where(eq(S.journalEntries.orgId, orgId)))[0].n);
  const material = async (name: string, status = "Active") => {
    const [i] = await db.insert(S.apItems).values({ orgId, source: "native", name: `${name} ${stamp}`, customerMaterial: true, productType: "RawMaterial", baseUom: "kg", status, materialSpec: { type: "fabric", fibres: [] } } as any).returning({ id: S.apItems.id });
    items.push(i.id); return i.id;
  };
  const customer = async (name: string) => {
    const [p] = await db.insert(S.parties).values({ orgId, partyType: "customer", name: `${name} ${stamp}` } as any).returning({ id: S.parties.id });
    people.push(p.id); return p.id;
  };
  const shade = async (partyId: string, name: string) => (await H.createShade(orgId, { partyId, name, depth: "dark", confirmSimilar: true }, null)).shade!.id;
  const found = (itemId: string, more: object = {}) => ({ testDate: "2026-12-29", testedBy: "Lab", gsm: 182, fibres: [{ fibre: "Cotton", pct: 95 }, { fibre: "Elastane", pct: 5 }], itemId, ...more });

  try {
    const before = await journals();
    const [partyId, stranger] = [await customer("E2E Sample Customer"), await customer("E2E Sample Other")];
    const [jersey, rib, off] = [await material("E2E s-jersey"), await material("E2E s-rib"), await material("E2E s-off", "Inactive")];
    const [navy, foreign] = [await shade(partyId, "E2E S Navy"), await shade(stranger, "E2E S Red")];

    // ── a sample ──
    const { id, sampleNo } = await X.createSample(orgId, { partyId, receivedDate: "2026-12-29", colour: "Bottle green", statedFabric: "cotton jersey?", grams: 40 }, null);
    let s = await X.sampleDetail(orgId, id);
    check("received with the fabric not known", s.stage === "test" && s.itemId === null && s.statedFabric === "cotton jersey?", sampleNo);
    const wrong = await refused(X.createSample(orgId, { grams: 10, partyId, receivedDate: "2026-12-29", shadeId: foreign }, null));
    check("another customer's shade is refused", /does not belong/.test(wrong), wrong);
    await X.updateSample(orgId, id, { grams: 10, receivedDate: "2026-12-29", shadeId: navy, statedFabric: "cotton jersey?", itemId: jersey });
    s = await X.sampleDetail(orgId, id);
    check("the store may still name the fabric and shade", s.itemId === jersey && s.receivedItemId === jersey && s.colour === "E2E S Navy");
    const inactive = await refused(X.testSample(orgId, id, found(off), null));
    check("a fabric that is switched off is refused", /switched off/.test(inactive), inactive);
    const t1 = await X.testSample(orgId, id, found(rib), null);
    s = await X.sampleDetail(orgId, id);
    check("the lab corrects it, and what the store took it for stays", t1.changed && s.itemId === rib && s.receivedItemId === jersey && s.stage === "formula" && !!s.history[0].before);
    await X.updateSample(orgId, id, { grams: 10, receivedDate: "2026-12-29", shadeId: navy, itemId: jersey, note: "edited" });
    s = await X.sampleDetail(orgId, id);
    check("an edit after the test cannot change the tested fabric", s.itemId === rib && s.note === "edited");
    await X.testSample(orgId, id, found(rib, { gsm: 185 }), null);
    s = await X.sampleDetail(orgId, id);
    check("a second test is a new revision and the first stays", s.history.map(h => h.revision).join() === "2,1" && s.history[1].figures.gsm === 182);
    const race = await Promise.all([1, 2].map(() => refused(X.testSample(orgId, id, found(jersey), null))));
    const after = await X.sampleDetail(orgId, id);
    check("two tests saved at once: only one stands", race.filter(r => r === "").length === 1 && after.history.length === 3, race.join(" | "));
    check("cancelling needs a reason", /Say why/.test(await refused(X.setSampleStatus(orgId, id, "Cancelled", ""))));
    check("nothing was sent, so it is cancelled and never closed", /Cancel the sample instead/.test(await refused(X.setSampleStatus(orgId, id, "Closed", "done"))));
    await X.setSampleStatus(orgId, id, "Cancelled", "E2E");
    check("a cancelled sample takes no test", /Reopen it/.test(await refused(X.testSample(orgId, id, found(rib), null))));
    const ref = await X.createSample(orgId, { partyId, receivedDate: "2026-12-29", hasFabric: false, colour: "Swatch 12" }, null);
    check("a colour reference has nothing to test", (await X.sampleDetail(orgId, ref.id)).stage === "formula" && /no fabric to test/.test(await refused(X.testSample(orgId, ref.id, found(rib), null))));
    check("another organisation sees none of it", /not found/.test(await refused(X.sampleDetail(other.id, id))) && !(await X.listSamples(other.id)).some(x => x.id === id));
    check("a fabric a sample points at cannot be deleted", (await itemReferences(orgId, rib)).some(b => b.label === "samples" || b.label === "fabric tests"));

    // ── a received lot ──
    const order = await O.createOrder(orgId, { partyId, customerRef: `S ${stamp}`, orderDate: "2026-12-20", fabrics: [{ itemId: jersey, reqGsm: 160, styleNo: "A" }, { itemId: rib, reqGsm: 240, styleNo: "B", reqWidth: 34, reqWidthForm: "tube" }], colours: [{ shadeId: navy, kg: [400, 100] }] }, null);
    const lines = await O.openOrderLines(orgId, partyId), jerseyLine = lines.find(l => l.itemId === jersey)!.id, ribLine = lines.find(l => l.itemId === rib)!.id;
    const goods = async (no: string) => {
      const r = await R.receiveGatePass(orgId, { partyId, gatePassNo: `${no}-${stamp}`, gatePassDate: "2026-12-29", receivedDate: "2026-12-29",
        lines: [{ orderLineId: jerseyLine, itemId: jersey, shadeId: navy, reqGsm: 160, styleNo: "A", method: "total", rollsGate: 5, weightGate: 100, rollsReceived: 5, weightReceived: 100 }] } as any, null);
      return { receiptId: r.id, lotId: r.lots[0].id };
    };
    const a = await goods("A"), b = await goods("B");
    const lotOf = async (lotId: string) => (await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, lotId)))[0];
    const noChoice = await refused(X.testLot(orgId, a.lotId, found(rib), null));
    check("goods on an order: the lab must say where they belong now", /Choose the order line/.test(noChoice), noChoice);
    check("a line for another fabric is refused", /not for this fabric/.test(await refused(X.testLot(orgId, a.lotId, found(rib, { orderLineId: jerseyLine }), null))));
    check("nothing was changed by the refusals", (await lotOf(a.lotId)).itemId === jersey && (await X.lotTestState(orgId, a.lotId)).history.length === 0);
    await X.testLot(orgId, a.lotId, found(rib, { orderLineId: ribLine }), null);
    const moves = await db.select().from(S.inventoryMovements).where(eq(S.inventoryMovements.lotId, a.lotId));
    const got = new Map((await O.openOrderLines(orgId, partyId)).map(l => [l.id, l.received]));
    check("the lot, its movement and its order line moved together", (await lotOf(a.lotId)).itemId === rib && moves.every(m => m.itemId === rib) && got.get(ribLine) === 100 && got.get(jerseyLine) === 100);
    const [asks] = await db.select().from(S.lotReceiving).where(eq(S.lotReceiving.lotId, a.lotId));
    check("the goods now carry what the new line asks for", Number(asks.reqGsm) === 240 && asks.styleNo === "B" && Number(asks.reqWidth) === 34 && asks.reqWidthForm === "tube");
    const st = await X.lotTestState(orgId, a.lotId);
    check("the history says what it was received as", st.history[0].before?.startsWith("E2E s-jersey") === true && st.itemId === rib);
    await X.testLot(orgId, a.lotId, found(jersey, { offOrder: true }), null);
    check("taken off the order when no line fits", (await X.lotTestState(orgId, a.lotId)).order === null);

    const dl = await D.createDyeLot(orgId, { dyeLotNo: `S ${stamp}`, lines: [{ lotId: b.lotId, rolls: 2, kg: 40 }] }, null);
    const used = await refused(X.testLot(orgId, b.lotId, found(rib, { orderLineId: ribLine }), null));
    check("goods in a dye lot keep their fabric", /in dye lot/.test(used) && (await lotOf(b.lotId)).itemId === jersey, used);
    await db.update(S.apItems).set({ status: "Inactive" }).where(eq(S.apItems.id, jersey));
    await X.testLot(orgId, b.lotId, found(jersey), null);
    await db.update(S.apItems).set({ status: "Active" }).where(eq(S.apItems.id, jersey));
    check("but the test itself is still recorded, even with that fabric switched off", (await X.lotTestState(orgId, b.lotId)).history.length === 1);
    check("another organisation cannot reach the lot", /not found/.test(await refused(X.testLot(other.id, a.lotId, found(rib), null))));
    await db.delete(S.dyeLotLines).where(eq(S.dyeLotLines.dyeLotId, dl.id)); await db.delete(S.dyeLots).where(eq(S.dyeLots.id, dl.id));
    await Own.voidClientReceipt(orgId, a.receiptId);
    check("a corrected receipt can still be voided", !(await lotOf(a.lotId)));
    await Own.voidClientReceipt(orgId, b.receiptId);
    void order;
    check("nothing was posted", (await journals()) === before);
  } finally {
    const orders = people.length ? await db.select({ id: S.dyeOrders.id }).from(S.dyeOrders).where(inArray(S.dyeOrders.partyId, people)) : [];
    const mine = people.length ? await db.select({ id: S.inventoryLots.id }).from(S.inventoryLots).where(inArray(S.inventoryLots.ownerPartyId, people)) : [];
    if (mine.length) {
      const ids = mine.map(m => m.id);
      await db.delete(S.dyeLotLines).where(inArray(S.dyeLotLines.lotId, ids));
      await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.lotId, ids));
      await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.id, ids));
    }
    if (people.length) {
      await db.delete(S.dyeSamples).where(and(eq(S.dyeSamples.orgId, orgId), inArray(S.dyeSamples.partyId, people)));
      await db.delete(S.dyeLots).where(inArray(S.dyeLots.partyId, people));
      if (orders.length) await db.delete(S.dyeOrders).where(inArray(S.dyeOrders.id, orders.map(o => o.id)));
      await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.partyId, people));
      await db.delete(S.shades).where(inArray(S.shades.partyId, people));
      await db.delete(S.parties).where(inArray(S.parties.id, people));
    }
    if (items.length) await db.delete(S.apItems).where(inArray(S.apItems.id, items));
  }
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
