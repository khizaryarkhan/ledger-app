/**
 * Customer window, database half. A customer opens one private address and sees their own work, answers lab dips and gets their papers.
 *
 * The address is the only key, so: it is 256 random bits, looked up by its hash; one customer's address can never name another record,
 * because every query below takes the organisation AND the customer from the window, never from the request; and every field that leaves is
 * listed by hand, so a column added later is not published by accident. Nothing a customer does here starts dyeing: an answer waits for the
 * lab to record it.
 */

import { createHash, randomBytes } from "node:crypto";
import { db } from "@/db";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { apItems, colourApprovals, customerDeliveries, customerDeliveryLines, customerWindows, dyeLots, dyeSamples, labDipReplies, labDips, organisations, parties, shades, testReports } from "@/db/schema";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import { LedgerValidationError } from "@/lib/ledger";
import { hasModule } from "@/lib/modules";
import { isOrgBlocked } from "@/lib/subscription-block";
import { getAppUrl } from "@/lib/portal";
import { colourStep, latestDate, readReply, stepOf, WINDOW_DAYS, withApproval, type DipState, type WindowReply } from "@/lib/dyeing/customer-window";
import { kg2 } from "@/lib/dyeing/dye-lot";
import { waitingLines } from "@/lib/dyeing/dye-lot-server";
import { listLoads } from "@/lib/dyeing/batches-server";
import { deliveryNote } from "@/lib/dyeing/delivery-server";
import { customerJobs } from "@/lib/dyeing/job-flow-server";
import { letterhead } from "@/lib/dyeing/letterhead";
import { customerOrders } from "@/lib/dyeing/orders-server";
import { requireExporter } from "@/lib/dyeing/shades-server";
import { colourRef } from "@/lib/dyeing/shades";
import { lightsText } from "@/lib/dyeing/sample-request";
import { reportById, type ReportHeader, type ReportLine } from "@/lib/dyeing/testing-server";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");
const PAPERS = 100, RECENT_DAYS = 90;
const since = () => new Date(Date.now() - RECENT_DAYS * 86400000).toISOString().slice(0, 10);

// ── the link, for our own staff ──

const until = () => new Date(Date.now() + WINDOW_DAYS * 86400000);
type Row = typeof customerWindows.$inferSelect;
const urlOf = (token: string) => `${getAppUrl()}/customer-window/${token}`;
const readable = (row: Row) => { try { const t = decryptSecret(row.tokenEnc); return t && hashOf(t) === row.tokenHash ? t : null; } catch { return null; } };
const live = (row: Row) => row.expiresAt.getTime() > Date.now() && !!readable(row);
/** `url` is only filled for somebody who opened the window just now: reading about it never gives the key away. */
function shown(row: Row, withUrl: boolean) {
  const token = withUrl ? readable(row) : null;
  return { url: token ? urlOf(token) : null, expiresAt: row.expiresAt.toISOString(), live: live(row), lastOpenedAt: row.lastOpenedAt?.toISOString() ?? null };
}
const windowOf = async (orgId: string, partyId: string) => (await db.select().from(customerWindows).where(and(eq(customerWindows.orgId, orgId), eq(customerWindows.partyId, partyId))).limit(1))[0];

export async function windowState(orgId: string, rawParty: unknown, withUrl = false) {
  const partyId = await requireExporter(orgId, rawParty);
  const [[party], row] = await Promise.all([
    db.select({ name: parties.name, email: parties.email }).from(parties).where(and(eq(parties.id, partyId), eq(parties.orgId, orgId))).limit(1), windowOf(orgId, partyId),
  ]);
  return { partyId, partyName: party?.name ?? "", email: party?.email ?? "", window: row ? shown(row, withUrl) : null };
}

/** Open a customer's window, or keep the one they have and give it its full time again. `fresh` makes a new address, and the old one stops working.
 * One that has run out gets a new address too: whoever still holds the old one must not be let back in. */
