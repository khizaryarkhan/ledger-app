/**
 * Dev-database check of receiving an exporter's gate pass (0174): the duplicate gate pass rule, both sets of figures,
 * the difference reason, shades, dye lots, the job card, weight correction, and that nothing reaches the ledger or our
 * own stock. Creates its own records and removes them. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_receiving.ts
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
  const { and, eq, inArray, sql } = await import("drizzle-orm");
  const R = await import("../lib/dyeing/receiving-server");
  const H = await import("../lib/dyeing/shades-server");
  const O = await import("../lib/dyeing/owned-stock-server");
  const Rolls = await import("../lib/dyeing/rolls-server");

  const orgs = await db.select({ id: S.organisations.id }).from(S.organisations).limit(2);
  const [orgId, otherOrg] = [orgs[0].id, orgs[1].id];
  const stamp = Date.now();
  const parties: string[] = [], items: string[] = [], receipts: string[] = [];
  let workCentreId = "", batchId = "";
  const [settingsBefore] = await db.select().from(S.receivingSettings).where(eq(S.receivingSettings.orgId, orgId));
  const party = async (org: string, name: string) => {
    const [p] = await db.insert(S.parties).values({ orgId: org, partyType: "customer", name: `${name} ${stamp}` } as any).returning({ id: S.parties.id });
    parties.push(p.id); return p.id;
  };
  const material = async (name: string, spec: object) => {
    const [i] = await db.insert(S.apItems).values({ orgId, source: "native", name: `${name} ${stamp}`, customerMaterial: true, productType: "RawMaterial", baseUom: "kg", status: "Active", materialSpec: spec } as any).returning({ id: S.apItems.id });
    items.push(i.id); return i.id;
  };
  const journals = async () => Number((await db.select({ n: sql<number>`count(*)::int` }).from(S.journalEntries).where(eq(S.journalEntries.orgId, orgId)))[0].n);
  const ownStock = async () => JSON.stringify((await db.select({ q: sql<string>`coalesce(sum(${S.apItems.onHandQty}),0)`, v: sql<string>`coalesce(sum(${S.apItems.invValue}),0)` }).from(S.apItems).where(eq(S.apItems.orgId, orgId)))[0]);

  try {
    await db.insert(S.receivingSettings).values({ orgId, weightLimitPct: "1" }).onConflictDoUpdate({ target: S.receivingSettings.orgId, set: { weightLimitPct: "1" } });
    const exporter = await party(orgId, "E2E Exporter"), second = await party(orgId, "E2E Second Exporter");
    const fabric = await material("E2E jersey", { type: "fabric" }), tape = await material("E2E tape", { type: "trim" });
    const journalsBefore = await journals(), stockBefore = await ownStock();

    // ── shades ──
    const navy = (await H.createShade(orgId, { partyId: exporter, name: "Camp Fire Smoke", depth: "dark", pantoneCode: "19-4024", pantoneSuffix: "TCX" }, null)).shade!;
    const dupShade = await refused(H.createShade(orgId, { partyId: exporter, name: " campfire  SMOKE", depth: "light" }, null));
    check("a shade name repeated with other capitals and spaces is refused", !!dupShade && /already has/.test(dupShade), dupShade ?? "");
    const raw = await refused(db.insert(S.shades).values({ orgId, partyId: exporter, name: "x", nameKey: "campfiresmoke", depth: "light" }));
    check("and the database refuses it too", !!raw);
    const near = await H.createShade(orgId, { partyId: exporter, name: "Camphire Smoke", depth: "dark" }, null);
    check("a near spelling asks first", near.shade === null && near.similar[0] === "Camp Fire Smoke");
    const nearSaved = await H.createShade(orgId, { partyId: exporter, name: "Camphire Smoke", depth: "dark", confirmSimilar: true }, null);
    check("and saves once confirmed", !!nearSaved.shade);
    const otherShade = (await H.createShade(orgId, { partyId: second, name: "Camp Fire Smoke", depth: "dark" }, null)).shade!;
    check("another exporter may use the same name", !!otherShade);
    const imp = await H.importShades(orgId, { partyId: exporter, text: "Sky\tlight\t14-4318\tTCX\nCamp Fire Smoke\tdark\nBad\tpurple", commit: true }, null);
    check("a pasted list adds the new rows and reports the rest", imp.added === 1 && imp.problems.length === 1 && imp.rows.some(r => r.status === "exists"), JSON.stringify(imp));

    // ── receiving ──
    const lotNo = `E2E-${stamp}`;
    const line = (more: object = {}) => ({ itemId: fabric, shadeId: navy.id, rollsGate: 3, weightGate: 100, method: "rolls", rolls: "33 33 32",
      dyeLotNo: lotNo, process: "Reactive", finishes: ["Peached"], pdoNo: "PDO-1", reqGsm: 180, reqWidth: 60, reqWidthForm: "open", greyGsm: 160, greyWidth: 34, greyWidthForm: "tube", ...more });
    const trimLine = { itemId: tape, shadeId: navy.id, dyeLotNo: ` e2e-${stamp} `, rollsGate: 2, weightGate: 5, method: "total", rollsReceived: 2, weightReceived: 5, reqGsm: 100, greyWidth: 2 };
    const pass = (lines: object[], no = `GP ${stamp} a`, more: object = {}) => ({ partyId: exporter, gatePassNo: no, gatePassDate: "2026-12-20", receivedDate: "2026-12-21", receivedTime: "10:15",
      expectedDate: "2026-12-30", vehicle: "LES-1234", driver: "Aslam", lines, ...more });

    const noReason = await refused(R.receiveGatePass(orgId, pass([line()]), null));
    check("a difference above the limit needs a reason", !!noReason && /reason/i.test(noReason), noReason ?? "");
    const first = await R.receiveGatePass(orgId, pass([line({ diffReason: "scale" }), trimLine]), null);
    receipts.push(first.id);
    const lots = await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.sourceId, first.id));
    const fab = lots.find(l => l.itemId === fabric)!, trm = lots.find(l => l.itemId === tape)!;
    const rec = await db.select().from(S.lotReceiving).where(inArray(S.lotReceiving.lotId, lots.map(l => l.id)));
    const fr = rec.find(r => r.lotId === fab.id)!, tr = rec.find(r => r.lotId === trm.id)!;
    check("gate pass and received figures are both stored; the lot is the received weight",
      Number(fr.weightGate) === 100 && Number(fr.weightReceived) === 98 && Number(fab.remainingQty) === 98 && fr.rollsGate === 3 && fr.rollsReceived === 3 && fr.diffReason === "scale");
    check("a trim keeps no GSM or width", tr.reqGsm === null && tr.greyWidth === null && tr.greyWidthForm === null);
    check("the exporter's own lot number is optional and the lots cost nothing", fab.sourceLotNo === null && Number(fab.unitCost) === 0 && fab.ownerPartyId === exporter);
    check("one dye lot covers both lines", !!fr.dyeLotId && fr.dyeLotId === tr.dyeLotId);
    const [card] = await db.select().from(S.lotJobCards).where(eq(S.lotJobCards.lotId, fab.id));
    check("shade and completion date are on the job card", card?.shade === "Camp Fire Smoke" && card?.promisedDate === "2026-12-30", JSON.stringify(card));
    const [head] = await db.select().from(S.clientReceipts).where(eq(S.clientReceipts.id, first.id));
    check("the header is kept", head.gatePassDate === "2026-12-20" && head.receivedTime === "10:15" && head.vehicle === "LES-1234" && head.gatePassKey === `GP${stamp}A`);

    const dup = await refused(R.receiveGatePass(orgId, pass([line({ diffReason: "scale", dyeLotNo: "" })], `gp${stamp} A`), null));
    check("the same gate pass is refused ignoring capitals and spaces", !!dup && /already received/.test(dup), dup ?? "");
    const rawDup = await refused(db.insert(S.clientReceipts).values({ orgId, partyId: exporter, receivedDate: "2026-12-21", gatePassKey: `GP${stamp}A` } as any));
    check("and the database refuses it too", !!rawDup);

    const wrongShade = await refused(R.receiveGatePass(orgId, pass([line({ shadeId: nearSaved.shade!.id, diffReason: "scale" })], `W1-${stamp}`), null));
    check("a dye lot is one shade", !!wrongShade && /one exporter and one shade/.test(wrongShade), wrongShade ?? "");
    const wrongParty = await refused(R.receiveGatePass(orgId, pass([line({ shadeId: otherShade.id, diffReason: "scale" })], `W2-${stamp}`, { partyId: second }), null));
    check("a dye lot is one exporter", !!wrongParty && /one exporter and one shade/.test(wrongParty), wrongParty ?? "");
    const crossShade = await refused(R.receiveGatePass(orgId, pass([line({ shadeId: otherShade.id, dyeLotNo: "", diffReason: "scale" })], `W3-${stamp}`), null));
    check("another exporter's shade cannot be used", !!crossShade && /does not belong/.test(crossShade), crossShade ?? "");
    const left = await db.select().from(S.clientReceipts).where(and(eq(S.clientReceipts.orgId, orgId), inArray(S.clientReceipts.partyId, [exporter, second])));
    check("refused passes left nothing behind", left.length === 1, String(left.length));

    // ── cross-organisation ──
    const x1 = await refused(R.receiveGatePass(otherOrg, pass([line({ diffReason: "scale" })], `X-${stamp}`), null));
    check("another organisation cannot receive for this exporter", !!x1 && /not found/.test(x1), x1 ?? "");
    const x2 = await refused(H.createShade(otherOrg, { partyId: exporter, name: "Red", depth: "dark" }, null));
    check("nor add a shade to it", !!x2 && /not found/.test(x2), x2 ?? "");
    const x3 = await refused(R.setLotDyeLot(otherOrg, fab.id, { dyeLotNo: "Z" }, null));
    check("nor change its dye lot", !!x3 && /not found/.test(x3), x3 ?? "");
    check("nor see its shades", (await R.receivingOptions(otherOrg, exporter)).shades.length === 0);

    // ── roll list, weight correction ──
    const list = await Rolls.lotRollState(orgId, fab.id);
    check("the rolls weighed at goods-in are listed", list.rolls.length === 3 && list.free === 98);
    const total = await R.receiveGatePass(orgId, pass([{ ...trimLine, itemId: fabric, dyeLotNo: "", rollsGate: 2, weightGate: 50, rollsReceived: 2, weightReceived: 50 }], `T-${stamp}`), null);
    receipts.push(total.id);
    const tl = total.lots[0].id;
    const unreasoned = await refused(Rolls.setLotRolls(orgId, tl, "24 25"));
    check("rolls that do not add up need a reason", !!unreasoned && /add up to/.test(unreasoned), unreasoned ?? "");
    const fixed = await Rolls.setLotRolls(orgId, tl, "24 25", { reason: "reweighed" });
    const [tlot] = await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, tl));
    const [tmove] = await db.select().from(S.inventoryMovements).where(and(eq(S.inventoryMovements.lotId, tl), eq(S.inventoryMovements.movementType, "receipt")));
    const [tplace] = await db.select({ q: sql<string>`sum(${S.inventoryLotLocations.qty})` }).from(S.inventoryLotLocations).where(eq(S.inventoryLotLocations.lotId, tl));
    check("with a reason the received weight is corrected everywhere and the old figure kept",
      Number(tlot.remainingQty) === 49 && Number(tlot.origQty) === 49 && Number(tmove.qty) === 49 && Number(tplace.q) === 49 && fixed.corrections[0]?.oldWeight === 50 && fixed.gate?.weight === 50);

    // ── nothing posted, own stock unchanged ──
    check("no journal entry", (await journals()) === journalsBefore);
    check("our own stock is unchanged", (await ownStock()) === stockBefore);

    // ── dye lot locks once a batch starts ──
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E jet ${stamp}` } as any).returning({ id: S.workCentres.id });
    workCentreId = wc.id;
    const [batch] = await db.insert(S.processBatches).values({ orgId, workCentreId, plannedQty: "5", status: "Planned", ownerPartyId: exporter } as any).returning({ id: S.processBatches.id });
    batchId = batch.id;
    await db.insert(S.processBatchLots).values({ orgId, batchId, lotId: trm.id, qty: "5" });
    await R.setLotDyeLot(orgId, fab.id, { dyeLotNo: `${lotNo}-B` }, null);
    await R.setLotDyeLot(orgId, fab.id, { dyeLotNo: lotNo }, null);
    check("before a batch starts the dye lot can change", true);
    await db.update(S.processBatches).set({ status: "Running" }).where(eq(S.processBatches.id, batchId));
    const locked = await refused(R.setLotDyeLot(orgId, fab.id, { dyeLotNo: `${lotNo}-C` }, null));
    check("after a batch starts on any lot of it, it cannot", !!locked && /already started/.test(locked), locked ?? "");
    await db.delete(S.processBatches).where(eq(S.processBatches.id, batchId));

    // ── converting keeps the details; void frees the gate pass ──
    await Rolls.setLotRolls(orgId, tl, "");
    const re = await O.relotLot(orgId, { lotId: tl, date: "2026-12-22", targets: [{ qty: 20 }] }, null);
    const [carried] = await db.select().from(S.lotReceiving).where(eq(S.lotReceiving.lotId, re.lots[0].id));
    check("a converted lot keeps its shade but not the gate pass figures", carried?.shadeId === navy.id && carried?.weightGate === null);

    await O.voidClientReceipt(orgId, first.id);
    const again = await R.receiveGatePass(orgId, pass([line({ diffReason: "scale" })]), null);
    receipts.push(again.id);
    check("after voiding, the same gate pass is accepted again", !!again.id);

    // A number typed for the wrong shade must not stay taken once its receipt is voided.
    const typo = await R.receiveGatePass(orgId, { ...pass([line({ diffReason: "scale", dyeLotNo: "TYPO-" + stamp })]), gatePassNo: "TYPO-" + stamp }, null);
    receipts.push(typo.id);
    await O.voidClientReceipt(orgId, typo.id);
    const reused = await refused(R.receiveGatePass(orgId, { ...pass([line({ diffReason: "scale", shadeId: nearSaved.shade!.id, dyeLotNo: "TYPO-" + stamp })]), gatePassNo: "TYPO2-" + stamp }, null).then(x => { receipts.push(x.id); }));
    check("after a void the dye lot number can be used again for another shade", reused === null, reused ?? "");
    check("still no journal entry and our stock unchanged", (await journals()) === journalsBefore && (await ownStock()) === stockBefore);
  } finally {
    if (batchId) await db.delete(S.processBatches).where(eq(S.processBatches.id, batchId));
    if (workCentreId) await db.delete(S.workCentres).where(eq(S.workCentres.id, workCentreId));
    if (items.length) {
      await db.delete(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), inArray(S.inventoryMovements.itemId, items)));
      await db.delete(S.lotRelots).where(and(eq(S.lotRelots.orgId, orgId), inArray(S.lotRelots.fromLotId,
        db.select({ id: S.inventoryLots.id }).from(S.inventoryLots).where(inArray(S.inventoryLots.itemId, items)))));
      await db.delete(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), inArray(S.inventoryLots.itemId, items)));
      await db.delete(S.apItems).where(inArray(S.apItems.id, items));
    }
    if (parties.length) {
      await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.partyId, parties));
      await db.delete(S.dyeLots).where(inArray(S.dyeLots.partyId, parties));
      await db.delete(S.shades).where(inArray(S.shades.partyId, parties));
      await db.delete(S.parties).where(inArray(S.parties.id, parties));
    }
    if (settingsBefore) await db.update(S.receivingSettings).set({ weightLimitPct: settingsBefore.weightLimitPct }).where(eq(S.receivingSettings.orgId, orgId));
    else await db.delete(S.receivingSettings).where(eq(S.receivingSettings.orgId, orgId));
    console.log(`cleaned up ${receipts.length} receipts, ${items.length} materials, ${parties.length} exporters`);
  }
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
