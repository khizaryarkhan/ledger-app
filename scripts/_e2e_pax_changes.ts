/**
 * Dev-database check of the changes PAX may prepare: a small plant, each change worked out from names, then APPLIED through the function its
 * screen uses, and the records read back. Cleans up after itself.   npx tsx scripts/_e2e_pax_changes.ts | keep | clean
 */
import { loadEnvConfig } from "@next/env"; loadEnvConfig(process.cwd(), true);
let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${!pass && detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const NAME = "E2E Change";
async function main() {
  if (!/ep-ancient-math/.test(process.env.DATABASE_URL ?? "")) throw new Error("Dev database only");
  const { db } = await import("../db"), S = await import("../db/schema"), { and, eq, inArray, like, ne } = await import("drizzle-orm"), { SUITE_MODULES } = await import("../lib/org-product");
  const { prepareChange } = await import("../lib/pax/dyeing/changes-server"), { moveBatches } = await import("../lib/dyeing/schedule-server"), { applyFix } = await import("../lib/dyeing/late-server"), { addCheck } = await import("../lib/dyeing/tracking-server"), { planDyeBatches } = await import("../lib/dyeing/dye-lot-server");
  const { createTradeDoc } = await import("../lib/accounting/trade-documents"), { duplicateRefusal } = await import("../lib/pax/duplicates"), { nameMap, collectIds } = await import("../lib/pax/names"), { describeRequest } = await import("../lib/pax/plain-request");
  const [org] = await db.select().from(S.organisations).where(like(S.organisations.name, "QA%")), orgId = org.id, mode = process.argv[2];
  async function clean() {
    const people = (await db.select({ id: S.parties.id }).from(S.parties).where(and(eq(S.parties.orgId, orgId), like(S.parties.name, `${NAME}%`)))).map(p => p.id), items = (await db.select({ id: S.apItems.id }).from(S.apItems).where(and(eq(S.apItems.orgId, orgId), like(S.apItems.name, `${NAME}%`)))).map(i => i.id);
    if (people.length) {
      await db.delete(S.tradeDocuments).where(and(eq(S.tradeDocuments.orgId, orgId), inArray(S.tradeDocuments.partyId, people))); await db.delete(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), inArray(S.processBatches.ownerPartyId, people)));
      await db.delete(S.dyeLots).where(inArray(S.dyeLots.partyId, people)); await db.delete(S.shades).where(inArray(S.shades.partyId, people)); await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.ownerPartyId, people)); await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.partyId, people));
    }
    if (items.length) await db.delete(S.apItems).where(inArray(S.apItems.id, items));
    await db.delete(S.workCentres).where(and(eq(S.workCentres.orgId, orgId), like(S.workCentres.name, `${NAME}%`)));
    if (people.length) await db.delete(S.parties).where(inArray(S.parties.id, people));
  }
  await clean();
  if (mode === "clean") { console.log("clean"); process.exit(0); }
  try {
    const today = new Date().toISOString().slice(0, 10), plus = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10), u = String(Date.now()).slice(-5);
    await db.update(S.organisations).set({ enabledModules: [...new Set([...(org.enabledModules as string[]), ...SUITE_MODULES, "pax_console"])] as any }).where(eq(S.organisations.id, orgId));
    const party = async (n: string, partyType: string) => (await db.insert(S.parties).values({ orgId, partyType, name: `${NAME} ${n}` } as any).returning({ id: S.parties.id }))[0].id;
    const alpha = await party("Alpha", "customer"), supplier = await party("ColorChem", "supplier");
    const wc = async (n: string, max: number, hours = 16) => (await db.insert(S.workCentres).values({ orgId, name: `${NAME} ${n}`, loadUom: "kg", maxLoad: String(max), cycleHours: "8", hoursPerDay: String(hours) } as any).returning({ id: S.workCentres.id }))[0].id;
    const w1 = await wc("Winch 1", 500, 8), w2 = await wc("Jet 2", 600);
    const item = async (n: string, more: object) => (await db.insert(S.apItems).values({ orgId, source: "native", name: `${NAME} ${n}`, productType: "RawMaterial", baseUom: "kg", status: "Active", ...more } as any).returning({ id: S.apItems.id }))[0].id;
    const fabric = await item("Jersey", { customerMaterial: true }), dye = await item("Navy dye", { onHandQty: "10", minOhQty: "40", canBePurchased: true }), salt = await item("Salt", { onHandQty: "0", minOhQty: "100", canBePurchased: true });
    // 25 kg drums at 400 a kg; the salt has no price.
    await db.insert(S.itemSupplierSkus).values([{ orgId, itemId: dye, supplierId: supplier, supplierUom: "kg", innerUnitPackSize: "25", innerPackType: "drum", unitPrice: "400", quotedPrice: "10000", priceBasis: "inner", isPreferred: true }, { orgId, itemId: salt, supplierId: supplier, supplierUom: "kg", isPreferred: true }] as any);
    const [shade] = await db.insert(S.shades).values({ orgId, partyId: alpha, name: "Navy", nameKey: `${NAME}-${u}`.toLowerCase(), colour: "navy", depth: "dark" } as any).returning({ id: S.shades.id });
    const lot = async (no: string, due: string) => (await db.insert(S.dyeLots).values({ orgId, partyId: alpha, shadeId: shade.id, dyeLotNo: no, noKey: no.toLowerCase(), expectedDate: due } as any).returning({ id: S.dyeLots.id }))[0].id;
    const goods = async (dl: string, kg: number, k: number) => { const [r] = await db.insert(S.clientReceipts).values({ orgId, partyId: alpha, receiptNo: `EC-${u}-${k}`, receivedDate: today } as any).returning({ id: S.clientReceipts.id }); const [l] = await db.insert(S.inventoryLots).values({ orgId, itemId: fabric, lotNo: `EC-L-${u}-${k}`, ownerPartyId: alpha, origQty: String(kg), remainingQty: String(kg), unitCost: "0", receivedDate: today } as any).returning({ id: S.inventoryLots.id });
      await db.insert(S.lotReceiving).values({ orgId, lotId: l.id, receiptId: r.id, weightReceived: String(kg) } as any).catch((e: any) => { throw new Error(`lot_receiving: ${e.message}`); }); await db.insert(S.dyeLotLines).values({ orgId, dyeLotId: dl, lotId: l.id, kg: String(kg) } as any); return l.id; };
    const batch = async (no: string, dl: string, m: string, day: string, kg: number, l: string, more: object = {}) => { const [b] = await db.insert(S.processBatches).values({ orgId, batchNo: `${no}-${u}`, workCentreId: m, dyeLotId: dl, ownerPartyId: alpha, plannedQty: String(kg), status: "Planned", plannedStart: day, ...more } as any).returning({ id: S.processBatches.id }); await db.insert(S.processBatchLots).values({ orgId, batchId: b.id, lotId: l, qty: String(kg) } as any); return b.id; };
    const late = `ECL${u}`, other = `ECO${u}`, open = `ECP${u}`, l1 = await lot(late, plus(4)), l2 = await lot(other, plus(30)), l3 = await lot(open, plus(20));
    const g1 = await goods(l1, 400, 1), g2 = await goods(l2, 300, 2); await goods(l3, 900, 3);
    const b1 = await batch("EC1", l1, w1, plus(9), 400, g1), b2 = await batch("EC2", l2, w1, plus(2), 300, g2);
    const who = { orgId, role: "company_admin", job: null, custom: null } as any, go = async (r: any, w = who) => { const o = await prepareChange(w, r, today, 0); if (o.ok === false) throw new Error(o.error); return o; }, why = (r: any, w = who) => prepareChange(w, r, today, 0).then(o => (o.ok === false ? o.error : ""));
    const read = async (id: string) => (await db.select().from(S.processBatches).where(eq(S.processBatches.id, id)))[0];
    const card = async (c: any) => describeRequest(c, await nameMap(orgId, collectIds([c.path, c.body])));

    const mv = (await go({ change: "move_batch", batch: `EC2-${u}`, machine: "jet 2", day: plus(3) })).changes[0], seen = await card(mv);
    check("nothing has moved while the card waits", (await read(b2)).plannedStart === plus(2));
    check("the card names the batch, where it is and where it goes", JSON.stringify(seen.tables[0].rows).includes(`${NAME} Winch 1`) && JSON.stringify(seen.tables[0].rows).includes(`${NAME} Jet 2`), JSON.stringify(seen));
    await moveBatches(orgId, mv.body.moves); const moved = await read(b2);
    check("applied: the batch is on that machine and day", moved.workCentreId === w2 && moved.plannedStart === plus(3));
    check("applied a second time, or after somebody moved it: refused, nothing changes", await moveBatches(orgId, mv.body.moves).then(() => false, (e: any) => /moved by somebody since/.test(e.message)) && (await read(b2)).plannedStart === plus(3));
    check("the screen's own move, which says nothing about before, still works", (await moveBatches(orgId, [{ id: b2, day: plus(6) }])).moved === 1);

    const sv = (await go({ change: "save_job", job: late })).changes[0]; await applyFix(orgId, sv.body as any); const saved = await read(b1);
    check("a late job is saved by the forecast's own move", (saved.plannedStart ?? "9") < plus(4), `${sv.summary} -> ${saved.plannedStart}`);

    const pl = (await go({ change: "plan_batches", dyeLot: open, machine: "Winch 1" })).changes[0]; await planDyeBatches(orgId, l3, pl.body as any, null);
    const made = await db.select().from(S.processBatches).where(eq(S.processBatches.dyeLotId, l3));
    check("a dye lot of 900 kg becomes two batches the machine can take, each with a day", made.length === 2 && made.every(b => Number(b.plannedQty) <= 500 && b.plannedStart) && made.reduce((s, b) => s + Number(b.plannedQty), 0) === 900, JSON.stringify(made.map(b => [b.plannedQty, b.plannedStart])));
    check("asked again, there is nothing left to plan", /in a batch already/.test(await why({ change: "plan_batches", dyeLot: open, machine: "Winch 1" })));

    check("no check on a batch that has not started", /no batch/i.test(await why({ change: "record_check", batch: `EC1-${u}`, check: "Shade", result: "Pass" })));
    await db.update(S.processBatches).set({ status: "Done", endedAt: new Date(), actualInQty: "400", actualOutQty: "380" }).where(eq(S.processBatches.id, b1));
    const ck = (await go({ change: "record_check", batch: `EC1-${u}`, check: "Shade", result: "Hold", note: "Uneven edge" })).changes[0]; await addCheck(orgId, b1, ck.body as any, null);
    check("a check is on the batch, as it was said", (await db.select().from(S.loadChecks).where(eq(S.loadChecks.batchId, b1))).map(c => `${c.name}|${c.result}|${c.note}`).join() === "Shade|Hold|Uneven edge");

    const od = await go({ change: "order_chemicals", supplier: `${NAME} ColorChem` }), po = od.changes[0], doc = await createTradeDoc(orgId, "PurchaseOrder", po.body as any, null), [line] = await db.select().from(S.tradeDocumentLines).where(eq(S.tradeDocumentLines.documentId, doc.id));
    check("30 kg short is ordered as 2 drums of 25 at the supplier's price", Number(line.qty) === 2 && line.orderUom === "drum" && Number(line.orderedBaseQty) === 50 && Number(line.amount) === 20000, JSON.stringify(line));
    check("what has no price is left out, by name", od.left.join().includes("Salt") && od.changes.length === 1, od.left.join());
    check("the same order again the same day is refused", /already exists/.test((await duplicateRefusal(orgId, "POST", po.path, po.body)) ?? ""));
    check("what is on order is not suggested twice", !(await why({ change: "order_chemicals", items: ["Navy dye"] })).startsWith("Order"));

    await db.update(S.tradeDocuments).set({ rejectedAt: new Date() } as any).where(eq(S.tradeDocuments.id, doc.id));
    check("once the supplier has rejected it, it may be ordered again", (await duplicateRefusal(orgId, "POST", po.path, po.body)) === null && (await go({ change: "order_chemicals", items: ["Navy dye"] })).changes.length === 1);
    const as = (job: string[]) => ({ ...who, role: "company_user", job });
    check("quality may check but not plan; the planner the other way round", /does not make dye lots and plan/.test(await why({ change: "move_batch", batch: `EC2-${u}`, day: plus(7) }, as(["quality"]))) && /does not check and test/.test(await why({ change: "record_check", batch: `EC1-${u}`, check: "Shade", result: "Pass" }, as(["planner"]))) && !(await why({ change: "move_batch", batch: `EC2-${u}`, day: plus(7) }, as(["planner"]))));
    const [elsewhere] = await db.select({ id: S.organisations.id }).from(S.organisations).where(ne(S.organisations.id, orgId)).limit(1);
    check("another organisation cannot name these records", /There is no batch|not enabled/.test(await why({ change: "move_batch", batch: `EC2-${u}`, day: plus(7) }, { ...who, orgId: elsewhere.id })));
  } finally { if (mode !== "keep") { await clean(); await db.update(S.organisations).set({ enabledModules: org.enabledModules }).where(eq(S.organisations.id, orgId)); } }
  console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