export async function openWindow(orgId: string, rawParty: unknown, fresh: boolean, actorId: string | null) {
  const partyId = await requireExporter(orgId, rawParty), row = await windowOf(orgId, partyId);
  if (row && !fresh && live(row)) await db.update(customerWindows).set({ expiresAt: until() }).where(eq(customerWindows.id, row.id));
  else {
    const token = randomBytes(32).toString("base64url"), set = { tokenHash: hashOf(token), tokenEnc: encryptSecret(token)!, expiresAt: until(), createdBy: actorId };
    // Two people pressing at once get one window between them, and both are then shown the address that stands.
    await db.insert(customerWindows).values({ orgId, partyId, ...set }).onConflictDoUpdate({ target: [customerWindows.orgId, customerWindows.partyId], set: { ...set, lastOpenedAt: null, createdAt: new Date() } });
  }
  return windowState(orgId, partyId, true);
}

export async function closeWindow(orgId: string, rawParty: unknown) {
  const partyId = await requireExporter(orgId, rawParty);
  await db.delete(customerWindows).where(and(eq(customerWindows.orgId, orgId), eq(customerWindows.partyId, partyId)));
  return windowState(orgId, partyId);
}

// ── the page, for the customer ──

export type WindowKey = { id: string; orgId: string; partyId: string };

/** The one door in. Not found, expired and switched off all answer the same, so an address cannot be probed. */
export async function windowByToken(token: unknown): Promise<WindowKey | null> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [row] = await db.select({ w: customerWindows, modules: organisations.enabledModules }).from(customerWindows).innerJoin(organisations, eq(organisations.id, customerWindows.orgId))
    .innerJoin(parties, and(eq(parties.id, customerWindows.partyId), eq(parties.orgId, customerWindows.orgId)))
    .where(eq(customerWindows.tokenHash, hashOf(token))).limit(1);
  if (!row || row.w.expiresAt.getTime() < Date.now() || !hasModule(row.modules, "customer_stock") || await isOrgBlocked(row.w.orgId)) return null;
  return { id: row.w.id, orgId: row.w.orgId, partyId: row.w.partyId };
}

