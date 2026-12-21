/**
 * Dev-database check of loss claims and the credit note. Proves, against real tables and the real credit-note engine, that only a loss above
 * the customer's tolerance can be claimed (once per lot), that an agreed claim is credited through an ordinary Credit Note that balances and
 * moves no stock, that "credited" is derived from the link (deleting the credit note frees the claim, with no change to deleteDocument), that
 * a claim can be credited only once even when two people try at the same moment, and that waiving, withdrawing and re-raising behave.
 * Creates its own data and removes it. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_loss_claims.ts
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
  const { eq, inArray, sql } = await import("drizzle-orm");
  const O = await import("../lib/dyeing/owned-stock-server");
  const B = await import("../lib/dyeing/batches-server");
  const T = await import("../lib/dyeing/tracking-server");
  const C = await import("../lib/dyeing/claims-server");
  const A = await import("../lib/accounting/loss-claim-credit");
  const { deleteDocument } = await import("../lib/accounting/documents");
  const { kindOf, itemCanBeSold } = await import("../lib/inventory/item-kinds");
  const { dimensionOf } = await import("../lib/inventory/uom");

  const all = await db.select().from(S.apItems);
  let orgId = "", goods: (typeof all)[number] | undefined, svc: (typeof all)[number] | undefined, party: { id: string; name: string } | undefined;
  for (const g of all.filter(i => kindOf(i.productType).tracked && i.baseUom && dimensionOf(i.baseUom) === "mass")) {
    const s = all.find(i => i.orgId === g.orgId && !kindOf(i.productType).tracked && i.incomeAccountId && itemCanBeSold(i));
    const [o] = await db.select().from(S.organisations).where(eq(S.organisations.id, g.orgId));
    const ps = (await db.select().from(S.customers).where(eq(S.customers.orgId, g.orgId))).filter(c => String(c.currency ?? "").toUpperCase() === String(o?.currency ?? "").toUpperCase());
    if (s && ps.length) { orgId = g.orgId; goods = g; svc = s; party = { id: ps[0].id, name: ps[0].name }; break; }
  }
  if (!goods || !svc || !party) { console.log("Need an organisation with a home-currency customer, a weight-measured stocked item and a sellable service item on dev; nothing to check."); return; }
  const otherOrg = "00000000-0000-0000-0000-000000000000";
  const made: { receipts: string[]; lots: string[]; batches: string[]; credits: string[]; claims: string[]; wc?: string } = { receipts: [], lots: [], batches: [], credits: [], claims: [] };
  const entryCount = async () => Number((((await db.execute(sql`select count(*)::int as n from journal_entries where org_id = ${orgId}`)) as any).rows?.[0]?.n) ?? -1);
  const entriesBefore = await entryCount();
  const prevRules = await db.select().from(S.lossTolerances).where(eq(S.lossTolerances.orgId, orgId));
  const [cacheBefore] = await db.select({ q: S.apItems.onHandQty }).from(S.apItems).where(eq(S.apItems.id, goods.id));

  try {
    await db.delete(S.lossTolerances).where(eq(S.lossTolerances.orgId, orgId));

    // ── A customer lot with a real loss: 1,000 in, loads of 500 giving 450 and 470 out = 80 lost = 8 %.
    const rc = await O.postClientReceipt(orgId, { partyId: party.id, receivedDate: "2026-12-20", clientRef: `E2E-CLM-${Date.now().toString(36)}`, lines: [{ itemId: goods.id, qty: 1000, sourceLotNo: "E2E-CLM-K1" }] } as any, null);
    made.receipts.push(rc.id);
    const k1 = rc.lots[0]; made.lots.push(k1.id);
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E-CLM-${Date.now().toString(36)}`, labourRate: "0", overheadRate: "0", loadUom: "kg", maxLoad: "500" } as any).returning();
    made.wc = wc.id;
    const planned = await B.createLoads(orgId, { lotIds: [k1.id], loads: [{ workCentreId: wc.id, qty: 500 }, { workCentreId: wc.id, qty: 500 }] }, null);
    made.batches.push(...planned.loads.map(l => l.id));
    const run = async (id: string, i: number, o: number) => { await B.setLoadStatus(orgId, id, "Running"); await T.completeLoad(orgId, id, { inQty: i, outQty: o }); };
    await run(planned.loads[0].id, 500, 450); await run(planned.loads[1].id, 500, 470);
    const lotBefore = (await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, k1.id)))[0];

    // ── Only a loss above tolerance can be claimed.
    check("with no tolerance nothing counts as above it", /No loss tolerance/.test(String(await refused(C.raiseClaim(orgId, { lotId: k1.id }, null)))));
    await T.setTolerance(orgId, null, 10);
    check("an 8 % loss within a 10 % tolerance cannot be claimed", /within the tolerance/.test(String(await refused(C.raiseClaim(orgId, { lotId: k1.id }, null)))));
    check("and is not offered as a candidate", !(await C.claimCandidates(orgId, party.id)).some(r => r.lotId === k1.id));
    await T.setTolerance(orgId, null, 4);
    check("above a 4 % tolerance it is offered as a candidate (40 over)", (await C.claimCandidates(orgId, party.id)).some(r => r.lotId === k1.id && near(r.abnormalQty, 40, 1e-4)));
    check("a bad lot id is refused", !!(await refused(C.raiseClaim(orgId, { lotId: "nope" }, null))));
    check("another organisation cannot claim it", !!(await refused(C.raiseClaim(otherOrg, { lotId: k1.id }, null))));

    const claim = await C.raiseClaim(orgId, { lotId: k1.id, note: "E2E" }, null); made.claims.push(claim.id);
    check("a claim was raised for the 40 above tolerance with a number", /^LCL-/.test(String(claim.claimNo)) && near(claim.abnormalQty, 40, 1e-4), `${claim.claimNo} ${claim.abnormalQty}`);
    check("the lot cannot be claimed twice", /already has a claim/.test(String(await refused(C.raiseClaim(orgId, { lotId: k1.id }, null)))));
    check("a claimed lot is no longer a candidate", !(await C.claimCandidates(orgId, party.id)).some(r => r.lotId === k1.id));
    let row = (await C.listClaims(orgId, { partyId: party.id })).find(c => c.id === claim.id)!;
    check("the claim lists as Open with the loss snapshot (1,000 loaded, 80 lost, 4 %)", row.status === "Open" && near(row.loadedQty, 1000) && near(row.lostQty, 80) && near(row.tolerancePct, 4) && row.drift === "same");
    check("another organisation sees no claims", (await C.listClaims(otherOrg)).length === 0 && !!(await refused(C.claimForCredit(otherOrg, claim.id))));

    // ── Nothing posts until an amount is agreed and a credit is issued.
    const e0 = await entryCount();
    const open = await A.planClaimCredit(orgId, claim.id, svc.id);
    check("an Open claim cannot be credited (the preview says why)", open.problems.some(p => /Agree an amount/.test(p)));
    check("agreeing needs an amount", /agreed amount/.test(String(await refused(C.setClaimStatus(orgId, claim.id, "Agreed")))));
    check("a zero or negative amount is refused", !!(await refused(C.setClaimStatus(orgId, claim.id, "Agreed", { amount: 0 }))) && !!(await refused(C.setClaimStatus(orgId, claim.id, "Agreed", { amount: -5 }))));
    check("an unknown status is refused", !!(await refused(C.setClaimStatus(orgId, claim.id, "Paid"))));
    await C.setClaimStatus(orgId, claim.id, "Agreed", { amount: 250.5 });
    row = (await C.listClaims(orgId, { partyId: party.id })).find(c => c.id === claim.id)!;
    check("the claim is Agreed at 250.50", row.status === "Agreed" && near(row.amount, 250.5));
    check("so far nothing was posted", (await entryCount()) === e0);

    // ── The credit note.
    check("a stocked item cannot be the credit's item", /stocked item/.test(String(await refused(A.creditLossClaim(orgId, { claimId: claim.id, serviceItemId: goods.id, creditDate: "2026-12-23" }, null)))));
    check("no item is refused", /Choose the service item/.test(String(await refused(A.creditLossClaim(orgId, { claimId: claim.id, creditDate: "2026-12-23" }, null)))));
    check("a bad date is refused", !!(await refused(A.creditLossClaim(orgId, { claimId: claim.id, serviceItemId: svc.id, creditDate: "2026-02-31" }, null))));
    check("another organisation cannot credit it", !!(await refused(A.creditLossClaim(otherOrg, { claimId: claim.id, serviceItemId: svc.id, creditDate: "2026-12-23" }, null))));
    const prev = await A.planClaimCredit(orgId, claim.id, svc.id);
    check("the preview shows one line of 250.50 naming both lot numbers and posts nothing", prev.problems.length === 0 && near(prev.total, 250.5) && /E2E-CLM-K1/.test(prev.line!.description) && (await entryCount()) === e0, prev.line?.description ?? "");
    check("nothing was posted by the refused attempts", (await entryCount()) === e0);

    const cr = await A.creditLossClaim(orgId, { claimId: claim.id, serviceItemId: svc.id, creditDate: "2026-12-23" }, null); made.credits.push(cr.id);
    check("a credit note was posted with a number", !!cr.docNumber && near(cr.total, 250.5), `${cr.docNumber}`);
    const lines = await db.select().from(S.journalLines).where(eq(S.journalLines.entryId, cr.id));
    const dr = lines.reduce((s, l) => s + Number(l.debit ?? 0), 0), crd = lines.reduce((s, l) => s + Number(l.credit ?? 0), 0);
    check("the entry balances", near(dr, crd, 0.01), `${dr} / ${crd}`);
    check("250.50 was debited to the service's income account (revenue reduced)", near(lines.filter(l => l.accountId === svc!.incomeAccountId).reduce((s, l) => s + Number(l.debit ?? 0) - Number(l.credit ?? 0), 0), 250.5));
    const [je] = await db.select().from(S.journalEntries).where(eq(S.journalEntries.id, cr.id));
    check("it is a Credit Note with the Other reason", je.sourceType === "CreditNote" && je.reasonCode === "other");
    const lotAfter = (await db.select().from(S.inventoryLots).where(eq(S.inventoryLots.id, k1.id)))[0];
    check("the credit moved no stock: the lot and our own on-hand are unchanged", lotAfter.remainingQty === lotBefore.remainingQty && Number((await db.select({ q: S.apItems.onHandQty }).from(S.apItems).where(eq(S.apItems.id, goods!.id)))[0].q) === Number(cacheBefore.q));

    row = (await C.listClaims(orgId, { partyId: party.id })).find(c => c.id === claim.id)!;
    check("the claim now reads Credited and knows its credit note", row.status === "Credited" && row.creditEntryId === cr.id && row.storedStatus === "Agreed");
    check("a credited claim cannot be changed", /Delete it first/.test(String(await refused(C.setClaimStatus(orgId, claim.id, "Waived")))) && /Delete it first/.test(String(await refused(C.updateClaim(orgId, claim.id, { amount: 1 })))));
    check("a credited claim cannot be credited again", /already been issued/.test(String(await refused(A.creditLossClaim(orgId, { claimId: claim.id, serviceItemId: svc.id, creditDate: "2026-12-24" }, null)))));
    check("nothing extra was posted by the refused repeat", (await entryCount()) === e0 + 1);

    // ── Delete the credit note with the ORDINARY delete: the claim is free again, no special code.
    await deleteDocument(orgId, cr.id, null); made.credits.pop();
    row = (await C.listClaims(orgId, { partyId: party.id })).find(c => c.id === claim.id)!;
    check("deleting the credit note frees the claim (back to Agreed, derived, nothing to undo)", row.status === "Agreed" && row.creditEntryId === null && (await entryCount()) === e0);

    // ── Two credits for the same claim at the same moment: exactly one stands.
    const race = await Promise.allSettled([
      A.creditLossClaim(orgId, { claimId: claim.id, serviceItemId: svc.id, creditDate: "2026-12-23" }, null),
      A.creditLossClaim(orgId, { claimId: claim.id, serviceItemId: svc.id, creditDate: "2026-12-23" }, null),
    ]);
    const won = race.filter(r => r.status === "fulfilled") as PromiseFulfilledResult<any>[];
    won.forEach(w => made.credits.push(w.value.id));
    check("two simultaneous credits of one claim: exactly one stands", won.length === 1, race.map(r => r.status).join(","));
    check("and the other left no credit note behind", (await entryCount()) === e0 + 1, `${e0} -> ${await entryCount()}`);
    for (const w of won) { await deleteDocument(orgId, w.value.id, null); made.credits.pop(); }

    // ── Waive, reopen, withdraw, re-raise.
    await C.setClaimStatus(orgId, claim.id, "Waived");
    check("a waived claim cannot be credited", /waived claim cannot be credited/.test((await A.planClaimCredit(orgId, claim.id, svc.id)).problems.join(" ")) && !!(await refused(A.creditLossClaim(orgId, { claimId: claim.id, serviceItemId: svc.id, creditDate: "2026-12-23" }, null))));
    await C.setClaimStatus(orgId, claim.id, "Open");
    check("a waived claim can be reopened", (await C.listClaims(orgId, { partyId: party.id })).find(c => c.id === claim.id)?.status === "Open");
    await C.setClaimStatus(orgId, claim.id, "Withdrawn");
    check("a withdrawn claim is closed", /closed/.test(String(await refused(C.setClaimStatus(orgId, claim.id, "Open")))));
    const again = await C.raiseClaim(orgId, { lotId: k1.id }, null); made.claims.push(again.id);
    check("once withdrawn the lot can be claimed again (a new claim number)", !!again.id && again.id !== claim.id && again.claimNo !== claim.claimNo, `${again.claimNo}`);
  } finally {
    for (const id of made.credits) await deleteDocument(orgId, id, null).catch(() => {});
    if (made.claims.length) await db.delete(S.transactionLinks).where(inArray(S.transactionLinks.fromId, made.claims)).catch(() => {});
    if (made.claims.length) await db.delete(S.lossClaims).where(inArray(S.lossClaims.id, made.claims)).catch(() => {});
    if (made.batches.length) await db.delete(S.processBatches).where(inArray(S.processBatches.id, made.batches)).catch(() => {});
    if (made.wc) await db.delete(S.workCentres).where(eq(S.workCentres.id, made.wc)).catch(() => {});
    if (made.lots.length) await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.lotId, made.lots)).catch(() => {});
    if (made.lots.length) await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.id, made.lots)).catch(() => {});
    if (made.receipts.length) await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.id, made.receipts)).catch(() => {});
    await db.delete(S.lossTolerances).where(eq(S.lossTolerances.orgId, orgId)).catch(() => {});
    if (prevRules.length) await db.insert(S.lossTolerances).values(prevRules).catch(() => {});
    console.log(`journal entries: ${entriesBefore} before, ${await entryCount()} after`);
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
