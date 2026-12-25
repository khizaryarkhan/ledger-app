/**
 * Dev-database check of dye lots (0176): splitting a received line, gate pass shares, lot numbers, batches with body and
 * rib, roll lists, the locks once dyeing starts, and that nothing reaches the ledger or our own stock. Cleans up.
 *
 *   npx tsx scripts/_e2e_dye_lots.ts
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
  const R = await import("../lib/dyeing/receiving-server");
  const H = await import("../lib/dyeing/shades-server");
  const D = await import("../lib/dyeing/dye-lot-server");
  const B = await import("../lib/dyeing/batches-server");
  const O = await import("../lib/dyeing/owned-stock-server");
  const J = await import("../lib/dyeing/job-flow-server");
  // The Job Board's reading of a lot: stage, then the next step.
  const at = async (id: string, want: string, when: string) => {
    const { flow } = await J.jobFlowOf(orgId, id);
    const got = `${flow.stage}/${flow.next?.action ?? "-"}`;
    check(`job board ${when}: ${want}`, got === want, got);
  };

  const orgs = await db.select({ id: S.organisations.id }).from(S.organisations).limit(2);
  const [orgId, otherOrg] = [orgs[0].id, orgs[1].id];
  const stamp = Date.now();
  const items: string[] = [];
  let partyId = "", machine = "";
  const material = async (name: string) => {
    const [i] = await db.insert(S.apItems).values({ orgId, source: "native", name: `${name} ${stamp}`, customerMaterial: true, productType: "RawMaterial", baseUom: "kg", status: "Active", materialSpec: { type: "fabric" } } as any).returning({ id: S.apItems.id });
    items.push(i.id); return i.id;
  };
  const journals = async () => Number((await db.select({ n: sql<number>`count(*)::int` }).from(S.journalEntries).where(eq(S.journalEntries.orgId, orgId)))[0].n);

  try {
    const [p] = await db.insert(S.parties).values({ orgId, partyType: "customer", name: `E2E Dye Exporter ${stamp}` } as any).returning({ id: S.parties.id });
    partyId = p.id;
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E jet ${stamp}`, maxLoad: "250", liquorRatio: "8" } as any).returning({ id: S.workCentres.id });
    machine = wc.id;
    const terry = await material("E2E terry"), rib = await material("E2E rib");
    const navy = (await H.createShade(orgId, { partyId, name: "E2E Navy", depth: "dark" }, null)).shade!;
    const before = await journals();
    const line = (more: object) => ({ shadeId: navy.id, processes: ["Reactive"], method: "total", ...more });
    const receipt = await R.receiveGatePass(orgId, {
      partyId, gatePassNo: `D-${stamp}`, gatePassDate: "2026-12-20", receivedDate: "2026-12-21", expectedDate: "2026-12-30",
      lines: [
        line({ itemId: terry, rollsGate: 18, weightGate: 421, rollsReceived: 18, weightReceived: 420 }),
        line({ itemId: rib, rollsGate: 2, weightGate: 38.5, method: "rolls", rolls: "19.5 19" }),
      ],
    } as any, null);
    const lots = await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.sourceId, receipt.id));
    const t = lots.find(l => l.itemId === terry)!.id, r = lots.find(l => l.itemId === rib)!.id;
    const mine = async () => (await D.waitingLines(orgId)).filter(l => l.partyId === partyId);

    const waiting = await mine();
    check("both received lines wait for a lot", waiting.length === 2 && waiting.find(l => l.lotId === t)!.freeKg === 420 && waiting.find(l => l.lotId === r)!.rolls?.length === 2);
    const ribRolls = waiting.find(l => l.lotId === r)!.rolls!.map(x => x.id);

    const zeroRolls = await refused(D.createDyeLot(orgId, { dyeLotNo: `7817 E-${stamp}`, lines: [{ lotId: t, rolls: 0, kg: 100 }] }, null));
    check("kg without rolls is refused", /at least 1/.test(zeroRolls), zeroRolls);
    const lotNo = `E2E ${stamp}`;
    const first = await D.createDyeLot(orgId, { dyeLotNo: lotNo, lines: [{ lotId: t, rolls: 9, kg: 210 }, { lotId: r, rollIds: ribRolls }] }, null);
    let d = await D.dyeLotDetail(orgId, first.id);
    const half = (await mine()).find(l => l.lotId === t)!;
    check("the line is split, and the rest stays waiting", half.freeKg === 210 && half.freeRolls === 9 && (await mine()).length === 1, `${half.freeKg}/${half.freeRolls}`);
    check("gate pass weight is shared", d.lines.find(l => l.lotId === t)!.gateShareKg === 210.5);
    check("process and completion date come from the lines", d.processes?.join() === "Reactive" && d.expectedDate === "2026-12-30", `${d.processes} ${d.expectedDate}`);
    const dupNo = await refused(D.createDyeLot(orgId, { dyeLotNo: ` e2e${stamp} `, lines: [{ lotId: t, rolls: 9, kg: 210 }] }, null));
    check("a number is unique ignoring spaces and capitals", /already exists/.test(dupNo), dupNo);
    const next = await D.suggestLotNo(orgId, "Reactive");
    check("the next number continues the last", next === `E2E ${stamp + 1}`, String(next));

    const second = await D.createDyeLot(orgId, { dyeLotNo: next!, lines: [{ lotId: t, rolls: 9, kg: 210 }] }, null);
    const d2 = await D.dyeLotDetail(orgId, second.id);
    check("the two gate pass shares add back exactly", d2.lines[0].gateShareKg === 210.5 && d.lines.find(l => l.lotId === t)!.gateShareKg! + d2.lines[0].gateShareKg! === 421);
    check("nothing is left waiting", (await mine()).length === 0);
    const split = (await (await import("@/lib/dyeing/lot-receiving-server")).receivingByLot(orgId, [t])).get(t);
    check("a lot split over two dye lots links to both", split?.dyeLots.map(x => x.id).sort().join() === [first.id, second.id].sort().join() && !!split?.receiptId, JSON.stringify(split));

    const old = await refused(B.createLoads(orgId, { lotIds: [t], loads: [{ workCentreId: machine, qty: 10 }] }, null));
    check("a line in a dye lot cannot be planned from stock", /dye lot/.test(old), old);
    const conv = await refused(O.relotLot(orgId, { lotId: t, targets: [{ qty: 10 }] } as any, null));
    check("nor converted", /dye lot/.test(conv), conv);

    const over = await refused(D.planDyeBatches(orgId, first.id, { batches: [{ workCentreId: machine, shares: [{ lotId: t, rolls: 9, kg: 215 }] }] }, null));
    check("batching more than the lot holds is refused", /more than the lot holds/.test(over), over);
    const planned = await D.planDyeBatches(orgId, first.id, { batches: [
      { workCentreId: machine, shares: [{ lotId: t, rolls: 9, kg: 210 }, { lotId: r, rolls: 1, kg: 0.5 }] },
      { workCentreId: machine, liquorRatio: 6, shares: [{ lotId: r, rolls: 1, kg: 0.5 }] },
    ] }, null);
    d = await D.dyeLotDetail(orgId, first.id);
    check("two batches, rib weights taken from its rolls", planned.batches.length === 2 && d.batches[0].qty === 229.5 && d.batches[1].qty === 19, d.batches.map(b => b.qty).join(","));
    check("liquor ratio from the machine unless given", d.batches[0].liquorRatio === 8 && d.batches[1].liquorRatio === 6);
    check("nothing left unbatched", d.lines.every(l => l.unbatchedKg === 0 && l.unbatchedRolls === 0), JSON.stringify(d.lines.map(l => [l.unbatchedKg, l.unbatchedRolls])));
    check("status is Planned", d.state.label === "Planned", d.state.label);
    check("the planned quantity is held once, so the other lot can still plan its half",
      (await D.dyeLotDetail(orgId, second.id)).lines[0].unbatchedKg === 210);

    await B.setLoadStatus(orgId, planned.batches[0].id, "Running");
    d = await D.dyeLotDetail(orgId, first.id);
    check("status shows the slower part with a count", d.started && d.state.label === "Planned · 1 of 2 started", d.state.label);
    const renum = await refused(D.updateDyeLot(orgId, first.id, { dyeLotNo: `${lotNo}x` }));
    const rm = await refused(D.removeDyeLotLine(orgId, first.id, r));
    const del = await refused(D.deleteDyeLot(orgId, first.id));
    check("once a batch starts the number, lines and lot are fixed", /fixed/.test(renum) && /fixed/.test(rm) && /cannot be deleted/.test(del), [renum, rm, del].join(" | "));
    await D.updateDyeLot(orgId, first.id, { labDip: "approved", expectedDate: "2027-01-02" });
    check("but lab dip and date can change", (await D.dyeLotDetail(orgId, first.id)).labDip === "approved");

    await D.planDyeBatches(orgId, second.id, { batches: [{ workCentreId: machine, shares: [{ lotId: t, rolls: 9, kg: 210 }] }] }, null);
    await D.deleteDyeLot(orgId, second.id);
    const back = (await mine()).find(l => l.lotId === t);
    const cancelled = await db.select().from(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), eq(S.processBatches.workCentreId, machine), eq(S.processBatches.status, "Cancelled")));
    check("deleting a draft lot frees its goods and cancels its planned batches", back?.freeKg === 210 && back.freeRolls === 9 && cancelled.length === 1, `${back?.freeKg}/${back?.freeRolls} ${cancelled.length}`);

    // A roll that was in a cancelled batch is free again after its draft lot is deleted.
    const spare = await R.receiveGatePass(orgId, { partyId, gatePassNo: `R-${stamp}`, gatePassDate: "2026-12-20", receivedDate: "2026-12-21",
      lines: [line({ itemId: rib, rollsGate: 2, weightGate: 30, method: "rolls", rolls: "15 15" })] } as any, null);
    const [sl] = await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.sourceId, spare.id));
    const rollIds = (await mine()).find(l => l.lotId === sl.id)!.rolls!.map(q => q.id);
    const draft = await D.createDyeLot(orgId, { dyeLotNo: `R ${stamp}`, lines: [{ lotId: sl.id, rollIds }] }, null);
    await D.planDyeBatches(orgId, draft.id, { batches: [{ workCentreId: machine, shares: [{ lotId: sl.id, rolls: 2, kg: 30 }] }] }, null);
    await D.deleteDyeLot(orgId, draft.id);
    const freed = (await mine()).find(l => l.lotId === sl.id);
    check("rolls of a cancelled batch are free again", freed?.freeRolls === 2 && freed.freeKg === 30, `${freed?.freeRolls}/${freed?.freeKg}`);

    // The same rolls, taken into a new lot after their old one was deleted, can be planned again.
    const again = await D.createDyeLot(orgId, { dyeLotNo: `R2 ${stamp}`, lines: [{ lotId: sl.id, rollIds }] }, null);
    const seen = (await D.dyeLotDetail(orgId, again.id)).lines[0];
    check("they are plannable in the new lot", seen.unbatchedRolls === 2 && seen.unbatchedKg === 30, `${seen.unbatchedRolls}/${seen.unbatchedKg}`);
    const other = await refused(R.receiveGatePass(orgId, { partyId, gatePassNo: `P-${stamp}`, gatePassDate: "2026-12-20", receivedDate: "2026-12-21",
      lines: [line({ itemId: rib, processes: ["Disperse"], dyeLotNo: `R2 ${stamp}`, rollsGate: 1, weightGate: 5, rollsReceived: 1, weightReceived: 5 })] } as any, null));
    check("a second process asked in one dye lot does not block receiving", other === "", other);
    const loose = await R.receiveGatePass(orgId, { partyId, gatePassNo: `S-${stamp}`, gatePassDate: "2026-12-20", receivedDate: "2026-12-21",
      lines: [line({ itemId: rib, rollsGate: 2, weightGate: 20, rollsReceived: 2, weightReceived: 20 })] } as any, null);
    const [ll] = await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.sourceId, loose.id));
    const stock = await B.createLoads(orgId, { lotIds: [ll.id], loads: [{ workCentreId: machine, qty: 8 }] }, null);
    const early = await refused(D.createDyeLot(orgId, { dyeLotNo: `S ${stamp}`, lines: [{ lotId: ll.id, rolls: 2, kg: 12 }] }, null));
    check("a line with an open stock batch waits", /open outside a dye lot/.test(early), early);
    await B.setLoadStatus(orgId, stock.loads[0].id, "Cancelled");

    const Routes = await import("../lib/dyeing/routes-server");
    const hadRoutes = (await db.select().from(S.processRoutes).where(eq(S.processRoutes.orgId, orgId))).length;
    check("built-in routes are used until any are saved", hadRoutes > 0 || (await Routes.listRoutes(orgId)).length === 5);
    const routed = (await D.dyeLotDetail(orgId, first.id)).lines;
    check("each line has a route with the dye step", routed.every(l => l.route.includes("dye") && !l.routeEdited), JSON.stringify(routed.map(l => l.route)));
    await Routes.setLineRoute(orgId, first.id, t, ["dye", "stenter"]);
    const changed = (await D.dyeLotDetail(orgId, first.id)).lines.find(l => l.lotId === t)!;
    check("a line's route can be changed", changed.routeEdited && changed.route.join() === "dye,stenter", changed.route.join());
    const bad = await refused(Routes.setLineRoute(orgId, first.id, t, ["hydro"]));
    check("and always keeps the dye step", /Dye/.test(bad), bad);
    await Routes.setLineRoute(orgId, first.id, t, null);
    check("clearing follows the rules again", !(await D.dyeLotDetail(orgId, first.id)).lines.find(l => l.lotId === t)!.routeEdited);
    if (!hadRoutes) {
      const saved = await Routes.saveRoutes(orgId, [{ name: "Only", steps: ["dye", "dry"] }]);
      check("saved routes replace the built-in ones", saved.length === 1 && (await D.dyeLotDetail(orgId, first.id)).lines[0].route.join() === "dye,dry");
      const twice = await refused(Routes.saveRoutes(orgId, [{ name: "A", steps: ["dye"] }, { name: "B", steps: ["dye"] }]));
      check("two routes chosen by the same details are refused", /same details/.test(twice), twice);
      await db.delete(S.processRoutes).where(eq(S.processRoutes.orgId, orgId));
    }

    // ── pre-flight ──
    const P = await import("../lib/dyeing/preflight-server");
    const Sch = await import("../lib/dyeing/schedule-server");
    const light = (await H.createShade(orgId, { partyId, name: "E2E Ivory", depth: "light" }, null)).shade!;
    const pale = await R.receiveGatePass(orgId, { partyId, gatePassNo: `L-${stamp}`, gatePassDate: "2026-12-20", receivedDate: "2026-12-21",
      lines: [line({ itemId: rib, shadeId: light.id, rollsGate: 2, weightGate: 40, rollsReceived: 2, weightReceived: 40 })] } as any, null);
    const [pl] = await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.sourceId, pale.id));
    const paleLot = await D.createDyeLot(orgId, { dyeLotNo: `L ${stamp}`, labDip: "pending", lines: [{ lotId: pl.id, rolls: 2, kg: 40 }] }, null);
    const day = "2026-12-28";
    const made = await D.planDyeBatches(orgId, paleLot.id, { batches: [{ workCentreId: machine, plannedStart: day, shares: [{ lotId: pl.id, rolls: 2, kg: 40 }] }] }, null);
    const pb = made.batches[0].id;
    await db.update(S.workCentres).set({ changeoverMinutes: 120, shadeDepths: ["light"] }).where(eq(S.workCentres.id, machine));
    let pre = await P.preflightFor(orgId, pb);
    check("a pending lab dip blocks, and the rest warns", pre.blocks.length === 1 && pre.warnings.some(w => /No formula/.test(w)), JSON.stringify(pre));
    check("a lighter shade after a darker one asks for a clean-down", pre.cleanDown, JSON.stringify(pre.warnings));
    const noAdmin = await refused(P.assertCanStart(orgId, pb, false, "x"));
    const noReason = await refused(P.assertCanStart(orgId, pb, true, ""));
    check("only an admin with a reason may start it anyway", /admin/.test(noAdmin) && /reason/i.test(noReason), noAdmin + " | " + noReason);
    await P.assertCanStart(orgId, pb, true, "Buyer approved by phone");
    const [kept] = await db.select().from(S.processBatches).where(eq(S.processBatches.id, pb));
    check("the reason is kept on the batch", kept.startOverrideReason === "Buyer approved by phone");
    await D.updateDyeLot(orgId, paleLot.id, { isSample: true });
    check("a sample run is never held for a lab dip", (await P.preflightFor(orgId, pb)).blocks.length === 0);
    pre = await P.recordCleanDown(orgId, pb);
    check("recording the clean-down clears the warning", !pre.cleanDown, JSON.stringify(pre.warnings));
    const board = await Sch.scheduleBoard(orgId, day, 3, 0);
    const onBoard = board.batches.find(b => b.id === pb);
    check("the schedule shows depth and unchecked chemicals", onBoard?.depth === "light" && onBoard.noFormula === true, JSON.stringify(onBoard));
    check("and orders a day", (await Sch.orderDay(orgId, machine, day)).ordered === 1);

    // ── in-process controls ──
    const Fin = await import("../lib/dyeing/finishing-server");
    const Ing = await import("../lib/accounting/load-ingredients");
    await db.update(S.workCentres).set({ parallelUnits: 5 }).where(eq(S.workCentres.id, machine));
    const wet = await R.receiveGatePass(orgId, { partyId, gatePassNo: `F-${stamp}`, gatePassDate: "2026-12-20", receivedDate: "2026-12-21", lines: [
      line({ itemId: terry, rollsGate: 4, weightGate: 100, rollsReceived: 4, weightReceived: 100, greyWidth: 34, greyWidthForm: "tube", reqGsm: 180, reqWidth: 60, reqWidthForm: "open", greyGsm: 160 }),
      line({ itemId: rib, rollsGate: 1, weightGate: 20, rollsReceived: 1, weightReceived: 20, reqGsm: 200, reqWidth: 30, reqWidthForm: "tube", greyWidth: 30, greyWidthForm: "tube", greyGsm: 190 })] } as any, null);
    const wl = await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.sourceId, wet.id));
    const wt = wl.find(l => l.itemId === terry)!.id, wr = wl.find(l => l.itemId === rib)!.id;
    const fLot = await D.createDyeLot(orgId, { dyeLotNo: `F ${stamp}`, lines: [{ lotId: wt, rolls: 4, kg: 100 }, { lotId: wr, rolls: 1, kg: 20 }] }, null);
    await at(fLot.id, "plan/plan", "with no batch");
    const fb = (await D.planDyeBatches(orgId, fLot.id, { batches: [{ workCentreId: machine, shares: [{ lotId: wt, rolls: 4, kg: 100 }, { lotId: wr, rolls: 1, kg: 20 }] }] }, null)).batches[0].id;
    await D.updateDyeLot(orgId, fLot.id, { processes: ["Reactive", "Disperse"] });
    check("a blend takes two processes, set on the dye lot", (await D.dyeLotDetail(orgId, fLot.id)).processes?.join() === "Reactive,Disperse");
    const mixedWash = await refused(D.updateDyeLot(orgId, fLot.id, { processes: ["Wash only", "Reactive"] }));
    check("wash only stands alone", /combined/.test(mixedWash), mixedWash);
    await Routes.setLineRoute(orgId, fLot.id, wt, ["heat_set", "dye", "hydro", "slit", "dry", "stenter", "compact"], ["Heat-set", "Bio-polish"]);
    const treated = (await D.dyeLotDetail(orgId, fLot.id)).lines.find(l => l.lotId === wt)!;
    check("treatments are kept per line", treated.finishes.join() === "Heat-set,Bio-polish", treated.finishes.join());
    await Routes.setLineRoute(orgId, fLot.id, wt, null);
    await at(fLot.id, "planned/formula", "planned without a formula");
    await B.setLoadStatus(orgId, fb, "Running");
    await at(fLot.id, "dyeing/work", "in the bath");
    let st = await Fin.finishingState(orgId, fb);
    const tl = () => st.lines.find(l => l.lotId === wt)!, rl = () => st.lines.find(l => l.lotId === wr)!;
    check("each line shows its own steps", tl().after.map(s => s.step).join() === "hydro,slit,dry,stenter,compact" && rl().after.map(s => s.step).join() === "hydro,dry,compact", tl().after.map(s => s.step).join() + " | " + rl().after.map(s => s.step).join());
    const tooSoon = await refused(Fin.recordStep(orgId, fb, { lotId: wt, step: "hydro" }, null));
    check("no finishing step before the bath is drained", /Drain/.test(tooSoon), tooSoon);
    const noMatch = await refused(Fin.drain(orgId, fb, false, ""));
    check("the bath cannot be drained without a match", /Match/.test(noMatch), noMatch);
    await Fin.recordShade(orgId, fb, { result: "topup", note: "a little more navy" }, null);
    await Fin.recordShade(orgId, fb, { result: "match" }, null);
    const theirs = await refused(Fin.addTopUp(orgId, fb, { itemId: terry, qty: 1 }));
    check("a top-up cannot use a customer\u0027s goods", /never an ingredient/.test(theirs), theirs);
    await Fin.drain(orgId, fb, false, "");
    check("after a match it drains", !!(await Fin.finishingState(orgId, fb)).drainedAt);
    await at(fLot.id, "finishing/work", "drained");
    const noCancel = await refused(B.setLoadStatus(orgId, fb, "Cancelled"));
    check("a drained batch cannot be cancelled", /drained/.test(noCancel), noCancel);
    const fixedRoute = await refused((await import("../lib/dyeing/routes-server")).setLineRoute(orgId, fLot.id, wt, ["dye", "dry"]));
    check("and its route is fixed", /fixed/.test(fixedRoute), fixedRoute);
    const fixedProcess = await refused(D.updateDyeLot(orgId, fLot.id, { processes: ["Vat"] }));
    check("and so is its process", /fixed/.test(fixedProcess), fixedProcess);
    st = await Fin.finishingState(orgId, fb);
    const order = await refused(Fin.recordStep(orgId, fb, { lotId: wt, step: "dry" }, null));
    check("steps are done in order", /in order/.test(order), order);
    for (const s of ["hydro", "slit", "dry"]) await Fin.recordStep(orgId, fb, { lotId: wt, step: s, operator: "A" }, null);
    await Fin.recordStep(orgId, fb, { lotId: wt, step: "stenter", settings: { temp: 170, speed: 22, overfeed: 30, width: 60 }, measures: { gsm: 182, width: 60 } }, null);
    for (const s of ["hydro", "dry"]) await Fin.recordStep(orgId, fb, { lotId: wr, step: s }, null);
    const noKg = await refused(Fin.recordStep(orgId, fb, { lotId: wr, step: "compact" }, null));
    check("the last step needs the finished weight", /finished weight/.test(noKg), noKg);
    await Fin.recordStep(orgId, fb, { lotId: wr, step: "compact", outKg: 19, outRolls: 1 }, null);
    let [row] = await db.select().from(S.processBatches).where(eq(S.processBatches.id, fb));
    check("the batch stays open while a line is unfinished", row.status === "Running");
    const done = await Fin.recordStep(orgId, fb, { lotId: wt, step: "compact", settings: { temp: 130 }, outKg: 94, outRolls: 4 }, null);
    [row] = await db.select().from(S.processBatches).where(eq(S.processBatches.id, fb));
    check("and finishes with the last line, in and out added up", !!done && row.status === "Done" && Number(row.actualInQty) === 120 && Number(row.actualOutQty) === 113, `${row.status} ${row.actualInQty} ${row.actualOutQty}`);
    // ── a wrong weight is questioned, and can be put right while nothing rests on it ──
    const gain = await refused(Fin.correctFinished(orgId, fb, { lotId: wt, outKg: 101, reason: "typed wrong" }));
    check("more out than in is questioned", /more came out than went in/.test(gain), gain);
    check("a correction says why", /Say why/.test(await refused(Fin.correctFinished(orgId, fb, { lotId: wt, outKg: 93 }))));
    const fixed = await Fin.correctFinished(orgId, fb, { lotId: wt, outKg: 101, reason: "e2e", confirmed: true });
    [row] = await db.select().from(S.processBatches).where(eq(S.processBatches.id, fb));
    check("the line and the batch total change together", fixed.from === 94 && Number(row.actualOutQty) === 120, `${fixed.from} -> ${row.actualOutQty}`);
    await Fin.correctFinished(orgId, fb, { lotId: wt, outKg: 94, outRolls: 4, reason: "back" });
    const listed = (await B.listLoads(orgId)).find(l => l.id === fb);
    check("the batch list knows what is still here", listed?.left === 113, String(listed?.left));
    const W = await import("../lib/dyeing/my-work-server"), { workTasks } = await import("../lib/dyeing/my-work");
    const tasksNow = async () => workTasks({ ...(await W.myWorkFacts(orgId, "2026-12-23", 0)).facts, waiting: [] }).filter(t => t.act.kind === "job" && t.act.job.id === fLot.id);
    const qual = await tasksNow();
    check("My Work gives the finished lot to quality", qual.some(t => t.role === "quality"), qual.map(t => t.key).join());
    const hints = await (await import("../lib/dyeing/planning-hints")).planningHints(orgId, fLot.id, "2026-12-23", 0);
    check("planning help lists machine days", hints.days.length > 0);
    const T = await import("../lib/dyeing/tracking-server");
    // ── testing report ──
    const Test = await import("../lib/dyeing/testing-server");
    const TDel = await import("../lib/dyeing/delivery-server");
    const hadOrgLimits = (await db.select().from(S.testLimits).where(eq(S.testLimits.orgId, orgId))).length > 0;
    await Test.saveLimits(orgId, { partyId, limits: { shrinkLPct: 5 }, reportRequired: true });
    const shipRows = async () => (await TDel.deliverableFor(orgId, partyId)).filter(r => r.batchId === fb);
    check("without a report nothing of the lot can be delivered", (await shipRows()).every(r => r.blocked === "report" && r.available === 0), JSON.stringify((await shipRows()).map(r => r.blocked)));
    await at(fLot.id, "check/report", "finished, report needed");
    const tdraft = await Test.draftFor(orgId, fLot.id);
    check("the draft starts from the finishing figures", !tdraft.notReady && tdraft.lines.find(l => l.lotId === wt)!.measured.finGsm === 182, JSON.stringify(tdraft.lines.map(l => l.measured)));
    const figures = (shrinkL: number) => ({ dyeLotId: fLot.id, testDate: "2026-12-23", lines: [{ lotId: wt, figures: { finGsm: 182, finWidth: 60, shrinkL } }, { lotId: wr, figures: { shrinkL: -2 } }] });
    const failed = await Test.createReport(orgId, figures(-8), false, null);
    check("a figure outside its limit fails the report", failed.result === "Fail" && failed.revision === 1, JSON.stringify(failed));
    check("and keeps the goods back", (await shipRows()).every(r => r.blocked === "failed"));
    await at(fLot.id, "check/report", "after a failed report");
    const notAdmin = await refused(Test.createReport(orgId, { ...figures(-8), result: "Pass", concessionReason: "ok" }, false, null));
    check("only an admin passes a fail", /admin/.test(notAdmin), notAdmin);
    const retest = await Test.createReport(orgId, figures(-4), false, null);
    check("a re-test is version 2 of the same report and passes", retest.revision === 2 && retest.reportNo === failed.reportNo && retest.result === "Pass", JSON.stringify(retest));
    const all = (await Test.draftFor(orgId, fLot.id)).reports;
    check("the failed version is kept", all.length === 2 && all[1].result === "Fail");
    check("a passed report releases the goods", (await shipRows()).some(r => r.available > 0));
    await at(fLot.id, "ready/deliver", "after a passed re-test");
    const hist = (await Test.gsmHistory(orgId)).filter(h => h.reportNo === retest.reportNo);
    check("finished GSM is kept for the next receipt", hist.some(h => h.gsm === 182 && h.reqGsm === 180), JSON.stringify(hist));
    // ── delivery challan ──
    const ribShare = async () => (await TDel.deliverableFor(orgId, partyId)).find(r => r.batchId === fb && r.lotId === wr)!;
    const send = async (qty: number, rolls: number) => TDel.postDelivery(orgId, { partyId, date: "2026-12-23", vehicle: "LEA-1", driver: "A", lines: [{ batchId: fb, lotId: wr, qty, rolls }] }, null);
    const ribBefore = await ribShare();
    check("a share knows its grey weight and dye lot", ribBefore.challan?.greyTotal === 20 && ribBefore.challan.dyeLotNo === "F " + stamp, JSON.stringify(ribBefore.challan));
    const one = await send(7, 0);
    const two = await send((await ribShare()).available, 1);
    await at(fLot.id, "ready/deliver", "part delivered");
    const late = await refused(Fin.correctFinished(orgId, fb, { lotId: wt, outKg: 93, reason: "too late" }));
    check("once goods left, the weight stays", /Delivered on/.test(late), late);
    const part = (await J.jobBoard(orgId, true)).jobs.find(j => j.id === fLot.id);
    check("the list shows how much has gone, and that nothing is rework", !!part && part.deliveredKg > 0 && part.deliveredKg < part.kg && !part.reworking, `${part?.deliveredKg}/${part?.kg} ${part?.reworking}`);
    check("the part already gone can be billed", (await J.jobFlowOf(orgId, fLot.id)).flow.also.some(a => a.action === "invoice"));
    const notes = [await TDel.deliveryNote(orgId, one.id), await TDel.deliveryNote(orgId, two.id)];
    const greys = notes.map(n => n.lines[0].challan!.grey!);
    check("two part deliveries add back to the grey weight", Math.abs(greys[0] + greys[1] - 20) < 0.001, greys.join(" + "));
    const otd = (await import("@/lib/dyeing/on-time-server")).onTimeReport;
    const lotRow = async () => (await otd(orgId, "2026-12-23", null, null)).lots.find(l => l.dyeLotNo === "F " + stamp)!;
    const rest = (await TDel.deliverableFor(orgId, partyId)).filter(r => r.challan?.dyeLotNo === "F " + stamp && r.available > 0);
    check("on time: not delivered while goods are still with us", !rest.length || (await lotRow()).finalDate === null);
    const third = rest.length ? await TDel.postDelivery(orgId, { partyId, date: "2026-12-23", lines: rest.map(r => ({ batchId: r.batchId, lotId: r.lotId, qty: r.available })) }, null) : null;
    const judged = await lotRow();
    check("on time: judged by the delivery that completed the lot", judged.finalDate === "2026-12-23", JSON.stringify(judged));
    await at(fLot.id, "invoice/invoice", "all delivered");
    const board2 = await J.jobBoard(orgId, false);
    check("the board lists the open jobs and what waits for a lot", board2.jobs.some(j => j.id === fLot.id) && board2.waiting.some(w => w.partyId === partyId));
    check("another organisation cannot read a job", /not found/.test(await refused(J.jobFlowOf(otherOrg, fLot.id))));
    if (third) await TDel.voidDelivery(orgId, third.id);
    check("the challan keeps lot, colour, vehicle and number", notes[0].vehicle === "LEA-1" && notes[0].lines[0].challan!.colour === "E2E Navy" && !!notes[0].deliveryNo, notes[0].deliveryNo + " " + notes[0].lines[0].challan!.colour);
    await TDel.voidDelivery(orgId, two.id);
    await TDel.voidDelivery(orgId, one.id);
    const col = (await H.createShade(orgId, { partyId, name: "E2E Coloro " + stamp, depth: "dark", matchAgainst: "coloro", colorRef: "130-20-15" }, null)).shade!;
    check("a colour keeps its standard and reference", col.matchAgainst === "coloro" && col.colorRef === "130-20-15");
    await db.delete(S.testReports).where(eq(S.testReports.dyeLotId, fLot.id));
    await db.delete(S.loadChecks).where(and(eq(S.loadChecks.batchId, fb), eq(S.loadChecks.name, "Testing report")));
    await Test.saveLimits(orgId, { partyId, clear: true });
    if (!hadOrgLimits) await db.delete(S.testLimits).where(eq(S.testLimits.orgId, orgId));
    const loss = await T.lossRowsFor(orgId, [wt, wr]);
    check("each line keeps its own loss", loss.find(l => l.lotId === wt)?.lossQty === 6 && loss.find(l => l.lotId === wr)?.lossQty === 1, JSON.stringify(loss.map(l => [l.lossQty])));
    const Del = await import("../lib/dyeing/delivery-server");
    const state = (await D.dyeLotDetail(orgId, fLot.id)).state.label;
    check("the lot reads Dyed once all are weighed", state === "Dyed", state);
    const sPrev = await db.select().from(S.batchSteps).where(and(eq(S.batchSteps.batchId, fb), eq(S.batchSteps.step, "stenter")));
    check("the stenter settings are kept", (sPrev[0]?.settings as any)?.temp === 170);
    const none = await Ing.ingredientsFor(orgId, fb);
    check("with no formula and no top-up nothing is used up", !none.consumed);
    const Comp = await db.select().from(S.processBatchLots).where(eq(S.processBatchLots.batchId, fb));
    check("finished rolls are kept per line", Comp.reduce((s, c) => s + (c.outRolls ?? 0), 0) === 5);
    void Del;

    const x = await refused(D.dyeLotDetail(otherOrg, first.id));
    check("another organisation cannot see the lot", /not found/.test(x), x);
    check("nothing posted to the books", (await journals()) === before);
  } finally {
    await db.delete(S.batchSteps).where(and(eq(S.batchSteps.orgId, orgId), sql`batch_id in (select id from process_batches where work_centre_id = ${machine || "00000000-0000-0000-0000-000000000000"})`));
    await db.delete(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), eq(S.processBatches.workCentreId, machine || "00000000-0000-0000-0000-000000000000")));
    if (items.length) {
      await db.delete(S.inventoryMovements).where(and(eq(S.inventoryMovements.orgId, orgId), inArray(S.inventoryMovements.itemId, items)));
      await db.delete(S.inventoryLots).where(and(eq(S.inventoryLots.orgId, orgId), inArray(S.inventoryLots.itemId, items)));
      await db.delete(S.apItems).where(inArray(S.apItems.id, items));
    }
    if (partyId) {
      await db.delete(S.clientReceipts).where(eq(S.clientReceipts.partyId, partyId));
      await db.delete(S.dyeLots).where(eq(S.dyeLots.partyId, partyId));
      await db.delete(S.shades).where(eq(S.shades.partyId, partyId));
      await db.delete(S.parties).where(eq(S.parties.id, partyId));
    }
    if (machine) await db.delete(S.workCentres).where(eq(S.workCentres.id, machine));
    console.log("cleaned up");
  }
  console.log(failed ? `${failed} FAILED` : "all passed");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