export async function windowView(key: WindowKey) {
  const { orgId, partyId } = key;
  const [from, [party], orders, jobs, waiting, straight, dips, approved, reports, deliveries] = await Promise.all([
    letterhead(orgId),
    db.select({ name: parties.name }).from(parties).where(and(eq(parties.id, partyId), eq(parties.orgId, orgId))).limit(1),
    customerOrders(orgId, partyId), customerJobs(orgId, partyId), waitingLines(orgId, partyId), listLoads(orgId, { ownerPartyId: partyId, noDyeLot: true }),
    waitingDips(orgId, partyId),
    db.select({ no: colourApprovals.approvalNo, on: colourApprovals.approvedOn, shade: shades, fabric: apItems.name }).from(colourApprovals).innerJoin(shades, eq(shades.id, colourApprovals.shadeId)).innerJoin(apItems, eq(apItems.id, colourApprovals.itemId))
      .where(and(eq(colourApprovals.orgId, orgId), eq(colourApprovals.partyId, partyId), isNull(colourApprovals.withdrawnOn))).orderBy(desc(colourApprovals.approvedOn)).limit(PAPERS),
    // Only the last word on a dye lot, and only when it passed: a failed test is ours to put right first.
    db.select({ id: testReports.id, no: testReports.reportNo, on: testReports.testDate, header: testReports.header }).from(testReports)
      .where(and(eq(testReports.orgId, orgId), eq(testReports.partyId, partyId), sharedReport)).orderBy(desc(testReports.testDate), desc(testReports.createdAt)).limit(PAPERS),
    db.select({ id: customerDeliveries.id, no: customerDeliveries.deliveryNo, on: customerDeliveries.deliveryDate, qty: sql<string>`sum(${customerDeliveryLines.qtyOut})`, uom: sql<string | null>`case when count(distinct ${apItems.baseUom}) = 1 then min(${apItems.baseUom}) end` })
      .from(customerDeliveries).innerJoin(customerDeliveryLines, eq(customerDeliveryLines.deliveryId, customerDeliveries.id)).innerJoin(sql`inventory_lots il`, sql`il.id = ${customerDeliveryLines.lotId}`).innerJoin(apItems, sql`${apItems.id} = il.item_id`)
      .where(and(eq(customerDeliveries.orgId, orgId), eq(customerDeliveries.partyId, partyId), eq(customerDeliveries.status, "Posted")))
      .groupBy(customerDeliveries.id).orderBy(desc(customerDeliveries.deliveryDate), desc(customerDeliveries.createdAt)).limit(PAPERS),
  ]);
  const stageOf = new Map(jobs.map(j => [j.id, j.flow.stage])), dateOf = new Map(jobs.filter(j => stepOf(j.flow.stage) !== "delivered").map(j => [j.id, j.expectedDate]));
  const recent = since(), asked = new Set(dips.map(d => d.shadeId).filter(Boolean)), answered = new Set(dips.filter(d => d.reply).map(d => d.shadeId).filter(Boolean));
  const dipState = (pending: boolean, shadeId: string): DipState => (!pending ? null : answered.has(shadeId) ? "answered" : asked.has(shadeId) ? "yours" : "ours");
  // Finished work leaves the page after a while; its papers stay.
  const keep = orders.filter(o => o.status !== "Cancelled" && (o.tab !== "done" || o.orderDate >= recent || o.receipts.some(r => r.receivedDate >= recent)));
  return {
    from, customer: party?.name ?? "",
    orders: keep.map(o => ({ ...o, colours: o.colours.filter(c => c.state !== "none") })).filter(o => o.colours.length).map(o => ({
      id: o.id, orderNo: o.orderNo, yourRef: o.customerRef, orderDate: o.orderDate, ordered: o.total.ordered, received: o.total.received, delivered: o.total.delivered,
      colours: o.colours.map(c => ({
        id: c.id, shade: c.shade, colour: c.colour, depth: c.depth, colourRef: c.colourRef, due: latestDate([c.expectedDate, ...c.dyeLots.map(d => dateOf.get(d.id))]), ordered: c.total.ordered, received: c.total.received, delivered: c.total.delivered,
        fabrics: c.lines.map(l => ({ name: o.fabrics.find(f => f.id === l.fabricId)?.itemName ?? "", style: o.fabrics.find(f => f.id === l.fabricId)?.styleNo ?? null, kg: l.ordered })),
        step: withApproval(colourStep({ toCome: c.toCome, ...c.total, stages: c.dyeLots.flatMap(d => stageOf.get(d.id) ?? []) }), dipState(c.labDip === "pending", c.shadeId)),
        labDip: dipState(c.labDip === "pending", c.shadeId), colourOk: c.labDip === "approved",
      })),
    })),
    // Goods that came with no order on file are shown too, by what was received.
    loose: [
      ...jobs.filter(j => !j.orders.length && !j.isSample && j.flow.stage !== "closed" && j.flow.stage !== "invoice").map(j => ({ id: j.id, shade: j.shade, colour: j.colour, depth: j.depth, kg: j.kg, due: j.expectedDate, step: withApproval(stepOf(j.flow.stage), dipState(j.labDipPending, j.shadeId)), labDip: dipState(j.labDipPending, j.shadeId), lot: j.dyeLotNo as string | null })),
      ...waiting.filter(l => !l.order).map(l => ({ id: l.lotId, shade: l.shade ?? "Colour not given", colour: l.colour, depth: l.depth, kg: l.freeKg, due: l.expectedDate, step: "received" as const, labDip: null, lot: null })),
      // Batches planned straight from stock have no dye lot to follow, so they are shown by themselves.
      ...straight.filter(b => (b.status === "Planned" || b.status === "Running" || (b.status === "Done" && (b.left ?? 0) > 0.01)) && b.loadUom?.toLowerCase() === "kg").map(b => ({
        id: b.id, shade: b.shade ?? b.sources[0]?.itemName ?? "Goods", colour: null, depth: null, kg: b.status === "Done" ? b.left ?? 0 : b.plannedQty, due: b.promisedDate, step: b.status === "Planned" ? "received" as const : b.status === "Running" ? "dyeing" as const : "finishing" as const, labDip: null, lot: null,
      })),
    ],
    dips: groupDips(dips),
    approved: approved.map(a => ({ no: a.no, on: a.on, shade: a.shade.name, colour: a.shade.colour, depth: a.shade.depth, colourRef: colourRef(a.shade), fabric: a.fabric })),
    reports: reports.map(r => { const h = r.header as ReportHeader; return { id: r.id, no: r.no, on: r.on, shade: h.shade, lot: h.dyeLotNo }; }),
    deliveries: deliveries.map(d => ({ id: d.id, no: d.no, on: d.on, qty: kg2(Number(d.qty)), uom: d.uom })),
  };
}
export type WindowView = Awaited<ReturnType<typeof windowView>>;

