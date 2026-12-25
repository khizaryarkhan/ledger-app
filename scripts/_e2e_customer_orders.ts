/**
 * Dev-database check of customer orders (0185): entering a colour breakdown, receiving part of it, the lab dip answered before and after
 * the dye lot, changing and closing the order, and that nothing reaches the ledger. Cleans up.
 *
 *   npx tsx scripts/_e2e_customer_orders.ts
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
  const O = await import("../lib/dyeing/orders-server");
  const R = await import("../lib/dyeing/receiving-server");
  const H = await import("../lib/dyeing/shades-server");
  const D = await import("../lib/dyeing/dye-lot-server");
  const J = await import("../lib/dyeing/job-flow-server");
  const Own = await import("../lib/dyeing/owned-stock-server");

  const [org, other] = await db.select({ id: S.organisations.id }).from(S.organisations).limit(2);
  const orgId = org.id, stamp = Date.now(), items: string[] = [], people: string[] = [];
  const journals = async () => Number((await db.select({ n: sql<number>`count(*)::int` }).from(S.journalEntries).where(eq(S.journalEntries.orgId, orgId)))[0].n);
  const material = async (name: string) => {
    const [i] = await db.insert(S.apItems).values({ orgId, source: "native", name: `${name} ${stamp}`, customerMaterial: true, productType: "RawMaterial", baseUom: "kg", status: "Active", materialSpec: { type: "fabric" } } as any).returning({ id: S.apItems.id });
    items.push(i.id); return i.id;
  };
  const customer = async (name: string) => {
    const [p] = await db.insert(S.parties).values({ orgId, partyType: "customer", name: `${name} ${stamp}` } as any).returning({ id: S.parties.id });
    people.push(p.id); return p.id;
  };
  const shade = async (partyId: string, name: string) => (await H.createShade(orgId, { partyId, name, depth: "dark", confirmSimilar: true }, null)).shade!.id;

  try {
    const before = await journals();
    const [partyId, stranger] = [await customer("E2E Order Customer"), await customer("E2E Order Other")];
    const [jersey, rib] = [await material("E2E jersey"), await material("E2E rib")];
    const [navy, white, foreign] = [await shade(partyId, "E2E Navy"), await shade(partyId, "E2E White"), await shade(stranger, "E2E Red")];
    const base = {
      partyId, customerRef: `PDO ${stamp}`, orderDate: "2026-12-20", expectedDate: "2027-01-10",
      fabrics: [{ itemId: jersey, reqGsm: 180, reqWidth: 60, processes: ["Reactive"], styleNo: "ST-1" }, { itemId: rib }],
      colours: [{ shadeId: navy, labDip: "pending", kg: [400, 40] }, { shadeId: white, kg: [200, null] }],
    };
    const wrong = await refused(O.createOrder(orgId, { ...base, colours: [{ shadeId: foreign, kg: [1, 1] }] }, null));
    check("another customer's shade is refused", /does not belong/.test(wrong), wrong);
    const { id, orderNo } = await O.createOrder(orgId, base, null);
    let o = await O.orderDetail(orgId, id);
    const colour = (name: string) => o.colours.find(c => c.shade === name)!;
    const cell = (name: string, itemId: string) => colour(name).lines.find(l => o.fabrics.find(f => f.id === l.fabricId)!.itemId === itemId)!;
    check("the breakdown is kept, blank cells left out", o.total.ordered === 640 && colour("E2E Navy").lines.length === 2 && colour("E2E White").lines.length === 1, `${orderNo} ${o.total.ordered}`);
    check("the colour starts with its lab dip", colour("E2E Navy").steps.map(s => s.action).join() === "labdip,receive" && o.tab === "waiting");
    const dup = await refused(O.createOrder(orgId, { ...base, customerRef: `pdo${stamp}` }, null));
    check("the same customer order number is refused", /already has an order/.test(dup), dup);
    const board = async () => (await J.jobBoard(orgId, false)).ordered.filter(x => x.orderId === id);
    check("both colours stand in the board's first column", (await board()).map(x => x.toCome).sort((a, b) => a - b).join() === "200,440");

    // ── receiving against it ──
    const open = await O.openOrderLines(orgId, partyId);
    check("receiving offers the three lines with what the order says", open.length === 3 && open[0].reqGsm === 180 && open[0].styleNo === "ST-1" && open[0].expectedDate === "2027-01-10");
    const gate = (no: string, lines: object[]) => R.receiveGatePass(orgId, { partyId, gatePassNo: `${no}-${stamp}`, gatePassDate: "2026-12-22", receivedDate: "2026-12-22", lines } as any, null);
    const goods = (orderLineId: string | null, itemId: string, shadeId: string, kg: number) => ({ orderLineId, itemId, shadeId, processes: ["Reactive"], method: "total", rollsGate: 10, weightGate: kg, rollsReceived: 10, weightReceived: kg });
    const navyJersey = cell("E2E Navy", jersey).id;
    const bad = await refused(gate("X", [goods(navyJersey, jersey, white, 100)]));
    check("goods of another shade cannot go on that order line", /not the one on order/.test(bad), bad);
    const first = await gate("A", [goods(navyJersey, jersey, navy, 250)]);
    o = await O.orderDetail(orgId, id);
    check("part received", colour("E2E Navy").state === "part" && cell("E2E Navy", jersey).toCome === 150 && o.receipts.length === 1 && o.receipts[0].kg === 250);
    check("the goods here can become a dye lot", colour("E2E Navy").steps.map(s => s.action).join() === "labdip,lot,receive");

    const [lot1] = await db.select({ id: S.inventoryLots.id }).from(S.inventoryLots).where(eq(S.inventoryLots.sourceId, first.id));
    const wait = (await D.waitingLines(orgId)).find(l => l.lotId === lot1.id)!;
    check("a waiting line names its order", wait.order?.no === orderNo && wait.order?.labDip === "pending");
    const dl = await D.createDyeLot(orgId, { dyeLotNo: `CO ${stamp}`, lines: [{ lotId: lot1.id, rolls: 10, kg: 250 }] }, null);
    const flow = async (x: string) => (await J.jobFlowOf(orgId, x));
    check("the dye lot takes the order's pending lab dip", (await D.dyeLotDetail(orgId, dl.id)).labDip === "pending");
    check("the dye lot names its order", (await flow(dl.id)).orders[0]?.no === orderNo);
    const answered = await O.setLabDip(orgId, id, colour("E2E Navy").id, "approved", "2026-12-23");
    const after = await db.select().from(S.dyeLots).where(eq(S.dyeLots.id, dl.id));
    check("approving on the order releases the dye lot", answered.dyeLotsReleased === 1 && after[0].labDip === "approved" && after[0].labDipApprovedOn === "2026-12-23");
    o = await O.orderDetail(orgId, id);
    check("goods in a lot are no longer loose", cell("E2E Navy", jersey).inLots === 250 && colour("E2E Navy").steps.map(s => s.action).join() === "receive" && colour("E2E Navy").dyeLots[0]?.id === dl.id);

    // The other way round, with the dye lot typed at the gate.
    await O.setLabDip(orgId, id, colour("E2E White").id, "pending", "2026-12-23");
    await gate("B", [{ ...goods(cell("E2E White", jersey).id, jersey, white, 205), dyeLotNo: `CO2 ${stamp}` }]);
    const [typed] = await db.select().from(S.dyeLots).where(and(eq(S.dyeLots.orgId, orgId), eq(S.dyeLots.dyeLotNo, `CO2 ${stamp}`)));
    check("a dye lot typed at receiving also takes the pending dip", typed.labDip === "pending");
    await D.updateDyeLot(orgId, typed.id, { labDip: "approved", today: "2026-12-24" });
    o = await O.orderDetail(orgId, id);
    check("approving on the dye lot answers the order", colour("E2E White").labDip === "approved" && colour("E2E White").labDipApprovedOn === "2026-12-24");
    check("an overage is counted, not hidden", colour("E2E White").total.received === 205 && colour("E2E White").toCome === 0 && colour("E2E White").state === "work");

    // ── changing it ──
    const form = (more: object = {}) => ({
      partyId, customerRef: o.customerRef, orderDate: o.orderDate, expectedDate: o.expectedDate, updatedAt: o.updatedAt,
      fabrics: o.fabrics.map(f => ({ ...f })), colours: o.colours.map(c => ({ id: c.id, shadeId: c.shadeId, expectedDate: c.ownDate, kg: o.fabrics.map(f => c.lines.find(l => l.fabricId === f.id)?.ordered ?? null) })), ...more,
    });
    const gone = await refused(O.updateOrder(orgId, id, form({ colours: form().colours.filter((c: any) => c.shadeId !== white) })));
    check("a colour with fabric here cannot be removed", /has arrived/.test(gone), gone);
    const reshade = await refused(O.updateOrder(orgId, id, form({ colours: form().colours.map((c: any) => (c.shadeId === navy ? { ...c, shadeId: white } : { ...c, shadeId: navy })) })));
    check("its shade cannot change either", /shade is fixed/.test(reshade), reshade);
    const next = form(); (next.colours[0] as any).kg = [500, null];
    const stale = form();
    await O.updateOrder(orgId, id, { ...next, fabrics: [next.fabrics[0]], colours: next.colours.map((c: any) => ({ ...c, kg: [c.kg[0]] })) });
    const was = o; o = await O.orderDetail(orgId, id);
    check("kg changes and an unused fabric goes, line ids kept", o.fabrics.length === 1 && cell("E2E Navy", jersey).ordered === 500 && cell("E2E Navy", jersey).id === navyJersey && cell("E2E Navy", jersey).received === 250);
    check("the lab dip is not touched by the form", colour("E2E Navy").labDip === "approved");
    const late = await refused(O.updateOrder(orgId, id, stale));
    check("a form opened before that change is refused", /Someone else changed/.test(late) && was.updatedAt !== o.updatedAt, late);
    const race = await Promise.all([O.updateOrder(orgId, id, form()).then(() => "ok", () => "no"), O.updateOrder(orgId, id, form()).then(() => "ok", () => "no")]);
    check("two saves at once: one stands", race.sort().join() === "no,ok", race.join());

    // ── two orders in one dye lot ──
    const two: string[] = [];
    for (const n of ["M1", "M2"]) two.push((await O.createOrder(orgId, { ...base, customerRef: `${n} ${stamp}`, fabrics: [base.fabrics[0]], colours: [{ shadeId: navy, labDip: "pending", kg: [50] }] }, null)).id);
    const [m1, m2] = [await O.orderDetail(orgId, two[0]), await O.orderDetail(orgId, two[1])];
    const both = await gate("M", [goods(m1.colours[0].lines[0].id, jersey, navy, 50), goods(m2.colours[0].lines[0].id, jersey, navy, 50)]);
    const parts = await db.select({ id: S.inventoryLots.id }).from(S.inventoryLots).where(eq(S.inventoryLots.sourceId, both.id));
    const Merge = await import("../lib/dyeing/merge-server");
    const noMerge = await refused(Merge.mergeLots(orgId, { date: "2026-12-24", sources: parts.map(p => ({ lotId: p.id, qty: 50 })) }, null));
    check("lots of different orders cannot be merged", /different customer orders/.test(noMerge), noMerge);
    const joint = await D.createDyeLot(orgId, { dyeLotNo: `CO3 ${stamp}`, lines: parts.map(p => ({ lotId: p.id, rolls: 10, kg: 50 })) }, null);
    const dipOf = async () => (await D.dyeLotDetail(orgId, joint.id)).labDip;
    await O.setLabDip(orgId, two[0], m1.colours[0].id, "approved", "2026-12-24");
    const half = await dipOf();
    await O.setLabDip(orgId, two[1], m2.colours[0].id, "approved", "2026-12-24");
    const whole = await dipOf();
    await O.setLabDip(orgId, two[1], m2.colours[0].id, "pending", "2026-12-24");
    check("a shared dye lot waits for both orders, and waits again when one is taken back", half === "pending" && whole === "approved" && await dipOf() === "pending", `${half} ${whole}`);
    await D.updateDyeLot(orgId, joint.id, { labDip: "approved", today: "2026-12-24" });
    check("approving on the dye lot states it for both orders", (await O.orderDetail(orgId, two[1])).colours[0].labDip === "approved");
    const fresh = await O.createOrder(orgId, { ...base, customerRef: `RS ${stamp}`, fabrics: [base.fabrics[0]], colours: [{ shadeId: navy, labDip: "approved", kg: [50] }] }, null);
    const f1 = await O.orderDetail(orgId, fresh.id);
    await O.updateOrder(orgId, fresh.id, { ...base, customerRef: f1.customerRef, updatedAt: f1.updatedAt, fabrics: f1.fabrics, colours: [{ id: f1.colours[0].id, shadeId: white, labDip: "approved", kg: [50] }] });
    const f2 = await O.orderDetail(orgId, fresh.id);
    check("another shade does not keep the old approval", f2.colours[0].shadeId === white && f2.colours[0].labDip === "pending" && f2.total.ordered === 50);

    // ── closing and cancelling ──
    const no = await refused(O.setOrderStatus(orgId, id, "Cancelled"));
    check("an order with fabric here cannot be cancelled", /cannot be cancelled/.test(no), no);
    await O.setOrderStatus(orgId, id, "Closed");
    o = await O.orderDetail(orgId, id);
    check("closed: nothing more is expected", o.toCome === 0 && o.tab === "work" && (await board()).length === 0 && !(await O.openOrderLines(orgId, partyId)).some(l => l.orderId === id));
    const shut = await refused(gate("C", [goods(navyJersey, jersey, navy, 50)]));
    check("nothing more is received against a closed order", /is closed/.test(shut), shut);
    await O.setOrderStatus(orgId, id, "Open");
    const spare = await O.createOrder(orgId, { ...base, customerRef: `SPARE ${stamp}` }, null);
    await O.setOrderStatus(orgId, spare.id, "Cancelled");
    const again = await O.createOrder(orgId, { ...base, customerRef: `SPARE ${stamp}` }, null);
    const back = await refused(O.setOrderStatus(orgId, spare.id, "Open"));
    check("a cancelled number can be used again, and then the old order cannot reopen", !!again.id && /already has an order/.test(back), back);

    const extra = await gate("D", [goods(navyJersey, jersey, navy, 100)]);
    const at = async () => (await O.orderDetail(orgId, id)).colours.find(c => c.shade === "E2E Navy")!.total.received;
    const more = await at();
    await Own.voidClientReceipt(orgId, extra.id);
    check("voiding a receipt takes it off the order", more === 350 && await at() === 250, `${more}`);
    const hidden = await refused(O.orderDetail(other.id, id));
    check("another organisation cannot see the order", /not found/.test(hidden));
    check("nothing posted to the books", (await journals()) === before);
  } finally {
    if (items.length) {
      await db.delete(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), inArray(S.inventoryMovements.itemId, items)));
      await db.delete(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), inArray(S.inventoryLots.itemId, items)));
    }
    if (people.length) {
      await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.partyId, people));
      await db.delete(S.dyeLots).where(inArray(S.dyeLots.partyId, people));
      await db.delete(S.dyeOrders).where(inArray(S.dyeOrders.partyId, people));
      await db.delete(S.shades).where(inArray(S.shades.partyId, people));
      await db.delete(S.parties).where(inArray(S.parties.id, people));
    }
    if (items.length) await db.delete(S.apItems).where(inArray(S.apItems.id, items));
    console.log("cleaned up");
  }
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
