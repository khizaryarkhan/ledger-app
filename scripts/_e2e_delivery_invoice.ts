/**
 * Dev-database check of service rates and the invoice from deliveries. Proves, against real tables and the real invoice engine, that
 * the work done on delivered goods is billed through an ordinary Invoice (service lines, no stock effect), that the amount is
 * quantity x rate with the right rule, that a delivery line can only be billed once (including two simultaneous attempts), that
 * deleting the invoice frees the delivery again with no change to deleteDocument, that goods re-run before delivery are billed once, and
 * that a stocked item can never be the service. Creates its own data and removes it. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_delivery_invoice.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => null, (e: any) => String(e?.message ?? e));
const near = (a: number | null | undefined, b: number, eps = 0.005) => a != null && Math.abs(a - b) < eps;

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { and, eq, inArray, sql } = await import("drizzle-orm");
  const O = await import("../lib/dyeing/owned-stock-server");
  const B = await import("../lib/dyeing/batches-server");
  const T = await import("../lib/dyeing/tracking-server");
  const D = await import("../lib/dyeing/delivery-server");
  const R = await import("../lib/dyeing/rates-server");
  const A = await import("../lib/accounting/delivery-invoice");
  const { deleteDocument } = await import("../lib/accounting/documents");
  const { kindOf, itemCanBeSold } = await import("../lib/inventory/item-kinds");
  const { dimensionOf } = await import("../lib/inventory/uom");

  const all = await db.select().from(S.apItems);
  let orgId = "", goods: (typeof all)[number] | undefined, svc: (typeof all)[number] | undefined, party: { id: string; name: string } | undefined;
  for (const g of all.filter(i => kindOf(i.productType).tracked && i.baseUom && dimensionOf(i.baseUom) === "mass")) {
    const s = all.find(i => i.orgId === g.orgId && !kindOf(i.productType).tracked && i.incomeAccountId && itemCanBeSold(i));
    const [o] = await db.select().from(S.organisations).where(eq(S.organisations.id, g.orgId));
    // The invoice is made in the books' own currency: use a customer whose currency is that one.
    const ps = (await db.select().from(S.customers).where(eq(S.customers.orgId, g.orgId))).filter(c => String(c.currency ?? "").toUpperCase() === String(o?.currency ?? "").toUpperCase());
    if (s && ps.length) { orgId = g.orgId; goods = g; svc = s; party = { id: ps[0].id, name: ps[0].name }; break; }
  }
  if (!goods || !svc || !party) { console.log("Need an organisation with a home-currency customer, a weight-measured stocked item and a sellable service item on dev; nothing to check."); return; }
  const otherOrg = "00000000-0000-0000-0000-000000000000";
  const made: { receipts: string[]; lots: string[]; batches: string[]; deliveries: string[]; invoices: string[]; rates: string[]; wc?: string; shade?: string } = { receipts: [], lots: [], batches: [], deliveries: [], invoices: [], rates: [] };
  const entryCount = async () => Number((((await db.execute(sql`select count(*)::int as n from journal_entries where org_id = ${orgId}`)) as any).rows?.[0]?.n) ?? -1);
  const entriesBefore = await entryCount();
  const prevRates = await db.select().from(S.serviceRates).where(eq(S.serviceRates.orgId, orgId));
  const [cacheBefore] = await db.select({ q: S.apItems.onHandQty }).from(S.apItems).where(eq(S.apItems.id, goods.id));

  try {
    await db.delete(S.serviceRates).where(eq(S.serviceRates.orgId, orgId));

    // ── Customer goods: two loads from one lot, finished, delivered.
    const rc = await O.postClientReceipt(orgId, { partyId: party.id, receivedDate: "2026-12-20", clientRef: `E2E-INV-${Date.now().toString(36)}`, lines: [{ itemId: goods.id, qty: 1000, sourceLotNo: "E2E-INV-K1" }] } as any, null);
    made.receipts.push(rc.id);
    const k1 = rc.lots[0]; made.lots.push(k1.id);
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E-INV-${Date.now().toString(36)}`, labourRate: "0", overheadRate: "0", loadUom: "kg", maxLoad: "500" } as any).returning();
    made.wc = wc.id;
    const planned = await B.createLoads(orgId, { lotIds: [k1.id], loads: [{ workCentreId: wc.id, qty: 500 }, { workCentreId: wc.id, qty: 500 }] }, null);
    made.batches.push(...planned.loads.map(l => l.id));
    const [LA, LB] = planned.loads;
    const run = async (id: string, i: number, o: number) => { await B.setLoadStatus(orgId, id, "Running"); await T.completeLoad(orgId, id, { inQty: i, outQty: o }); };
    await run(LA.id, 500, 470); await run(LB.id, 500, 480);
    const rerun = await T.createRerun(orgId, { fromId: LB.id, reason: "uneven", qty: 100 }, null); made.batches.push(rerun.id);
    await run(rerun.id, 100, 98);
    const M = await import("../lib/dyeing/margin-server");
    const nextDay = new Date(Date.now() + 864e5).toISOString().slice(0, 10), dayBefore = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
    for (const id of [LA.id, LB.id, rerun.id]) await db.update(S.processBatches).set({ ingredientCost: "100", serviceCost: "0" } as any).where(eq(S.processBatches.id, id));
    const margin = async () => (await M.marginReport(orgId, dayBefore, nextDay)).rows.find(r => r.customerId === party!.id)!;
    const m0 = await margin();
    const both = await Promise.allSettled([
      D.postDelivery(orgId, { partyId: party.id, date: "2026-12-21", ref: "INV-T0", lines: [{ batchId: LA.id, lotId: k1.id, qty: 470 }] }, null),
      T.createRerun(orgId, { fromId: LA.id, reason: "uneven" }, null),
    ]);
    check("delivering and re-running the same goods at once: never both", both.filter(r => r.status === "fulfilled").length <= 1, both.map(r => r.status).join(","));
    if (both[0].status === "fulfilled") { made.deliveries.push((both[0].value as any).id); await D.voidDelivery(orgId, (both[0].value as any).id); }
    if (both[1].status === "fulfilled") { made.batches.push((both[1].value as any).id); await B.setLoadStatus(orgId, (both[1].value as any).id, "Cancelled"); }
    const d1 = await D.postDelivery(orgId, { partyId: party.id, date: "2026-12-21", ref: "INV-T1", lines: [{ batchId: LA.id, lotId: k1.id, qty: 470 }] }, null); made.deliveries.push(d1.id);
    const d2 = await D.postDelivery(orgId, { partyId: party.id, date: "2026-12-22", ref: "INV-T2", lines: [{ batchId: LB.id, lotId: k1.id, qty: 380 }, { batchId: rerun.id, lotId: k1.id, qty: 98 }] }, null); made.deliveries.push(d2.id);
    check("goods already delivered cannot be run again, so they can never be billed twice", /Only 0 of/.test(String(await refused(T.createRerun(orgId, { fromId: LA.id, reason: "uneven", qty: 10 }, null)))) && !(await T.loadDetail(orgId, LA.id)).canRerun);
    const lotBefore = await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, k1.id));

    // The re-run finished in a later month than its first batch: the job stays whole, in the month of the first.
    await db.update(S.processBatches).set({ endedAt: new Date(Date.now() - 40 * 864e5) } as any).where(eq(S.processBatches.id, LB.id));
    const later = (await margin()).unbilledCost;
    const month = new Date(Date.now() - 41 * 864e5).toISOString().slice(0, 10), monthEnd = new Date(Date.now() - 39 * 864e5).toISOString().slice(0, 10);
    const earlier = (await M.marginReport(orgId, month, monthEnd)).rows.find(r => r.customerId === party!.id)?.unbilledCost ?? 0;
    check("margin keeps a job and its re-run in one period", near(m0.unbilledCost - later, 200) && earlier >= 200 - 0.005, `${later} ${earlier}`);
    await db.update(S.processBatches).set({ endedAt: new Date() } as any).where(eq(S.processBatches.id, LB.id));

    // ── Rates: validation.
    check("a stocked item cannot be the service (invoicing must never move stock)", /stocked item/.test(String(await refused(R.createRate(orgId, { serviceItemId: goods.id, rate: 2 })))));
    check("a rate of zero is refused", /above zero/.test(String(await refused(R.createRate(orgId, { serviceItemId: svc.id, rate: 0 })))));
    check("an unknown basis is refused", /charged on/.test(String(await refused(R.createRate(orgId, { serviceItemId: svc.id, rate: 2, basis: "per_load" })))));
    check("a service that does not exist is refused", !!(await refused(R.createRate(orgId, { serviceItemId: "00000000-0000-0000-0000-000000000001", rate: 2 }))));
    check("a customer that does not exist is refused", !!(await refused(R.createRate(orgId, { serviceItemId: svc.id, rate: 2, partyId: "00000000-0000-0000-0000-000000000002" }))));

    // ── Without a rate nothing can be invoiced, and nothing is written.
    const noRate = await A.planDeliveryInvoice(orgId, [d1.id]);
    check("with no rate the preview says which goods have none", noRate.problems.some(p => /No service rate/.test(p)) && noRate.lines.length === 0);
    const e0 = await entryCount();
    check("invoicing without a rate is refused and posts nothing", /No service rate/.test(String(await refused(A.invoiceFromDeliveries(orgId, { deliveryIds: [d1.id], invoiceDate: "2026-12-23" }, null)))) && (await entryCount()) === e0);

    // ── A default rate; then plan and post.
    const r1 = await R.createRate(orgId, { serviceItemId: svc.id, rate: 2.5, basis: "qty_out" }); made.rates.push(r1.id);
    check("a second active rate for the same scope is refused", /already exists/.test(String(await refused(R.createRate(orgId, { serviceItemId: svc.id, rate: 3 })))));
    const plan = await A.planDeliveryInvoice(orgId, [d1.id, d2.id]);
    check("the plan bills quantity delivered x rate: (470 + 380 + 98 re-run) x 2.5 = 2,370", plan.problems.length === 0 && plan.lines.length === 1 && near(plan.lines[0].qty, 948) && near(plan.lines[0].amount, 2370) && plan.skipped.length === 0, `${plan.lines[0]?.qty} -> ${plan.lines[0]?.amount}`);
    check("the preview is read-only", (await entryCount()) === e0);
    check("another organisation cannot plan or invoice them", !!(await refused(A.planDeliveryInvoice(otherOrg, [d1.id]))) && !!(await refused(A.invoiceFromDeliveries(otherOrg, { deliveryIds: [d1.id], invoiceDate: "2026-12-23" }, null))));
    check("a bad invoice date is refused", !!(await refused(A.invoiceFromDeliveries(orgId, { deliveryIds: [d1.id], invoiceDate: "2026-02-31" }, null))));

    // ── The same goods, priced by the shade they were dyed.
    const Sh = await import("../lib/dyeing/shades-server");
    const sh = (await Sh.createShade(orgId, { partyId: party.id, name: `E2E Rate ${Date.now().toString(36)}`, depth: "dark", confirmSimilar: true }, null)).shade!; made.shade = sh.id;
    await db.insert(S.lotReceiving).values({ lotId: k1.id, orgId, shadeId: sh.id } as any).onConflictDoUpdate({ target: S.lotReceiving.lotId, set: { shadeId: sh.id } as any });
    const rDark = await R.createRate(orgId, { serviceItemId: svc.id, rate: 4, depth: "dark" }); made.rates.push(rDark.id);
    check("a second active rate for the same depth is refused", /already exists/.test(String(await refused(R.createRate(orgId, { serviceItemId: svc.id, rate: 5, depth: "dark" })))));
    check("an unknown colour is refused", /colour/.test(String(await refused(R.createRate(orgId, { serviceItemId: svc.id, rate: 5, colour: "teal-ish" })))));
    const pDark = await A.planDeliveryInvoice(orgId, [d1.id]);
    check("a dark shade is billed at the dark rate: 470 x 4 = 1,880", near(pDark.lines[0]?.amount, 1880) && /\(dark\)/.test(pDark.lines[0].description), pDark.lines[0]?.description);
    const rNavy = await R.createRate(orgId, { serviceItemId: svc.id, rate: 6, colour: "navy" }); made.rates.push(rNavy.id);
    await Sh.updateShade(orgId, sh.id, { colour: "navy" });
    check("once its colour is recorded, the navy rate wins", near((await A.planDeliveryInvoice(orgId, [d1.id])).lines[0]?.amount, 2820));
    check("another organisation cannot change the shade", !!(await refused(Sh.updateShade(otherOrg, sh.id, { colour: "red" }))));
    await R.updateRate(orgId, rDark.id, { rate: 4.5 });
    check("changing only the price keeps the depth on the rate", (await R.listRates(orgId)).find(r => r.id === rDark.id)?.depth === "dark");
    for (const id of [rDark.id, rNavy.id]) await R.updateRate(orgId, id, { status: "Inactive" });

    const inv = await A.invoiceFromDeliveries(orgId, { deliveryIds: [d1.id, d2.id], invoiceDate: "2026-12-23", reference: "E2E-REF" }, null);
    made.invoices.push(inv.id);
    check("an invoice was posted with a number", !!inv.docNumber && inv.lines === 1 && near(inv.total, 2370), `${inv.docNumber}`);
    const lines = await db.select().from(S.journalLines).where(eq(S.journalLines.entryId, inv.id));
    const dr = lines.reduce((s, l) => s + Number(l.debit ?? 0), 0), cr = lines.reduce((s, l) => s + Number(l.credit ?? 0), 0);
    check("the entry balances", near(dr, cr, 0.01), `${dr} / ${cr}`);
    check("revenue of 2,370 went to the service item's income account", near(lines.filter(l => l.accountId === svc!.incomeAccountId).reduce((s, l) => s + Number(l.credit ?? 0) - Number(l.debit ?? 0), 0), 2370));
    check("invoicing moved no stock: the lot and our own on-hand are unchanged", (await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, k1.id)))[0].remainingQty === lotBefore[0].remainingQty && Number((await db.select({ q: S.apItems.onHandQty }).from(S.apItems).where(eq(S.apItems.id, goods!.id)))[0].q) === Number(cacheBefore.q));

    // ── The deliveries now know they are invoiced.
    const list = await D.listDeliveries(orgId, { partyId: party.id });
    const l1 = list.find(d => d.id === d1.id)!, l2 = list.find(d => d.id === d2.id)!;
    check("both deliveries show as invoiced, the re-run line included", l1.invoiced && l2.invoiced && l2.billableLines === 2, `${l2.billableLines} billable`);
    check("the invoice number is available for display", (await A.invoiceNumbers(orgId, [l1.invoiceEntryId])).get(l1.invoiceEntryId!) === inv.docNumber);
    check("an invoiced delivery cannot be voided", /Delete that invoice first/.test(String(await refused(D.voidDelivery(orgId, d1.id)))));
    check("the same goods cannot be invoiced twice", /already invoiced/.test(String(await refused(A.invoiceFromDeliveries(orgId, { deliveryIds: [d1.id], invoiceDate: "2026-12-24" }, null)))));
    check("nothing extra was posted by the refused repeat", (await entryCount()) === e0 + 1);

    // Three batches cost 100 each and everything they put out has been billed.
    const m1 = await margin();
    check("margin: all 300 of cost is paid for, the re-run's included", near(m1.revenue - m0.revenue, 2370) && near(m1.cost - m0.cost, 300) && near(m0.unbilledCost - m1.unbilledCost, 300), JSON.stringify([m0, m1]));

    // ── Delete the invoice with the ORDINARY delete: the deliveries are free again, no special code.
    await deleteDocument(orgId, inv.id, null); made.invoices.pop();
    const freed = (await D.listDeliveries(orgId, { partyId: party.id })).find(d => d.id === d1.id)!;
    check("deleting the invoice frees the delivery (derived, nothing to undo)", freed.invoiced === false && (await entryCount()) === e0);

    // ── Two invoices of the same delivery at the same moment: exactly one stands.
    const race = await Promise.allSettled([
      A.invoiceFromDeliveries(orgId, { deliveryIds: [d2.id], invoiceDate: "2026-12-23" }, null),
      A.invoiceFromDeliveries(orgId, { deliveryIds: [d2.id], invoiceDate: "2026-12-23" }, null),
    ]);
    const won = race.filter(r => r.status === "fulfilled") as PromiseFulfilledResult<any>[];
    won.forEach(w => made.invoices.push(w.value.id));
    check("two simultaneous invoices of one delivery: exactly one stands", won.length === 1, race.map(r => r.status).join(","));
    check("and the other left no invoice behind", (await entryCount()) === e0 + 1, `${e0} -> ${await entryCount()}`);
    for (const w of won) { await deleteDocument(orgId, w.value.id, null); made.invoices.pop(); }

    // ── Tax: chosen on the invoice, the same in the preview, the books and on paper.
    const { loadLedgerDocumentForPrint } = await import("../lib/accounting/document-print");
    const Tax = await import("../lib/accounting/tax-engine-server");
    const tag = `E2E ${Date.now()}`;
    const [gst] = await db.insert(S.apTaxRates).values({ orgId, name: `${tag} GST`, rate: 18, source: "native", status: "Active" } as any).returning({ id: S.apTaxRates.id });
    const agency = await Tax.createTaxAgency(orgId, { name: `${tag} Agency` }) as any;
    const parts = [await Tax.createTaxComponent(orgId, { agencyId: agency.id, name: `${tag} A`, rate: 8.75, effectiveFrom: "2020-01-01" } as any), await Tax.createTaxComponent(orgId, { agencyId: agency.id, name: `${tag} B`, rate: 8.75, effectiveFrom: "2020-01-01" } as any)] as any[];
    const code = await Tax.createTaxCode(orgId, { name: `${tag} Code`, treatment: "standard", compound: false, components: parts.map((p, sequence) => ({ componentId: p.id, sequence })) } as any) as any;
    try {
      const plain = await A.planDeliveryInvoice(orgId, [d1.id], { choice: "none" });
      check("no tax can be chosen, and is said", plain.taxes.length === 0 && plain.grandTotal === plain.total);
      for (const [name, choice, pct] of [["rate", `rate:${gst.id}`, 18], ["code", `code:${code.id}`, 17.5]] as const) {
        const p = await A.planDeliveryInvoice(orgId, [d1.id], { choice, date: "2026-12-23" });
        check(`a tax ${name} is worked out before posting`, near(p.grandTotal, Math.round(p.total * (100 + pct)) / 100, 0.011), `${p.total} -> ${p.grandTotal}`);
        const made1 = await A.invoiceFromDeliveries(orgId, { deliveryIds: [d1.id], invoiceDate: "2026-12-23", tax: choice }, null); made.invoices.push(made1.id);
        const jl = await db.select().from(S.journalLines).where(eq(S.journalLines.entryId, made1.id));
        const debit = jl.reduce((s, l) => s + Number(l.debit ?? 0), 0), credit = jl.reduce((s, l) => s + Number(l.credit ?? 0), 0);
        check(`and posts the same total, balanced (${name})`, near(debit, p.grandTotal) && near(credit, p.grandTotal), `${debit} / ${credit}`);
        const paper = await loadLedgerDocumentForPrint(orgId, made1.id);
        check(`the printed invoice shows that tax and total (${name})`, near(paper!.totals.total, p.grandTotal) && paper!.totals.taxes.length === (name === "code" ? 2 : 1), JSON.stringify(paper!.totals.taxes));
        await deleteDocument(orgId, made1.id, null); made.invoices.pop();
      }
      check("another organisation's or a made-up tax is refused", /not found/.test(String(await refused(A.planDeliveryInvoice(orgId, [d1.id], { choice: "rate:11111111-1111-4111-8111-111111111111" })))));
    } finally {
      await Tax.deleteTaxCode(orgId, code.id); for (const p of parts) await Tax.deleteTaxComponent(orgId, p.id); await Tax.deleteTaxAgency(orgId, agency.id);
      await db.delete(S.apTaxRates).where(eq(S.apTaxRates.id, gst.id));
    }

    // ── A customer-specific rule with a minimum charge wins over the default.
    const r2 = await R.createRate(orgId, { serviceItemId: svc.id, rate: 1, basis: "qty_in", partyId: party.id, minCharge: 5000 }); made.rates.push(r2.id);
    const planMin = await A.planDeliveryInvoice(orgId, [d1.id]);
    check("the customer's own rule wins and its minimum charge applies as one line", planMin.lines[0].minApplied && planMin.lines[0].qty === 1 && near(planMin.lines[0].amount, 5000) && /minimum charge/.test(planMin.lines[0].description));
    await R.updateRate(orgId, r2.id, { status: "Inactive" });
    check("an inactive rule is ignored (back to the default)", near((await A.planDeliveryInvoice(orgId, [d1.id])).lines[0].amount, 470 * 2.5));
    await R.deleteRate(orgId, r2.id); made.rates.pop();
    check("deleting a rule leaves the list tidy", (await R.listRates(orgId)).every(r => r.id !== r2.id));
  } finally {
    for (const id of made.invoices) await deleteDocument(orgId, id, null).catch(() => {});
    if (made.deliveries.length) await db.delete(S.transactionLinks).where(inArray(S.transactionLinks.fromId, made.deliveries)).catch(() => {});
    if (made.deliveries.length) await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.refId, made.deliveries)).catch(() => {});
    if (made.deliveries.length) await db.delete(S.customerDeliveries).where(inArray(S.customerDeliveries.id, made.deliveries)).catch(() => {});
    if (made.batches.length) await db.delete(S.processBatches).where(inArray(S.processBatches.id, made.batches)).catch(() => {});
    if (made.wc) await db.delete(S.workCentres).where(eq(S.workCentres.id, made.wc)).catch(() => {});
    if (made.lots.length) await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.lotId, made.lots)).catch(() => {});
    if (made.lots.length) await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.id, made.lots)).catch(() => {});
    if (made.shade) await db.delete(S.shades).where(eq(S.shades.id, made.shade)).catch(() => {});
    if (made.receipts.length) await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.id, made.receipts)).catch(() => {});
    await db.delete(S.serviceRates).where(eq(S.serviceRates.orgId, orgId)).catch(() => {});
    if (prevRates.length) await db.insert(S.serviceRates).values(prevRates).catch(() => {});
    console.log(`journal entries: ${entriesBefore} before, ${await entryCount()} after`);
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