/** The latest report of its dye lot, and it passed on its own. One accepted by concession says why in our own words, so we send that one ourselves. */
const sharedReport = sql`${testReports.result} = 'Pass' and ${testReports.concessionReason} is null and not exists (select 1 from test_reports later where later.dye_lot_id = ${testReports.dyeLotId} and later.revision > ${testReports.revision})`;

/** Lab dips this customer has been sent and has not been answered for yet. */
async function waitingDips(orgId: string, partyId: string) {
  return db.select({
    id: labDips.id, sampleId: dyeSamples.id, sampleNo: dyeSamples.sampleNo, yourRef: dyeSamples.customerRef, round: labDips.round, option: labDips.option, sentDate: labDips.sentDate,
    shadeId: dyeSamples.shadeId, words: dyeSamples.colour, shade: shades, fabric: apItems.name, light1: dyeSamples.light1, light2: dyeSamples.light2, reply: labDipReplies,
  }).from(labDips).innerJoin(dyeSamples, eq(dyeSamples.id, labDips.sampleId)).leftJoin(shades, eq(shades.id, dyeSamples.shadeId)).leftJoin(apItems, eq(apItems.id, dyeSamples.itemId)).leftJoin(labDipReplies, eq(labDipReplies.dipId, labDips.id))
    .where(and(eq(labDips.orgId, orgId), eq(dyeSamples.partyId, partyId), eq(dyeSamples.status, "Open"), eq(labDips.decision, "Pending"), isNotNull(labDips.sentDate)))
    .orderBy(asc(labDips.sentDate), asc(labDips.round), asc(labDips.option));
}
function groupDips(rows: Awaited<ReturnType<typeof waitingDips>>) {
  return [...new Set(rows.map(r => r.sampleId))].map(id => {
    const mine = rows.filter(r => r.sampleId === id), r = mine[0];
    return {
      id, sampleNo: r.sampleNo, yourRef: r.yourRef, shade: r.shade?.name ?? r.words ?? "", colour: r.shade?.colour ?? null, depth: r.shade?.depth ?? null, colourRef: r.shade ? colourRef(r.shade) : null,
      light: lightsText(r.light1 ?? r.shade?.lightSource, r.light1 ? r.light2 : r.shade?.lightSource2), fabric: r.fabric,
      options: mine.map(o => ({ id: o.id, round: o.round, option: o.option, sentOn: o.sentDate!, reply: o.reply ? { decision: o.reply.decision, reason: o.reply.reason, saidBy: o.reply.saidBy, note: o.reply.note } : null })),
    };
  });
}

/** Colours this customer still has to answer, counted as their page counts them. */
export const coloursToAnswer = async (orgId: string, partyId: string): Promise<number> => groupDips(await waitingDips(orgId, partyId)).filter(d => !d.options.some(o => o.reply)).length;

/** Keep the customer's answer. One statement checks that the dip is theirs, was sent and is still open, and writes. */
export async function answerFromWindow(key: WindowKey, raw: unknown): Promise<{ saved: true; reply: WindowReply; sampleId: string }> {
  const got = readReply(raw);
  if ("error" in got) return fail(got.error);
  const r = got.reply;
  // The sample is held first, so two answers to its options come one after the other and exactly one yes is left.
  const own = sql`select s.id from lab_dips d join dye_samples s on s.id = d.sample_id where d.id = ${r.dipId}::uuid and d.org_id = ${key.orgId}::uuid and s.party_id = ${key.partyId}::uuid`;
  const [, kept] = await db.batch([
    db.execute(sql`select id from dye_samples where id = (${own}) for update`),
    db.execute(sql`
    insert into lab_dip_replies (dip_id, org_id, sample_id, decision, reason, said_by, note)
    select d.id, d.org_id, d.sample_id, ${r.decision}, ${r.reason}::varchar, ${r.saidBy}, ${r.note}::varchar from lab_dips d join dye_samples s on s.id = d.sample_id
    where d.id = ${r.dipId}::uuid and d.org_id = ${key.orgId}::uuid and s.party_id = ${key.partyId}::uuid and s.status = 'Open' and d.decision = 'Pending' and d.sent_date is not null
    on conflict (dip_id) do update set decision = excluded.decision, reason = excluded.reason, said_by = excluded.said_by, note = excluded.note, created_at = now()
    returning sample_id`),
    // Only one option of a colour can be the one to dye to: a second yes replaces the first.
    ...(r.decision === "Approved" ? [db.execute(sql`delete from lab_dip_replies x where x.sample_id = (${own}) and x.decision = 'Approved' and x.dip_id <> ${r.dipId}::uuid
      and exists (select 1 from lab_dip_replies y join lab_dips d on d.id = y.dip_id where y.dip_id = ${r.dipId}::uuid and y.decision = 'Approved' and d.decision = 'Pending')`)] : []),
  ] as any) as any[];
  const saved = kept.rows as { sample_id: string }[];
  if (!saved.length) return fail("This lab dip no longer waits for your answer. Reload the page.");
  return { saved: true, reply: r, sampleId: saved[0].sample_id };
}

