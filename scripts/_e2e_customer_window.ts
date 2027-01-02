/**
 * Dev-database check of the customer window: one customer's link shows that customer's work and nothing else, answers wait for the lab, and a
 * replaced or switched-off link stops at once.
 *   npx tsx scripts/_e2e_customer_window.ts          check and clean up
 *   npx tsx scripts/_e2e_customer_window.ts keep     leave the records, to look at the screens (prints the link)
 *   npx tsx scripts/_e2e_customer_window.ts clean    remove them
 */
import { loadEnvConfig } from "@next/env"; loadEnvConfig(process.cwd(), true);
let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => "", (e: any) => String(e?.message ?? e));
const NAME = "E2E Window";

async function main() {
  if (!/ep-ancient-math/.test(process.env.DATABASE_URL ?? "")) throw new Error("Dev database only");
  const { db } = await import("../db"), S = await import("../db/schema");
  const { and, eq, inArray, like, ne } = await import("drizzle-orm");
  const W = await import("../lib/dyeing/customer-window-server"), X = await import("../lib/dyeing/samples-server"), L = await import("../lib/dyeing/lab-dips-server"), H = await import("../lib/dyeing/shades-server");
  const O = await import("../lib/dyeing/orders-server"), R = await import("../lib/dyeing/receiving-server"), D = await import("../lib/dyeing/dye-lot-server");
  const { SUITE_MODULES } = await import("../lib/org-product");
  const [org] = await db.select().from(S.organisations).where(like(S.organisations.name, "QA%")), orgId = org.id;
  const [other] = await db.select({ id: S.organisations.id }).from(S.organisations).where(ne(S.organisations.id, orgId)).limit(1);
  const mode = process.argv[2];

  async function clean() {
    const people = (await db.select({ id: S.parties.id }).from(S.parties).where(and(eq(S.parties.orgId, orgId), like(S.parties.name, `${NAME}%`)))).map(p => p.id);
    if (people.length) {
      await db.delete(S.customerWindows).where(inArray(S.customerWindows.partyId, people));
      await db.delete(S.customerDeliveries).where(inArray(S.customerDeliveries.partyId, people));
      const lots = (await db.select({ id: S.inventoryLots.id }).from(S.inventoryLots).where(inArray(S.inventoryLots.ownerPartyId, people))).map(l => l.id);
      await db.delete(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), inArray(S.processBatches.ownerPartyId, people)));
      await db.delete(S.dyeLots).where(inArray(S.dyeLots.partyId, people));
      if (lots.length) { await db.delete(S.dyeLotLines).where(inArray(S.dyeLotLines.lotId, lots)); await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.lotId, lots)); await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.id, lots)); }
      await db.delete(S.dyeSamples).where(inArray(S.dyeSamples.partyId, people));
      await db.delete(S.colourApprovals).where(inArray(S.colourApprovals.partyId, people));
      await db.delete(S.formulas).where(and(eq(S.formulas.orgId, orgId), inArray(S.formulas.partyId, people)));
      await db.delete(S.dyeOrders).where(inArray(S.dyeOrders.partyId, people));
      await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.partyId, people));
      await db.delete(S.shades).where(inArray(S.shades.partyId, people));
      await db.delete(S.parties).where(inArray(S.parties.id, people));
    }
    await db.delete(S.workCentres).where(and(eq(S.workCentres.orgId, orgId), like(S.workCentres.name, `${NAME}%`)));
    await db.delete(S.apItems).where(and(eq(S.apItems.orgId, orgId), like(S.apItems.name, `${NAME}%`)));
  }
  await clean();
  if (mode === "clean") { console.log("clean"); process.exit(0); }
  await db.update(S.organisations).set({ enabledModules: [...SUITE_MODULES] }).where(eq(S.organisations.id, orgId));
  try {
    const party = async (n: string) => (await db.insert(S.parties).values({ orgId, partyType: "customer", name: `${NAME} ${n}` } as any).returning({ id: S.parties.id }))[0].id;
    const item = async (n: string, fabric: boolean) => (await db.insert(S.apItems).values({ orgId, source: "native", name: `${NAME} ${n}`, customerMaterial: fabric, productType: "RawMaterial", baseUom: "kg", status: "Active" } as any).returning({ id: S.apItems.id }))[0].id;
    const [mine, theirs] = [await party("Knitwear"), await party("Rival Mills")], jersey = await item("Jersey", true), dye = await item("Secret Dye", false);
    const shade = async (p: string, name: string, colour: string, depth: string) => (await H.createShade(orgId, { partyId: p, name, colour, depth, confirmSimilar: true, lightSource: "D65", matchAgainst: "pantone", pantoneCode: "19-4024" }, null)).shade!.id;
    const [navy, red, rival] = [await shade(mine, "Dress Blues", "navy", "dark"), await shade(mine, "Fiery Red", "red", "medium"), await shade(theirs, "Rival Green", "green", "dark")];
    const stamp = Date.now();
    const order = async (p: string, shadesOf: string[], ref: string) => O.createOrder(orgId, { partyId: p, customerRef: ref, orderDate: "2026-12-20", expectedDate: "2027-01-12", note: "INTERNAL NOTE", fabrics: [{ itemId: jersey, styleNo: "ST-9" }], colours: shadesOf.map(s => ({ shadeId: s, labDip: "pending", kg: [100] })) } as any, null);
    await order(mine, [navy, red], `PO-${stamp}`); await order(theirs, [rival], `RV-${stamp}`);
    const receive = async (p: string, shadeId: string, gp: string) => { const l = (await O.openOrderLines(orgId, p)).find(x => x.shadeId === shadeId)!; await R.receiveGatePass(orgId, { partyId: p, receivedDate: "2026-12-22", gatePassNo: gp, gatePassDate: "2026-12-22", lines: [{ orderLineId: l.id, itemId: jersey, shadeId, method: "total", rollsGate: 4, weightGate: 100, rollsReceived: 4, weightReceived: 100, diffReason: "", processes: ["Reactive"] }] } as any, null); };
    await receive(mine, navy, `GP${stamp}`); await receive(theirs, rival, `GR${stamp}`);
    const lots = await db.select().from(S.inventoryLots).where(inArray(S.inventoryLots.ownerPartyId, [mine, theirs])), lotOf = (p: string) => lots.find(l => l.ownerPartyId === p)!.id;
    const lot = async (p: string, no: string) => (await D.createDyeLot(orgId, { dyeLotNo: no, lines: [{ lotId: lotOf(p), rolls: 4, kg: 100 }] } as any, null)).id;
    const [myLot, theirLot] = [await lot(mine, `EW${stamp}`.slice(0, 18)), await lot(theirs, `ER${stamp}`.slice(0, 18))];

    // Lab dips: two options sent, one not sent, and one of the other customer's
    const sample = async (p: string, shadeId: string) => { const s = await X.createSample(orgId, { grams: 10, partyId: p, receivedDate: "2026-12-20", shadeId, itemId: jersey, customerRef: "SW-1" } as any, null); await X.testSample(orgId, s.id, { testDate: "2026-12-20", gsm: 180, itemId: jersey } as any, null); return s.id; };
    const dip = async (id: string, more: object) => (await L.addDip(orgId, id, { grams: 10, ratio: 20, lines: [{ itemId: dye, basis: "pct_weight", amount: 2.5 }], ...more }, null)).id;
    const s1 = await sample(mine, navy), a = await dip(s1, { sentDate: "2026-12-21" }), b = await dip(s1, { sentDate: "2026-12-21" });
    const s2 = await sample(mine, red), unsent = await dip(s2, {});
    const s3 = await sample(theirs, rival), foreign = await dip(s3, { sentDate: "2026-12-21" });
    // Papers of both
    const report = async (p: string, dyeLotId: string, revision: number, result: string) => (await db.insert(S.testReports).values({ orgId, dyeLotId, partyId: p, reportNo: `EW-${stamp}-${p === mine ? "M" : "R"}`, revision, result, computedResult: result, testDate: "2026-12-24", note: "INTERNAL NOTE", header: { dyeLotNo: "L1", partyName: "x", shade: "Dress Blues", colourRef: null, process: "Reactive", machines: ["SECRET WINCH"], shadeId: navy }, lines: [{ lotId: lotOf(p), itemId: jersey, label: "Jersey", trim: false, reqGsm: 180, reqWidth: null, reqWidthForm: null, figures: { finGsm: 181 }, failures: [], missing: [] }], limits: {} } as any).returning({ id: S.testReports.id }))[0].id;
    const passed = await report(mine, myLot, 1, "Pass"), rivals = await report(theirs, theirLot, 1, "Pass");
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `${NAME} SECRET WINCH`, loadUom: "kg" } as any).returning({ id: S.workCentres.id });
    const deliver = async (p: string, no: string, status = "Posted") => {
      const [bt] = await db.insert(S.processBatches).values({ orgId, workCentreId: wc.id, plannedQty: "50", status: "Done", ownerPartyId: p, actualInQty: "50", actualOutQty: "48", endedAt: new Date() } as any).returning({ id: S.processBatches.id });
      const [d] = await db.insert(S.customerDeliveries).values({ orgId, partyId: p, deliveryNo: no, deliveryDate: "2026-12-28", status } as any).returning({ id: S.customerDeliveries.id });
      await db.insert(S.customerDeliveryLines).values({ orgId, deliveryId: d.id, batchId: bt.id, lotId: lotOf(p), qtyOut: "48", releasedQty: "50", lossQty: "2" } as any); return d.id;
    };
    const [sent, voided, rivalSent] = [await deliver(mine, "EW-D1"), await deliver(mine, "EW-D2", "Void"), await deliver(theirs, "EW-D3")];

    // The link
    check("no window until one is opened", (await W.windowState(orgId, mine)).window === null);
    const two = await Promise.all([W.openWindow(orgId, mine, false, null), W.openWindow(orgId, mine, false, null)]);
    check("reading about a window never gives its address", (await W.windowState(orgId, mine)).window!.url === null);
    const url = (await W.openWindow(orgId, mine, false, null)).window!.url!, token = url.split("/").pop()!;
    check("two people opening it at once leave one working link", !!(await W.windowByToken(token)) && two.length === 2);
    check("opening it again keeps the address", (await W.openWindow(orgId, mine, false, null)).window!.url === url);
    const [row] = await db.select().from(S.customerWindows).where(eq(S.customerWindows.partyId, mine));
    check("the address is not kept in the clear", !JSON.stringify(row).includes(token));
    check("another organisation cannot open one for this customer", (await refused(W.openWindow(other.id, mine, false, null))) !== "" && (await refused(W.windowState(other.id, mine))) !== "");
    for (const bad of ["", "x", token.slice(0, -1), `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`, row.id, row.tokenHash, "%", { toString: () => token }]) if (await W.windowByToken(bad)) check(`a wrong address opens nothing: ${String(bad).slice(0, 12)}`, false);
    const key = (await W.windowByToken(token))!;

    // What it shows
    const v = await W.windowView(key), text = JSON.stringify(v);
    check("their order, colour by colour", v.orders.length === 1 && v.orders[0].yourRef === `PO-${stamp}` && v.orders[0].colours.map(c => `${c.shade}:${c.step}`).join() === "Dress Blues:approval,Fiery Red:ordered", v.orders[0]?.colours.map(c => `${c.shade}:${c.step}`).join());
    check("the lab dip is theirs to answer, or still ours to make", v.orders[0].colours[0].labDip === "yours" && v.orders[0].colours[1].labDip === "ours");
    check("only lab dips that were sent", v.dips.length === 1 && v.dips[0].options.map(o => o.id).sort().join() === [a, b].sort().join());
    check("only a passed report and a posted delivery", v.reports.map(r => r.id).join() === passed && v.deliveries.map(d => d.id).join() === sent && v.deliveries[0].qty === 48);
    check("nothing internal and nothing of another customer", !/Rival|SECRET|Secret Dye|INTERNAL|2\.5|formula|recipe|swatch/i.test(text) && ![theirs, orgId, mine].some(x => text.includes(x)), (text.match(/Rival|SECRET|Secret Dye|INTERNAL|2\.5|formula|recipe|swatch/i) ?? []).join());

    // Papers
    const rp = await W.windowPaper(key, "report", passed), dp = await W.windowPaper(key, "delivery", sent), papers = JSON.stringify([rp, dp]);
    check("its papers open, without the machine or our notes", rp?.kind === "report" && dp?.kind === "delivery" && !/SECRET|INTERNAL|invoiceEntryId/.test(papers));
    const none = await Promise.all([["report", rivals], ["delivery", rivalSent], ["delivery", voided], ["report", "x"], ["order", passed], ["", ""]].map(([k, i]) => W.windowPaper(key, k, i)));
    check("no paper of another customer, and none that was voided", none.every(p => p === null));
    const failedAgain = await report(mine, myLot, 2, "Fail");
    check("a later failed test takes the older report away", (await W.windowView(key)).reports.length === 0 && (await W.windowPaper(key, "report", passed)) === null && (await W.windowPaper(key, "report", failedAgain)) === null);
    await db.delete(S.testReports).where(eq(S.testReports.id, failedAgain));

    // Answers
    const toAnswer = async () => (await W.windowView(key)).dips.filter(d => !d.options.some(o => o.reply)).length, waited = await toAnswer();
    check("an email counts what waits as the page does, for this customer only", waited > 0 && (await W.coloursToAnswer(key.orgId, key.partyId)) === waited && (await W.coloursToAnswer(key.orgId, "00000000-0000-4000-8000-000000000000")) === 0);
    const say = (dipId: string, more: object = {}) => W.answerFromWindow(key, { dipId, decision: "Approved", saidBy: "Ali", ...more });
    check("another customer's dip, or one not sent, cannot be answered", /no longer waits/.test(await refused(say(foreign))) && /no longer waits/.test(await refused(say(unsent))));
    await say(a); await say(b, { note: "Go ahead" });
    check("an answered colour is no longer counted", (await W.coloursToAnswer(key.orgId, key.partyId)) === (await toAnswer()) && (await toAnswer()) < waited);
    const after = (await W.windowView(key)).dips[0].options;
    check("a second yes replaces the first", after.filter(o => o.reply?.decision === "Approved").length === 1 && after.find(o => o.id === b)?.reply?.saidBy === "Ali");
    const [d2] = await db.select().from(S.labDips).where(eq(S.labDips.id, b)), before = (await O.customerOrders(orgId, mine))[0].colours[0].labDip;
    check("the answer changes nothing by itself", d2.decision === "Pending" && before === "pending");
    const smp = await X.sampleDetail(orgId, s1);
    check("the lab sees it on the sample and in its form", smp.customerSaid?.text === "Ali approved option B" && smp.customerSaid.dipId === b && (await L.answerState(orgId, b)).dip.reply?.note === "Go ahead");
    // Messages
    const M = await import("../lib/dyeing/customer-messages-server"), myOrder = v.orders[0].id, theirOrder = (await O.customerOrders(orgId, theirs))[0].id;
    await M.messageFromWindow(key, { orderId: myOrder, body: "When is it ready?", saidBy: "Ali", partyId: theirs, orgId: other.id });
    await M.messageFromWindow(key, { body: "Too red?", saidBy: "Ali", aboutColour: true });
    check("a message cannot name another customer's order", (await refused(M.messageFromWindow(key, { orderId: theirOrder, body: "x", saidBy: "Ali" }))) !== "" && (await refused(M.replyToCustomer(orgId, mine, { orderId: theirOrder, body: "x" }, { id: null, name: "Sara" }))) !== "");
    check("another organisation cannot read or answer it", (await refused(M.conversation(other.id, mine))) !== "" && (await refused(M.replyToCustomer(other.id, mine, { body: "x" }, { id: null, name: "S" }))) !== "");
    const c1 = await M.conversation(orgId, mine), t1 = (await M.openThreads(orgId)).filter(t => t.partyId === mine);
    check("both wait for us, by order, and nobody else's customer is touched", c1.waiting.length === 2 && t1.length === 2 && t1.some(t => t.orderId === myOrder && t.other && !t.colour) && t1.some(t => !t.orderId && t.colour) && (await M.conversation(orgId, theirs)).messages.length === 0);
    const onScreen = c1.messages.find(m => m.orderId === myOrder)!.id;
    await M.messageFromWindow(key, { orderId: myOrder, body: "And the red?", saidBy: "Ali" });
    await M.replyToCustomer(orgId, mine, { orderId: myOrder, body: "On Monday.", upTo: onScreen }, { id: null, name: "Sara" });
    const c2 = await M.conversation(orgId, mine), said = await M.windowMessages(key);
    check("an answer settles what was on the screen, not what came in after", c2.waiting.length === 2 && !c2.waiting.includes(onScreen) && c2.messages.filter(m => m.orderId === myOrder).length === 3);
    check("the customer reads the answer, and only the fields meant for them", said.some(m => m.author === "Sara" && !m.fromCustomer) && Object.keys(said[0]).sort().join() === "aboutColour,at,author,body,fromCustomer,id,orderId");
    await M.noReplyNeeded(orgId, mine, { orderId: null, upTo: c2.messages.find(m => !m.orderId)!.id }, null);
    check("no answer needed takes it off the list", (await M.openThreads(orgId)).filter(t => t.partyId === mine).length === 1);
    check("a message changed neither the order nor the lab dip", (await O.customerOrders(orgId, mine))[0].colours[0].labDip === "pending");

    if (mode !== "keep") {
      const today = new Date().toISOString().slice(0, 10);
      const seenAt = (await L.answerState(orgId, b)).dip.reply!.at;
      await Promise.all([say(a), say(b)]);
      check("two answers at the same moment leave exactly one yes", (await W.windowView(key)).dips[0].options.filter(o => o.reply?.decision === "Approved").length === 1);
      await say(b, { decision: "Rejected", reason: "red" });
      check("the lab cannot save an answer the customer has changed since", /changed their answer/.test(await refused(L.answerDip(orgId, b, { decision: "Approved", decidedOn: today, saidBy: "Ali", replyAt: seenAt }, null))) && /changed their answer/.test(await refused(L.answerDip(orgId, b, { decision: "Approved", decidedOn: today, replyAt: null }, null))));
      await say(b);
      await L.answerDip(orgId, b, { replyAt: (await L.answerState(orgId, b)).dip.reply!.at, decision: "Approved", decidedOn: today, saidBy: "Ali" }, null);
      const v2 = await W.windowView(key);
      check("saved by the lab, it becomes an approved colour and leaves the list", v2.dips.length === 0 && v2.approved.length === 1 && v2.approved[0].shade === "Dress Blues");
      check("a late answer is refused", /no longer waits/.test(await refused(say(a))));
      const fresh = (await W.openWindow(orgId, mine, true, null)).window!.url!;
      check("a new link stops the old one at once", fresh !== url && !(await W.windowByToken(token)) && !!(await W.windowByToken(fresh.split("/").pop())));
      await db.update(S.customerWindows).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(S.customerWindows.partyId, mine));
      const again = (await W.openWindow(orgId, mine, false, null)).window!.url!.split("/").pop();
      check("a link that ran out stays dead: opening again makes a new one", !(await W.windowByToken(fresh.split("/").pop())) && !!(await W.windowByToken(again)));
      await db.update(S.organisations).set({ enabledModules: ["receivables"] }).where(eq(S.organisations.id, orgId));
      check("without the Dyeing module it opens nothing", !(await W.windowByToken(again)));
      await db.update(S.organisations).set({ enabledModules: [...SUITE_MODULES] }).where(eq(S.organisations.id, orgId));
      await W.closeWindow(orgId, mine);
      check("switched off means off", !(await W.windowByToken(again)));
    } else console.log(`LINK ${url}`);
  } finally { await db.update(S.organisations).set({ enabledModules: org.enabledModules }).where(eq(S.organisations.id, orgId)); if (mode !== "keep") await clean(); }
  console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
