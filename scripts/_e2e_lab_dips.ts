/**
 * Dev-database check of lab dips and colour approvals (0188): rounds keep their own amounts, one yes updates the formula, the approval, the
 * order colour and the dye lot together, a rib not covered keeps its colour waiting, and two people at once cannot both win. Cleans up.
 *
 *   npx tsx scripts/_e2e_lab_dips.ts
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
  const L = await import("../lib/dyeing/lab-dips-server");
  const O = await import("../lib/dyeing/orders-server");
  const R = await import("../lib/dyeing/receiving-server");
  const H = await import("../lib/dyeing/shades-server");
  const D = await import("../lib/dyeing/dye-lot-server");
  const C = await import("../lib/dyeing/approval-card-server");
  const P = await import("../lib/dyeing/planning-hints");
  const { itemReferences } = await import("../lib/inventory/references");

  const [org, other] = await db.select({ id: S.organisations.id }).from(S.organisations).limit(2);
  const orgId = org.id, stamp = Date.now(), items: string[] = [], people: string[] = [], day = "2026-12-29";
  const journals = async () => Number((await db.select({ n: sql<number>`count(*)::int` }).from(S.journalEntries).where(eq(S.journalEntries.orgId, orgId)))[0].n);
  const item = async (name: string, fabric: boolean) => {
    const [i] = await db.insert(S.apItems).values({ orgId, source: "native", name: `${name} ${stamp}`, customerMaterial: fabric, productType: "RawMaterial", baseUom: "kg", status: "Active" } as any).returning({ id: S.apItems.id });
    items.push(i.id); return i.id;
  };
  const [party] = await db.insert(S.parties).values({ orgId, partyType: "customer", name: `E2E Dip Customer ${stamp}` } as any).returning({ id: S.parties.id });
  const partyId = party.id; people.push(partyId);
  const shadeOf = async (name: string) => (await H.createShade(orgId, { partyId, name, depth: "dark", confirmSimilar: true }, null)).shade!.id;

  try {
    const before = await journals();
    const [body, rib, red, salt] = [await item("E2E d-body", true), await item("E2E d-rib", true), await item("E2E d-red", false), await item("E2E d-salt", false)];
    const navy = await shadeOf("E2E D Navy");
    const dip = (pct: number, more: object = {}) => ({ grams: 10, ratio: 20, lines: [{ itemId: red, basis: "pct_weight", amount: pct, stockPct: 1 }, { itemId: salt, basis: "per_litre", amount: 60, unit: "g" }], ...more });
    const sample = async (extra: object = {}, test = true) => {
      const s = await X.createSample(orgId, { grams: 10, partyId, receivedDate: "2026-12-01", colour: "Navy like swatch", itemId: body, ...extra }, null);
      if (test) await X.testSample(orgId, s.id, { testDate: "2026-12-02", gsm: 180, itemId: body }, null);
      return s;
    };

    // An order for body and rib in this shade, waiting for its lab dip, with body received and in a dye lot.
    const order = await O.createOrder(orgId, { partyId, customerRef: `D-${stamp}`, orderDate: "2026-12-01", fabrics: [{ itemId: body }, { itemId: rib }], colours: [{ shadeId: navy, labDip: "pending", kg: [100, 20] }] } as any, null);
    const line = (await O.openOrderLines(orgId, partyId)).find(l => l.itemId === body)!;
    await R.receiveGatePass(orgId, { partyId, receivedDate: "2026-12-10", gatePassNo: `D${stamp}`, gatePassDate: "2026-12-10", lines: [{ orderLineId: line.id, itemId: body, shadeId: navy, method: "each", rollsGate: 5, weightGate: 100, rollsReceived: 5, weightReceived: 100 }] } as any, null);
    const [lot] = await db.select({ id: S.inventoryLots.id }).from(S.inventoryLots).where(eq(S.inventoryLots.ownerPartyId, partyId));
    const made = await D.createDyeLot(orgId, { dyeLotNo: `D${stamp}`.slice(0, 20), lines: [{ lotId: lot.id, rolls: 5, kg: 100 }] } as any, null);
    const dyeLot = async () => (await db.select().from(S.dyeLots).where(eq(S.dyeLots.id, made.id)))[0];
    const colour = async () => (await O.orderDetail(orgId, order.id)).colours[0].labDip;
    check("the order colour and its dye lot wait", (await colour()) === "pending" && (await dyeLot()).labDip === "pending");

    // Rounds
    const untested = await sample({}, false);
    check("no dip before the fabric is tested", /Test the fabric first/.test(await refused(L.addDip(orgId, untested.id, dip(1), null))));
    const { id } = await sample();
    const d1 = await L.addDip(orgId, id, dip(1), null);
    check("a dyed dip waits to be sent", (await X.sampleDetail(orgId, id)).stage === "send", d1.name);
    check("nobody is reminded of what was not sent", /No lab dip waits/.test(await refused(L.needsAnswer(orgId, id))));
    await L.sendDips(orgId, id, "2026-12-05");
    check("once sent, the customer may be written to again, and only by us", (await refused(L.needsAnswer(orgId, id))) === "" && (await refused(L.needsAnswer(other.id, id))) !== "");
    check("then for the customer", (await X.sampleDetail(orgId, id)).stage === "answer");
    check("a sent dip cannot be removed", /is kept/.test(await refused(L.removeDip(orgId, d1.id))));
    await L.answerDip(orgId, d1.id, { decision: "Rejected", decidedOn: "2026-12-07", reason: "light" }, null);
    check("a no sends it back to the lab", (await X.sampleDetail(orgId, id)).stage === "formula");
    const d2a = await L.addDip(orgId, id, dip(1.5, { newRound: true, sentDate: "2026-12-08" }), null), d2b = await L.addDip(orgId, id, dip(1.8, { sentDate: "2026-12-08" }), null);
    const three = (await X.sampleDetail(orgId, id)).labDips;
    check("each dip keeps its own amounts", three.map(x => `${x.round}${x.option}:${x.recipe.lines[0].amount}`).join() === "2A:1.5,2B:1.8,1A:1", three.map(x => `${x.round}${x.option}`).join());
    const gone = await L.addDip(orgId, id, dip(9), null); await L.removeDip(orgId, gone.id);

    // The yes
    check("words are not a listed colour", /on the customer's list first/.test(await refused(L.answerDip(orgId, d2b.id, { decision: "Approved", decidedOn: day }, null))));
    check("another organisation cannot answer", /not found/.test(await refused(L.answerDip(other.id, d2b.id, { decision: "Approved", decidedOn: day, shadeId: navy }, null))));
    const race = await Promise.all([d2a, d2b].map(x => L.answerDip(orgId, x.id, { decision: "Approved", decidedOn: day, saidBy: "Ali", shadeId: navy, bulkRatio: 8 }, null).then(r => r, e => String(e.message))));
    const won = race.filter(r => typeof r !== "string") as { approvalNo: string; formula: string; orders: number; dyeLots: number }[];
    check("two answers at once: only one stands", won.length === 1, race.map(r => (typeof r === "string" ? r : r.approvalNo)).join(" | "));
    const s = await X.sampleDetail(orgId, id), yes = s.labDips.find(x => x.decision === "Approved")!;
    check("the sample closes, the other option is not chosen", s.status === "Closed" && s.shadeId === navy && s.labDips.filter(x => x.decision === "NotChosen").length === 1 && s.labDips.find(x => x.round === 1)!.decision === "Rejected");
    let [ca] = (await L.listApprovals(orgId)).filter(a => a.partyId === partyId && a.shadeId === navy);
    const lines = await db.select().from(S.formulaLines).where(eq(S.formulaLines.formulaId, ca.formulaId)), [f] = await db.select().from(S.formulas).where(eq(S.formulas.id, ca.formulaId));
    check("its amounts became the approved formula, with the bulk ratio", f.status === "Approved" && f.shadeId === navy && Number(f.mediumRatio) === 8 && lines.length === 2 && lines.some(l => Number(l.amount) === yes.recipe.lines[0].amount), ca.formula);
    check("the dye lot of body only is released, the colour with rib is not", won[0].dyeLots === 0 && won[0].orders === 0 && (await colour()) === "pending", `dye lots ${won[0].dyeLots}: its order still waits for the rib`);
    const more = await L.coverFabrics(orgId, ca.id, { covers: [rib], today: day });
    check("covering the rib releases the colour and the dye lot", more.orders === 1 && more.dyeLots === 1 && (await colour()) === "approved" && (await dyeLot()).labDip === "approved" && (await dyeLot()).labDipApprovedOn === day);
    check("a fabric is covered once", /already covered/.test(await refused(L.coverFabrics(orgId, ca.id, { covers: [rib] }))));

    // A second sample renews the same approval; the same amounts need no new formula.
    const s2 = await sample({ colour: undefined, shadeId: navy });
    const again = await L.addDip(orgId, s2.id, { ...dip(yes.recipe.lines[0].amount), startId: ca.formulaId }, null);
    const same = await L.answerDip(orgId, again.id, { decision: "Approved", decidedOn: day, covers: [rib], bulkRatio: 8 }, null);
    check("the same colour again renews the approval with the same formula", same.approvalNo === ca.approvalNo && same.formula === ca.formula);
    const s3 = await sample({ colour: undefined, shadeId: navy }), better = await L.addDip(orgId, s3.id, dip(2.1), null);
    const v2 = await L.answerDip(orgId, better.id, { decision: "Approved", decidedOn: day, covers: [rib], bulkRatio: 8 }, null);
    check("a better one is the next version", v2.approvalNo === ca.approvalNo && v2.formula === ca.formula.replace("v1", "v2"), v2.formula ?? "");
    [ca] = (await L.listApprovals(orgId)).filter(a => a.partyId === partyId && a.shadeId === navy);
    check("the approval names what it covers and the dip behind it", ca.covers.length === 1 && ca.covers[0].id === rib && !!ca.dip, ca.dip ?? "");
    check("what is named cannot be deleted", (await itemReferences(orgId, rib)).some(b => b.label === "colour approvals") && (await itemReferences(orgId, red)).some(b => b.label === "lab dips"));

    const st = await L.answerState(orgId, again.id, null);
    check("the form is told what the approval covers", st.approved.some(x => x.itemId === rib && !x.main && x.mainId === body));
    const later = await O.createOrder(orgId, { partyId, customerRef: `D2-${stamp}`, orderDate: day, fabrics: [{ itemId: body }, { itemId: rib }], colours: [{ shadeId: navy, labDip: "pending", kg: [10, 5] }] } as any, null);
    check("an order entered after the approval does not wait", (await O.orderDetail(orgId, later.id)).colours[0].labDip === "approved");
    const [p, q] = [await sample({ colour: undefined, shadeId: navy }), await sample({ colour: undefined, shadeId: navy })];
    const [pd, qd] = [await L.addDip(orgId, p.id, dip(3), null), await L.addDip(orgId, q.id, dip(4), null)];
    const both = await Promise.all([pd, qd].map(x => refused(L.answerDip(orgId, x.id, { decision: "Approved", decidedOn: day, covers: [rib], bulkRatio: 8 }, null))));
    const live = await db.select().from(S.colourApprovalFabrics).where(eq(S.colourApprovalFabrics.shadeId, navy));
    check("two samples renewing one approval at once: one stands, nothing is lost", both.filter(x => x === "").length === 1 && live.length === 2, both.join(" | "));
    check("an answer from next year is refused", /not come yet/.test(await refused(L.answerDip(orgId, both[0] ? pd.id : qd.id, { decision: "Rejected", decidedOn: "2099-01-01", reason: "dark" }, null))));

    // A colour reading
    const curve = (k: number) => Array.from({ length: 35 }, (_, i) => (10 + i * k).toFixed(3)).join(",");
    const qtx = `[STANDARD_DATA 0]\nSTD_NAME=Swatch\nSTD_REFLINTERVAL=10,\nSTD_REFLLOW=360,\nSTD_R=${curve(1)}\n[BATCH_DATA 0]\nSTD_NAME=Swatch\nBAT_NAME=Dip\nBAT_REFLINTERVAL=10,\nBAT_REFLLOW=360,\nBAT_R=${curve(1.1)}\n`;
    await L.saveDipReading(orgId, d1.id, { text: qtx, standard: 0, sample: 1 });
    const read = (await L.dipsOf(orgId, eq(S.labDips.id, d1.id)))[0].reading;
    check("a colour reading is kept with its dip", read?.standard === "Swatch" && read.diff.de > 0 && !("sampleR" in read), String(read?.diff.de));
    const Q = await import("../lib/dyeing/colour-files-server");
    check("the file is kept with the dip, and only for this organisation", (await Q.colourFile(orgId, "dip", d1.id))?.content === qtx && (await Q.colourFile(other.id, "dip", d1.id)) === null);
    check("another organisation cannot write one", /not found/.test(await refused(L.saveDipReading(other.id, d1.id, { text: qtx, standard: 0, sample: 1 }))));
    check("a file with no reading is refused", /Choose the standard/.test(await refused(L.saveDipReading(orgId, d1.id, { text: "nothing", standard: 0, sample: 1 }))));

    // The card
    [ca] = (await L.listApprovals(orgId)).filter(a => a.partyId === partyId && a.shadeId === navy);
    const card = await C.cardToPrint(orgId, ca.id);
    check("a card says what was approved and never the formula", card.shade.startsWith("E2E D Navy") && card.covers.length === 1 && !JSON.stringify(card).includes(ca.formula.split(" ")[0]));
    const hit = await C.findCard(orgId, `https://x.example/supply-chain/approval-card/${card.code}`);
    check("scanning it finds the approval, and so does its number", hit.approvalId === ca.id && (await C.findCard(orgId, ca.approvalNo.toLowerCase())).approvalId === ca.id);
    check("another organisation's staff find nothing", /not found/.test(await refused(C.findCard(other.id, card.code))) && /not found/.test(await refused(C.cardToPrint(other.id, ca.id))));
    await C.newCardCode(orgId, ca.id);
    check("a replaced card stops working, the new one works", /not found/.test(await refused(C.findCard(orgId, card.code))) && !!(await C.findCard(orgId, (await C.cardToPrint(orgId, ca.id)).code)));
    const seen = (await R.receivingOptions(orgId, partyId) as any).approved;
    check("receiving is told what is approved, with the tested GSM", seen.find((a: any) => a.itemId === body)?.gsm === 180 && seen.some((a: any) => a.itemId === rib));

    // Bulk with and without an approval, under each setting
    const [ruleWas] = await db.select().from(S.receivingSettings).where(eq(S.receivingSettings.orgId, orgId));
    try {
      const plain = await shadeOf("E2E D Plain"); let n = 0;
      const bulk = async (shadeId: string, more: object = {}) => {
        const gatePassNo = `B${++n}-${stamp}`;
        const got = await R.receiveGatePass(orgId, { partyId, receivedDate: "2026-12-12", gatePassNo, gatePassDate: "2026-12-12", lines: [{ itemId: body, shadeId, method: "total", rollsGate: 2, weightGate: 40, rollsReceived: 2, weightReceived: 40, processes: ["Reactive"], ...more }] } as any, null) as any;
        return got.lots[0].id ?? got.lots[0].lotId;
      };
      const lotIn = async (id: string) => (await D.waitingLines(orgId)).find(l => l.lotId === id)!;
      const mk = async (lotId: string, more: object = {}) => { const m = await D.createDyeLot(orgId, { dyeLotNo: `X${++n}${stamp}`.slice(0, 20), lines: [{ lotId, rolls: 2, kg: 40 }], ...more } as any, null); return (await db.select().from(S.dyeLots).where(eq(S.dyeLots.id, m.id)))[0]; };
      const rule = (approvalRule: string) => R.saveReceivingSettings(orgId, { approvalRule });
      await rule("off");
      const a1 = await bulk(navy), a2 = await bulk(plain);
      check("Off: nothing is asked, and an approval marks its dye lot approved", (await lotIn(a2)).labNeed === null && (await mk(a2)).labDip === null);
      const good = await mk(a1);
      check("an approved shade needs no lab dip on its dye lot", good.labDip === "approved");
      const hint = await P.planningHints(orgId, good.id, day, "UTC");
      check("planning starts from the approved formula", hint.formulaId === ca.formulaId && !!hint.formulaFrom?.includes(ca.approvalNo), hint.formulaFrom ?? "");
      check("a No needs a reason", /how it differs/.test(await refused(bulk(navy, { fabricCheck: "no" }))));
      const odd = await bulk(navy, { fabricCheck: "no", fabricCheckNote: "Looks like interlock" });
      check("a No goes to the lab with the reason", (await lotIn(odd)).labNeed === "looks_different" && (await lotIn(odd)).fabricCheckNote === "Looks like interlock");
      await X.testLot(orgId, odd, { testDate: "2026-12-13", gsm: 181, itemId: body } as any, null);
      check("the lab's test settles it", (await lotIn(odd)).labNeed === null);
      await rule("warn");
      const w = await bulk(plain);
      check("Warn: the lab is told, and dyeing may go on", (await lotIn(w)).labNeed === "no_approval" && (await mk(w)).labDip === null);
      await rule("hold");
      const h = await bulk(plain);
      check("Hold: it cannot be called approved in passing", /No approved colour/.test(await refused(mk(h, { labDip: "approved" }))));
      const waits = await mk(h);
      check("Hold: the dye lot waits", waits.labDip === "pending");
      const cut = await sample({ colour: undefined, shadeId: plain }), cd = await L.addDip(orgId, cut.id, dip(7), null);
      const freed = await L.answerDip(orgId, cd.id, { decision: "Approved", decidedOn: day }, null);
      const nowLot = (await db.select().from(S.dyeLots).where(eq(S.dyeLots.id, waits.id)))[0];
      check("the approval of its cutting releases it", nowLot.labDip === "approved" && freed.dyeLots >= 1);
      check("a wrong setting is refused", /Off, Warn or Hold/.test(await refused(R.saveReceivingSettings(orgId, { approvalRule: "maybe" }))));
    } finally {
      if (ruleWas) await db.update(S.receivingSettings).set({ approvalRule: ruleWas.approvalRule }).where(eq(S.receivingSettings.orgId, orgId));
      else await db.delete(S.receivingSettings).where(eq(S.receivingSettings.orgId, orgId));
    }

    // Withdrawing
    check("withdrawing needs a reason", /Say why/.test(await refused(L.withdrawApproval(orgId, ca.id, {}))));
    [ca] = (await L.listApprovals(orgId)).filter(a => a.partyId === partyId && a.shadeId === navy);
    await L.withdrawApproval(orgId, ca.id, { reason: "Customer changed the standard", today: day });
    [ca] = (await L.listApprovals(orgId)).filter(a => a.partyId === partyId && a.shadeId === navy);
    check("a withdrawn card says so by name", /was withdrawn: Customer changed/.test(await refused(C.findCard(orgId, ca.approvalNo))));
    check("withdrawn, and still says what it covered", ca.withdrawnOn === day && ca.covers[0]?.id === rib && (await itemReferences(orgId, rib)).some(b => b.label === "colour approvals"));
    const s4 = await sample({ colour: undefined, shadeId: navy }), fresh = await L.addDip(orgId, s4.id, dip(2.2), null);
    const next = await L.answerDip(orgId, fresh.id, { decision: "Approved", decidedOn: day }, null);
    check("the next yes is a new approval", !!next.approvalNo && next.approvalNo !== ca.approvalNo, `${ca.approvalNo} then ${next.approvalNo}`);
    const m = await sample({ colour: undefined, shadeId: await shadeOf("E2E D Teal") });
    const teal = (await X.sampleDetail(orgId, m.id)).shadeId!, m2 = await sample({ colour: undefined, shadeId: teal });
    const [md, nd] = [await L.addDip(orgId, m.id, dip(5), null), await L.addDip(orgId, m2.id, dip(6), null)];
    const first = await Promise.all([md, nd].map(x => refused(L.answerDip(orgId, x.id, { decision: "Approved", decidedOn: day }, null))));
    const made2 = (await L.listApprovals(orgId)).filter(a => a.shadeId === teal);
    check("two first approvals of one shade at once: only one is made", first.filter(x => x === "").length === 1 && made2.length === 1, first.join(" | "));
    check("nothing was posted", (await journals()) === before);
  } finally {
    const mine = people.length ? await db.select({ id: S.inventoryLots.id }).from(S.inventoryLots).where(inArray(S.inventoryLots.ownerPartyId, people)) : [];
    if (mine.length) {
      const ids = mine.map(m => m.id);
      await db.delete(S.dyeLotLines).where(inArray(S.dyeLotLines.lotId, ids));
      await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.lotId, ids));
      await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.id, ids));
    }
    await db.delete(S.dyeSamples).where(and(eq(S.dyeSamples.orgId, orgId), inArray(S.dyeSamples.partyId, people)));
    await db.delete(S.colourApprovals).where(inArray(S.colourApprovals.partyId, people));
    await db.delete(S.formulas).where(and(eq(S.formulas.orgId, orgId), inArray(S.formulas.partyId, people)));
    await db.delete(S.dyeLots).where(inArray(S.dyeLots.partyId, people));
    await db.delete(S.dyeOrders).where(inArray(S.dyeOrders.partyId, people));
    await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.partyId, people));
    await db.delete(S.shades).where(inArray(S.shades.partyId, people));
    await db.delete(S.parties).where(inArray(S.parties.id, people));
    if (items.length) await db.delete(S.apItems).where(inArray(S.apItems.id, items));
  }
  console.log(failed ? `\n${failed} FAILED` : "\nall passed");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