export const markOpened = (key: WindowKey) => db.update(customerWindows).set({ lastOpenedAt: new Date() }).where(eq(customerWindows.id, key.id));

/** A paper, only when it is this customer's and one the page itself would list. */
export async function windowPaper(key: WindowKey, kind: string, id: string) {
  if (!isUuid(id)) return null;
  if (kind === "report") {
    const [own] = await db.select({ id: testReports.id }).from(testReports).where(and(eq(testReports.id, id), eq(testReports.orgId, key.orgId), eq(testReports.partyId, key.partyId), sharedReport)).limit(1);
    if (!own) return null;
    const r = await reportById(key.orgId, id), h = r.header as ReportHeader;
    return {
      kind: "report" as const, from: r.from, reportNo: r.reportNo, revision: r.revision, result: r.result, concessionReason: null, testedBy: r.testedBy, testDate: r.testDate, note: null,
      header: { dyeLotNo: h.dyeLotNo, partyName: h.partyName, shade: h.shade, colourRef: h.colourRef, process: h.process, machines: [] as string[] },
      lines: (r.lines as ReportLine[]).map(l => ({ lotId: l.lotId, label: l.label, trim: l.trim, reqGsm: l.reqGsm, reqWidth: l.reqWidth, reqWidthForm: l.reqWidthForm, figures: l.figures, failures: l.failures })),
    };
  }
  if (kind === "delivery") {
    const [own] = await db.select({ id: customerDeliveries.id }).from(customerDeliveries).where(and(eq(customerDeliveries.id, id), eq(customerDeliveries.orgId, key.orgId), eq(customerDeliveries.partyId, key.partyId), eq(customerDeliveries.status, "Posted"))).limit(1);
    if (!own) return null;
    const d = await deliveryNote(key.orgId, id);
    // The same choice the print makes. A challan shows less, so less is sent. A check that did not pass is ours to put right, not a line on their paper.
    const challan = d.lines.every(l => l.challan) && d.lines.some(l => l.challan?.dyeLotNo);
    return {
      kind: "delivery" as const, from: d.from, deliveryNo: d.deliveryNo, deliveryDate: d.deliveryDate, ref: d.ref, note: d.note, status: d.status, partyName: d.partyName, vehicle: d.vehicle, driver: d.driver, totals: challan ? { qtyOut: d.totals.qtyOut, released: 0, loss: 0 } : d.totals,
      lines: d.lines.map(l => ({ id: l.id, lotId: l.lotId, lotNo: l.lotNo, sourceLotNo: l.sourceLotNo, itemName: l.itemName, uom: l.uom, descriptor: l.descriptor, batchNo: challan ? null : l.batchNo, qtyOut: l.qtyOut, released: challan ? 0 : l.released, loss: challan ? 0 : l.loss, lossPct: challan ? null : l.lossPct, checks: challan ? [] : l.checks.filter(c => c.result === "Pass").map(c => ({ name: c.name, result: c.result, value: null })), rework: l.rework, challan: l.challan })),
    };
  }
  return null;
}
export type WindowPaper = NonNullable<Awaited<ReturnType<typeof windowPaper>>>;
