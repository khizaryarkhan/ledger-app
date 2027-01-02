/**
 * Lab dips and colour approvals, database half (rules are pure, in lab-dips.ts). Nothing here is stock or posts anything.
 *
 * The customer's yes does everything in ONE db.batch, which Neon runs as a single transaction: the dip, its formula, the approval, the
 * order colours and dye lots waiting for it, and the sample. `must` makes a guarded UPDATE that finds nothing abort the whole batch.
 */

import { randomUUID } from "crypto";
import { db } from "@/db";
import { and, asc, desc, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import {
  apItems, colourApprovalFabrics, colourApprovals, dyeLotLines, dyeLots, dyeOrderColours, dyeOrderFabrics, dyeOrderLines, dyeOrders, dyeSamples,
  formulaLines, formulas, inventoryLots, labDipReplies, labDips, parties, shades,
} from "@/db/schema";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { LedgerValidationError } from "@/lib/ledger";
import { checkItems } from "@/lib/formulas/formula-server";
import { fileNames, keepFile } from "@/lib/dyeing/colour-files-server";
import { isCalendarDay } from "@/lib/dyeing/job-card";
import { ordersOfLots } from "@/lib/dyeing/order-links";
import { readPhoto, removeOldPhoto } from "@/lib/dyeing/receipt-photo-server";
import { colourRef } from "@/lib/dyeing/shades";
import { QTX_MAX, compare, readQtx, type DipReading } from "@/lib/dyeing/colour-reading";
import { underLights } from "@/lib/dyeing/lights";
import { dipName, nextPlace, readAnswer, readDip, released, sameRecipe, type DipAnswer, type LabRecipe } from "@/lib/dyeing/lab-dips";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const code = (e: any) => String(e?.code ?? e?.cause?.code ?? "");
/** One day of grace: the user's calendar may be ahead of the server's. */
const notFuture = (day: string | null) => { if (day && day > new Date(Date.now() + 86400000).toISOString().slice(0, 10)) fail("That day has not come yet."); };
type Raw = Record<string, any> | null | undefined;

const LATER = "Someone else changed this at the same moment. Reload it and try again; nothing was saved.";
/** An UPDATE that must find its row. Finding none divides by zero, which rolls the whole batch back. */
const must = (update: SQL) => db.execute(sql`with hit as (${update} returning 1) select 1 / count(*)::int from hit`);
/** 22012: a guard found nothing. 23505: someone took the same place, number or fabric first. */
async function commit(steps: unknown[]) {
  try { await db.batch(steps as any); }
  catch (e) { if (["22012", "23505"].includes(code(e))) fail(LATER); throw e; }
}

// ── reading ──

/** The figures, and the difference under every light. The two curves they come from stay here. */
function readingOf(raw: unknown) {
  if (!raw) return null;
  const { standardR, sampleR, ...rest } = raw as DipReading;
  return { ...rest, lights: underLights(standardR, sampleR) };
}

export async function dipsOf(orgId: string, where: SQL | undefined) {
  const rows = await db.select({ d: labDips, formulaCode: formulas.code, formulaVersion: formulas.version, approvalNo: colourApprovals.approvalNo, r: labDipReplies }).from(labDips)
    .leftJoin(formulas, eq(formulas.id, labDips.formulaId)).leftJoin(colourApprovals, eq(colourApprovals.id, labDips.approvalId)).leftJoin(labDipReplies, eq(labDipReplies.dipId, labDips.id))
    .where(and(eq(labDips.orgId, orgId), where)).orderBy(desc(labDips.round), asc(labDips.option));
  const files = await fileNames(orgId, "dip", rows.filter(x => x.d.reading).map(x => x.d.id));
  return rows.map(({ d, formulaCode, formulaVersion, approvalNo, r }) => ({
    colourFile: files.get(d.id) ?? null,
    id: d.id, sampleId: d.sampleId, round: d.round, option: d.option, recipe: d.recipe as LabRecipe, swatchPlace: d.swatchPlace, note: d.note, sentDate: d.sentDate,
    decision: d.decision, decidedOn: d.decidedOn, saidBy: d.saidBy, reason: d.reason, answerNote: d.answerNote, reading: readingOf(d.reading), photoName: d.photoName,
    formula: formulaCode ? `${formulaCode} v${formulaVersion}` : null, approvalNo,
    // What the customer said on their own page, until the lab records it.
    reply: r && d.decision === "Pending" ? { decision: r.decision, reason: r.reason, saidBy: r.saidBy, note: r.note, at: r.createdAt.toISOString() } : null,
  }));
}
export type DipRow = Awaited<ReturnType<typeof dipsOf>>[number];

async function sampleOf(orgId: string, id: string) {
  const [s] = isUuid(id) ? await db.select().from(dyeSamples).where(and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.id, id))).limit(1) : [];
  return s ?? fail("Sample not found.");
}
async function openSample(orgId: string, id: string) {
  const s = await sampleOf(orgId, id);
  if (s.status !== "Open") fail(`${s.sampleNo} is ${s.status.toLowerCase()}. Reopen it first.`);
  return s;
}
async function dipOf(orgId: string, id: string) {
  const [d] = isUuid(id) ? await dipsOf(orgId, eq(labDips.id, id)) : [];
  return d ?? fail("Lab dip not found.");
}

// ── the lab ──

/** Record a dip as it was dyed. Its amounts are kept with it, so a later round never changes what an earlier one was. */
export async function addDip(orgId: string, sampleId: string, raw: Raw, actorId: string | null) {
  const s = await openSample(orgId, sampleId);
  if (s.kind === "test") fail(`${s.sampleNo} is for testing only. Edit it and change the request type first.`);
  const got = readDip(raw);
  if ("error" in got) return fail(got.error);
  const { lines, startId, newRound, grams, ratio, ...rest } = got.dip;
  notFuture(rest.sentDate);
  if (rest.sentDate && rest.sentDate < s.receivedDate) fail("It cannot have been sent before the sample was received.");
  if (s.hasFabric) {
    const [tested] = await db.execute(sql`select 1 from fabric_tests where sample_id = ${sampleId} limit 1`).then(r => r.rows);
    if (!tested) fail("Test the fabric first: the formula depends on what it is made of.");
    if (!s.itemId) fail("Say which fabric this is first: open the test and choose it. The formula depends on it.");
  }
  const items = await checkItems(orgId, lines.map(l => l.itemId));
  const [start] = startId ? await db.select({ code: formulas.code, version: formulas.version }).from(formulas).where(and(eq(formulas.orgId, orgId), eq(formulas.id, startId))).limit(1) : [];
  const recipe: LabRecipe = {
    grams, ratio, startId: start ? startId : null, startName: start ? `${start.code} v${start.version}` : null,
    lines: lines.map(l => ({ itemId: l.itemId, itemName: items.get(l.itemId)!.name, uom: items.get(l.itemId)!.baseUom, basis: l.basis, amount: l.amount, unit: l.unit ?? null, step: l.step ?? null, stockPct: l.stockPct })),
  };
  const place = nextPlace(await db.select({ round: labDips.round, option: labDips.option }).from(labDips).where(and(eq(labDips.orgId, orgId), eq(labDips.sampleId, sampleId))), newRound);
  if (!place) return fail("This round is full. Start a new round.");
  const id = randomUUID();
  await commit([
    must(sql`update dye_samples set updated_at = now() where id = ${sampleId} and org_id = ${orgId} and status = 'Open'`),
    db.insert(labDips).values({ id, orgId, sampleId, ...place, recipe, ...rest, createdBy: actorId }),
  ]);
  return { id, name: dipName(place) };
}

/** Everything dyed and not sent yet goes to the customer together. */
export async function sendDips(orgId: string, sampleId: string, sentDate: unknown) {
  const s = await openSample(orgId, sampleId);
  if (!isCalendarDay(sentDate)) return fail("Give the day it was sent.");
  notFuture(sentDate);
  if (sentDate < s.receivedDate) fail("It cannot have been sent before the sample was received.");
  const done = await db.update(labDips).set({ sentDate }).where(and(eq(labDips.orgId, orgId), eq(labDips.sampleId, sampleId), eq(labDips.decision, "Pending"), sql`${labDips.sentDate} is null`)).returning({ id: labDips.id });
  if (!done.length) fail("There is no lab dip waiting to be sent.");
  return { sent: done.length, partyId: s.partyId };
}

/** The customer has a lab dip of this sample and has not answered it. */
export async function needsAnswer(orgId: string, sampleId: string) {
  await openSample(orgId, sampleId);
  const [one] = await db.select({ id: labDips.id }).from(labDips).where(and(eq(labDips.orgId, orgId), eq(labDips.sampleId, sampleId), eq(labDips.decision, "Pending"), sql`${labDips.sentDate} is not null`)).limit(1);
  if (!one) fail("No lab dip waits for this customer's answer.");
}

/** What to call this sample's colour when we write to its customer. */
export async function sampleNews(orgId: string, sampleId: string) {
  const s = await sampleOf(orgId, sampleId), [shade] = s.shadeId ? await db.select({ name: shades.name }).from(shades).where(and(eq(shades.orgId, orgId), eq(shades.id, s.shadeId))).limit(1) : [];
  return { partyId: s.partyId, colour: shade?.name ?? s.colour ?? s.sampleNo, ref: s.customerRef };
}

/** A dip entered by mistake: gone only while the customer has not been sent it. */
export async function removeDip(orgId: string, id: string) {
  const d = await dipOf(orgId, id);
  const done = await db.delete(labDips).where(and(eq(labDips.orgId, orgId), eq(labDips.id, id), eq(labDips.decision, "Pending"), sql`${labDips.sentDate} is null`)).returning({ photoUrl: labDips.photoUrl });
  if (!done.length) fail(`${dipName(d)} has been sent or answered, so it is kept.`);
  await removeOldPhoto(done[0].photoUrl, "");
  return { id };
}

// ── the customer's answer ──

const fabricsOf = async (orgId: string, shadeId: string) => db.select({ itemId: colourApprovalFabrics.itemId, approvalId: colourApprovalFabrics.approvalId, no: colourApprovals.approvalNo, seen: colourApprovals.updatedAt, mainId: colourApprovals.itemId, formulaId: colourApprovals.formulaId })
  .from(colourApprovalFabrics).innerJoin(colourApprovals, eq(colourApprovals.id, colourApprovalFabrics.approvalId))
  .where(and(eq(colourApprovalFabrics.orgId, orgId), eq(colourApprovalFabrics.shadeId, shadeId)));

/** What the answer form needs: the dip, the fabrics this shade is ordered on, and the approval it would renew. */
export async function answerState(orgId: string, id: string, chosenShade?: unknown) {
  const dip = await dipOf(orgId, id), s = await sampleOf(orgId, dip.sampleId);
  const [start] = dip.recipe.startId ? await db.select({ ratio: formulas.mediumRatio }).from(formulas).where(and(eq(formulas.orgId, orgId), eq(formulas.id, dip.recipe.startId))).limit(1) : [];
  const shadeId = s.shadeId ?? (isUuid(chosenShade) ? chosenShade : null);   // a sample asked for in words has none until the lab picks it
  const [ordered, live] = shadeId ? await Promise.all([
    db.selectDistinct({ itemId: dyeOrderFabrics.itemId, name: apItems.name }).from(dyeOrderLines).innerJoin(dyeOrders, eq(dyeOrders.id, dyeOrderLines.orderId))
      .innerJoin(dyeOrderColours, eq(dyeOrderColours.id, dyeOrderLines.colourId)).innerJoin(dyeOrderFabrics, eq(dyeOrderFabrics.id, dyeOrderLines.fabricId)).innerJoin(apItems, eq(apItems.id, dyeOrderFabrics.itemId))
      .where(and(eq(dyeOrderLines.orgId, orgId), eq(dyeOrders.partyId, s.partyId), eq(dyeOrders.status, "Open"), eq(dyeOrderColours.shadeId, shadeId))),
    fabricsOf(orgId, shadeId),
  ]) : [[], []];
  const [names] = await db.select({ shade: shades.name, fabric: apItems.name }).from(dyeSamples).leftJoin(shades, eq(shades.id, dyeSamples.shadeId)).leftJoin(apItems, eq(apItems.id, dyeSamples.itemId)).where(eq(dyeSamples.id, s.id)).limit(1);
  return {
    dip, sampleNo: s.sampleNo, colour: names.shade ?? s.colour ?? "", fabric: names.fabric, partyId: s.partyId, shadeId: s.shadeId, itemId: s.itemId, bulkRatio: start?.ratio == null ? dip.recipe.ratio : Number(start.ratio), ordered,
    approved: live.map(f => ({ itemId: f.itemId, approvalNo: f.no, main: f.itemId === f.mainId, mainId: f.mainId })),
  };
}
export type AnswerState = Awaited<ReturnType<typeof answerState>>;

/** Dips the customer has not answered, for this shade or for a colour not named as a shade yet: what a verbal yes may be about. */
export async function openDips(orgId: string, partyId: unknown, shadeId: unknown) {
  if (!isUuid(partyId) || !isUuid(shadeId)) return [];
  const rows = await db.select({ id: labDips.id, sampleNo: dyeSamples.sampleNo, colour: sql<string>`coalesce(${shades.name}, ${dyeSamples.colour}, '')`, round: labDips.round, option: labDips.option, sentDate: labDips.sentDate, swatchPlace: labDips.swatchPlace })
    .from(labDips).innerJoin(dyeSamples, eq(dyeSamples.id, labDips.sampleId)).leftJoin(shades, eq(shades.id, dyeSamples.shadeId))
    .where(and(eq(labDips.orgId, orgId), eq(labDips.decision, "Pending"), eq(dyeSamples.status, "Open"), eq(dyeSamples.partyId, partyId), sql`(${dyeSamples.shadeId} = ${shadeId} or ${dyeSamples.shadeId} is null)`))
    .orderBy(desc(labDips.createdAt));
  return rows;
}
export type OpenDip = Awaited<ReturnType<typeof openDips>>[number];

/** The order colours and dye lots that stop waiting once this shade is approved on `covered`, and the steps that say so. */
async function releaseSteps(orgId: string, partyId: string, shadeId: string, covered: Set<string>, on: string) {
  const [cells, lots] = await Promise.all([
    db.select({ id: dyeOrderColours.id, itemId: dyeOrderFabrics.itemId }).from(dyeOrderColours).innerJoin(dyeOrders, eq(dyeOrders.id, dyeOrderColours.orderId))
      .innerJoin(dyeOrderLines, eq(dyeOrderLines.colourId, dyeOrderColours.id)).innerJoin(dyeOrderFabrics, eq(dyeOrderFabrics.id, dyeOrderLines.fabricId))
      .where(and(eq(dyeOrderColours.orgId, orgId), eq(dyeOrders.partyId, partyId), ne(dyeOrders.status, "Cancelled"), eq(dyeOrderColours.shadeId, shadeId), eq(dyeOrderColours.labDip, "pending"))),
    db.select({ id: dyeLots.id, lotId: dyeLotLines.lotId, itemId: inventoryLots.itemId }).from(dyeLots).innerJoin(dyeLotLines, eq(dyeLotLines.dyeLotId, dyeLots.id))
      .innerJoin(inventoryLots, eq(inventoryLots.id, dyeLotLines.lotId))
      .where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.partyId, partyId), eq(dyeLots.shadeId, shadeId), eq(dyeLots.labDip, "pending"))),
  ]);
  const orders = await ordersOfLots(orgId, lots.map(l => l.lotId));
  const ids = (xs: { id: string }[]) => [...new Set(xs.map(x => x.id))];
  const done = released(covered,
    ids(cells).map(id => ({ id, items: cells.filter(c => c.id === id).map(c => c.itemId) })),
    ids(lots).map(id => {
      const own = lots.filter(l => l.id === id), behind = own.map(l => orders.get(l.lotId)).filter(o => o?.labDip === "pending").map(o => o!.colourId);
      return { id, items: own.map(l => l.itemId), waitsFor: [...new Set(behind)] };
    }));
  const set = { labDip: "approved", labDipApprovedOn: on };
  return {
    orders: done.colours.length, dyeLots: done.lots.length,
    steps: [
      ...(done.colours.length ? [db.update(dyeOrderColours).set(set).where(and(eq(dyeOrderColours.orgId, orgId), inArray(dyeOrderColours.id, ids(done.colours)), eq(dyeOrderColours.labDip, "pending")))] : []),
      ...(done.lots.length ? [db.update(dyeLots).set(set).where(and(eq(dyeLots.orgId, orgId), inArray(dyeLots.id, ids(done.lots)), eq(dyeLots.labDip, "pending")))] : []),
    ],
  };
}

/** Customer materials that may be named on an approval. */
async function fabricNames(orgId: string, ids: string[]) {
  const rows = ids.length ? await db.select({ id: apItems.id, name: apItems.name }).from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, ids), eq(apItems.customerMaterial, true))) : [];
  if (rows.length !== new Set(ids).size) fail("Choose the fabrics from Fabrics & Trims.");
  return new Map(rows.map(r => [r.id, r.name]));
}

const CHANGED = "The customer has changed their answer since you opened this. Close it and open it again.";
const CAN_ANSWER = ["Pending", "Adjust", "Rejected", "NotChosen"];

export async function answerDip(orgId: string, id: string, raw: Raw, actorId: string | null) {
  const got = readAnswer(raw);
  if ("error" in got) return fail(got.error);
  const a = got.answer, dip = await dipOf(orgId, id), s = await openSample(orgId, dip.sampleId);
  if (dip.decision === "Approved") fail(`${dipName(dip)} was already approved${dip.approvalNo ? ` as ${dip.approvalNo}` : ""}. For a new answer, record a new lab dip that starts from it.`);
  notFuture(a.decidedOn);
  if (a.decidedOn < (dip.sentDate ?? s.receivedDate)) fail("The answer cannot be older than the lab dip.");
  // The form says which reply from the customer's own page it was filled from. If they have changed their mind since, it is read again first.
  const seen = raw && "replyAt" in raw ? sql`(select date_trunc('milliseconds', r.created_at) from lab_dip_replies r where r.dip_id = ${id}::uuid) is not distinct from ${raw.replyAt ? String(raw.replyAt).replace("T", " ").replace("Z", "") : null}::timestamp` : sql`true`;
  if ((dip.reply?.at ?? null) !== (raw?.replyAt ?? null) && raw && "replyAt" in raw) fail(CHANGED);
  if (a.decision === "Approved") return approve(orgId, dip, s, a, actorId, seen);
  const done = await db.update(labDips).set({ decision: a.decision, decidedOn: a.decidedOn, saidBy: a.saidBy, reason: a.reason, answerNote: a.note, sentDate: dip.sentDate ?? a.decidedOn })
    .where(and(eq(labDips.orgId, orgId), eq(labDips.id, id), inArray(labDips.decision, CAN_ANSWER), seen)).returning({ id: labDips.id });
  if (!done.length) fail(LATER);
  return { id, approvalNo: null, orders: 0, dyeLots: 0, formula: null };
}

async function approve(orgId: string, dip: DipRow, s: typeof dyeSamples.$inferSelect, a: DipAnswer, actorId: string | null, seen: SQL) {
  // What was asked for in words has to become a shade on file: an approval is for a shade.
  const shadeId = s.shadeId ?? a.shadeId, itemId = s.itemId ?? a.itemId;
  if (!shadeId) return fail("Put this colour on the customer's list first, then approve it.");
  if (!itemId) return fail("Choose the fabric this colour is approved on.");
  const [shade] = await db.select().from(shades).where(and(eq(shades.orgId, orgId), eq(shades.id, shadeId), eq(shades.partyId, s.partyId))).limit(1);
  if (!shade) return fail("That colour does not belong to this customer.");
  const items = [itemId, ...a.covers.filter(c => c !== itemId)];
  const names = await fabricNames(orgId, items), live = await fabricsOf(orgId, shadeId);
  const mine = live.find(f => f.mainId === itemId && f.itemId === itemId);
  const taken = live.find(f => f.itemId === f.mainId && f.itemId !== itemId && items.includes(f.itemId));
  if (taken) fail(`${names.get(taken.itemId)} has its own approval, ${taken.no}. Leave it out here, or withdraw that one first.`);

  const approvalId = mine?.approvalId ?? randomUUID(), approvalNo = mine?.no ?? await nextDocNumber(orgId, "ColourApproval");
  const formula = await formulaFor(orgId, dip, s.partyId, shade, { itemId, name: names.get(itemId)! }, a.bulkRatio, mine?.formulaId ?? null, actorId);
  const covered = new Set([...live.filter(f => f.approvalId !== approvalId).map(f => f.itemId), ...items]);
  const out = await releaseSteps(orgId, s.partyId, shadeId, covered, a.decidedOn);
  await commit([
    must(sql`update dye_samples set status = 'Closed', status_reason = ${`Approved as ${approvalNo}`}, shade_id = ${shadeId}, item_id = ${itemId}, updated_at = now()
      where id = ${s.id} and org_id = ${orgId} and status = 'Open' and item_id is not distinct from ${s.itemId}::uuid and shade_id is not distinct from ${s.shadeId}::uuid`),
    ...formula.steps,
    mine
      ? must(sql`update colour_approvals set formula_id = ${formula.id}, dip_id = ${dip.id}, approved_on = ${a.decidedOn}, updated_at = now() where id = ${approvalId} and org_id = ${orgId} and withdrawn_on is null
          and date_trunc('milliseconds', updated_at) = ${mine.seen.toISOString().replace("T", " ").replace("Z", "")}::timestamp`)
      : db.insert(colourApprovals).values({ id: approvalId, orgId, approvalNo, partyId: s.partyId, shadeId, itemId, formulaId: formula.id, dipId: dip.id, approvedOn: a.decidedOn, createdBy: actorId }),
    must(sql`update lab_dips set decision = 'Approved', decided_on = ${a.decidedOn}, said_by = ${a.saidBy}, reason = null, answer_note = ${a.note}, sent_date = coalesce(sent_date, ${a.decidedOn}::date), formula_id = ${formula.id}, approval_id = ${approvalId}
      where id = ${dip.id} and org_id = ${orgId} and decision <> 'Approved' and ${seen}`),
    db.update(labDips).set({ decision: "NotChosen", decidedOn: a.decidedOn }).where(and(eq(labDips.orgId, orgId), eq(labDips.sampleId, s.id), ne(labDips.id, dip.id), eq(labDips.decision, "Pending"))),
    // A fabric another approval only covered now belongs here: the lab ticked it knowingly. Only approvals seen above are touched, so one
    // made at this same moment meets the unique index instead of silently losing its fabric.
    db.delete(colourApprovalFabrics).where(and(eq(colourApprovalFabrics.orgId, orgId), eq(colourApprovalFabrics.shadeId, shadeId), inArray(colourApprovalFabrics.approvalId, [approvalId, ...live.map(f => f.approvalId)]), sql`(${colourApprovalFabrics.approvalId} = ${approvalId} or ${inArray(colourApprovalFabrics.itemId, items)})`)),
    db.insert(colourApprovalFabrics).values(items.map(i => ({ orgId, approvalId, shadeId, itemId: i }))),
    ...out.steps,
  ]);
  return { id: dip.id, approvalNo, orders: out.orders, dyeLots: out.dyeLots, formula: formula.name };
}

/**
 * The formula an approved dip becomes. One on file with exactly these amounts is used as it is. Otherwise a new version of the formula
 * this shade already uses, or a new formula. It is approved because the customer approved what it dyed.
 */
async function formulaFor(orgId: string, dip: DipRow, partyId: string, shade: typeof shades.$inferSelect, fabric: { itemId: string; name: string }, bulkRatio: number | null, currentId: string | null, actorId: string | null) {
  const r = dip.recipe, ratio = bulkRatio ?? r.ratio;
  await checkItems(orgId, r.lines.map(l => l.itemId));
  const wanted = [...new Set([currentId, r.startId].filter(Boolean))] as string[];
  const found = wanted.length ? await db.select().from(formulas).where(and(eq(formulas.orgId, orgId), inArray(formulas.id, wanted))) : [];
  const lines = found.length ? await db.select().from(formulaLines).where(and(eq(formulaLines.orgId, orgId), inArray(formulaLines.formulaId, wanted))) : [];
  const same = found.find(f => f.status === "Approved" && (!f.partyId || f.partyId === partyId) && (f.mediumRatio == null ? null : Number(f.mediumRatio)) === ratio
    && sameRecipe(lines.filter(l => l.formulaId === f.id).map(l => ({ ...l, amount: Number(l.amount) })), r.lines));
  if (same) return { id: same.id, name: `${same.code} v${same.version}`, steps: [] };

  const parent = found.find(f => f.id === currentId && f.partyId === partyId), id = randomUUID();
  const versions = parent ? await db.select({ v: sql<number>`max(${formulas.version})::int` }).from(formulas).where(and(eq(formulas.orgId, orgId), sql`lower(${formulas.code}) = lower(${parent.code})`)) : [];
  const no = parent?.code ?? await nextDocNumber(orgId, "Formula"), version = parent ? Number(versions[0].v) + 1 : 1;
  return {
    id, name: `${no} v${version}`,
    steps: [
      db.insert(formulas).values({
        id, orgId, code: no, version, name: `${shade.name} on ${fabric.name}`.slice(0, 128), partyId, itemId: fabric.itemId, baseMaterial: fabric.name.slice(0, 128), reference: colourRef(shade)?.slice(0, 64) ?? null, shadeId: shade.id,
        mediumRatio: ratio == null ? null : String(ratio), processNotes: parent?.processNotes ?? null, parentId: parent?.id ?? r.startId, status: "Approved", approvedBy: actorId, approvedAt: new Date(), createdBy: actorId,
      }),
      db.insert(formulaLines).values(r.lines.map((l, i) => ({ orgId, formulaId: id, itemId: l.itemId, basis: l.basis, amount: String(l.amount), unit: l.unit, step: l.step, sortOrder: i }))),
    ],
  };
}

// ── approvals ──

export async function listApprovals(orgId: string) {
  const rows = await db.select({ a: colourApprovals, partyName: parties.name, shade: shades, fabric: apItems.name, code: formulas.code, version: formulas.version, d: labDips, sampleNo: dyeSamples.sampleNo }).from(colourApprovals)
    .innerJoin(parties, eq(parties.id, colourApprovals.partyId)).innerJoin(shades, eq(shades.id, colourApprovals.shadeId)).innerJoin(apItems, eq(apItems.id, colourApprovals.itemId))
    .innerJoin(formulas, eq(formulas.id, colourApprovals.formulaId)).leftJoin(labDips, eq(labDips.id, colourApprovals.dipId)).leftJoin(dyeSamples, eq(dyeSamples.id, labDips.sampleId))
    .where(eq(colourApprovals.orgId, orgId)).orderBy(desc(colourApprovals.approvedOn), desc(colourApprovals.createdAt)).limit(2000);
  const cover = await db.select({ approvalId: colourApprovalFabrics.approvalId, itemId: colourApprovalFabrics.itemId, name: apItems.name }).from(colourApprovalFabrics).innerJoin(apItems, eq(apItems.id, colourApprovalFabrics.itemId)).where(eq(colourApprovalFabrics.orgId, orgId));
  const gone = [...new Set(rows.flatMap(r => r.a.withdrawnFabrics ?? []))];
  const goneNames = new Map(gone.length ? (await db.select({ id: apItems.id, name: apItems.name }).from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, gone)))).map(i => [i.id, i.name]) : []);
  return rows.map(({ a, partyName, shade, fabric, code: no, version, d, sampleNo }) => ({
    id: a.id, approvalNo: a.approvalNo, partyId: a.partyId, partyName, shadeId: a.shadeId, shade: shade.name, colour: shade.colour, depth: shade.depth, colourRef: colourRef(shade), itemId: a.itemId, fabric,
    covers: (a.withdrawnOn ? (a.withdrawnFabrics ?? []).map(id => ({ id, name: goneNames.get(id) ?? "" })) : cover.filter(c => c.approvalId === a.id).map(c => ({ id: c.itemId, name: c.name }))).filter(c => c.id !== a.itemId),
    formulaId: a.formulaId, formula: `${no} v${version}`, approvedOn: a.approvedOn, saidBy: d?.saidBy ?? null, swatchPlace: d?.swatchPlace ?? null,
    sampleId: d?.sampleId ?? null, dip: d ? `${sampleNo}, round ${d.round}, option ${d.option}` : null, withdrawnOn: a.withdrawnOn, withdrawnReason: a.withdrawnReason,
  }));
}
export type ApprovalRow = Awaited<ReturnType<typeof listApprovals>>[number];

async function liveApproval(orgId: string, id: string) {
  const [a] = isUuid(id) ? await db.select().from(colourApprovals).where(and(eq(colourApprovals.orgId, orgId), eq(colourApprovals.id, id))).limit(1) : [];
  if (!a) return fail("Colour approval not found.");
  if (a.withdrawnOn) fail(`${a.approvalNo} was withdrawn.`);
  return a;
}

/** The lab says the same approval holds for more fabrics, such as the rib that goes with the body. */
export async function coverFabrics(orgId: string, id: string, raw: Raw) {
  const a = await liveApproval(orgId, id);
  const items = [...new Set((Array.isArray(raw?.covers) ? raw!.covers : []) as unknown[])];
  if (!items.length || items.length > 50 || !items.every(isUuid)) return fail("Choose the fabrics to add.");
  const on = isCalendarDay(raw?.today) ? raw!.today as string : new Date().toISOString().slice(0, 10);
  const names = await fabricNames(orgId, items as string[]), live = await fabricsOf(orgId, a.shadeId);
  const taken = live.find(f => items.includes(f.itemId));
  if (taken) fail(`${names.get(taken.itemId)} is already covered by ${taken.no}.`);
  const out = await releaseSteps(orgId, a.partyId, a.shadeId, new Set([...live.map(f => f.itemId), ...items as string[]]), on);
  await commit([
    must(sql`update colour_approvals set updated_at = now() where id = ${id} and org_id = ${orgId} and withdrawn_on is null`),
    db.insert(colourApprovalFabrics).values((items as string[]).map(itemId => ({ orgId, approvalId: id, shadeId: a.shadeId, itemId }))),
    ...out.steps,
  ]);
  return { id, approvalNo: a.approvalNo, fabrics: [...names.values()], orders: out.orders, dyeLots: out.dyeLots };
}

/** The approval no longer counts for new work. Orders and dye lots already marked approved are left as they are: a person decides about those. */
export async function withdrawApproval(orgId: string, id: string, raw: Raw) {
  const a = await liveApproval(orgId, id), reason = String(raw?.reason ?? "").trim();
  if (!reason) fail("Say why it is withdrawn.");
  if (reason.length > 255) fail("Keep the reason under 255 characters.");
  const on = isCalendarDay(raw?.today) ? raw!.today as string : new Date().toISOString().slice(0, 10);
  await commit([
    must(sql`update colour_approvals set withdrawn_on = ${on}, withdrawn_reason = ${reason}, updated_at = now(),
      withdrawn_fabrics = (select array_agg(f.item_id) from colour_approval_fabrics f where f.approval_id = ${id}) where id = ${id} and org_id = ${orgId} and withdrawn_on is null`),
    db.delete(colourApprovalFabrics).where(and(eq(colourApprovalFabrics.orgId, orgId), eq(colourApprovalFabrics.approvalId, id))),
  ]);
  return { id, approvalNo: a.approvalNo, reason };
}

// ── photo and weighing sheet ──

export async function dipPhoto(orgId: string, id: string) {
  if (!isUuid(id)) return null;
  const [row] = await db.select({ photoUrl: labDips.photoUrl, photoType: labDips.photoType, photoName: labDips.photoName }).from(labDips).where(and(eq(labDips.orgId, orgId), eq(labDips.id, id))).limit(1);
  return row ?? null;
}
/** The file is read again here: what is kept is what it says, not what a browser says it says. */
export async function saveDipReading(orgId: string, id: string, raw: Raw, actorId: string | null = null) {
  const text = raw?.text;
  if (typeof text !== "string" || !text.trim()) return fail("Choose the file from the spectrophotometer.");
  if (text.length > QTX_MAX) fail("This file is too big. Export only the readings you need.");
  const reading = compare(readQtx(text).readings, Number(raw?.standard), Number(raw?.sample));
  if (!reading) return fail("Choose the standard and the lab dip's reading.");
  const [done] = isUuid(id) ? await db.batch([db.update(labDips).set({ reading }).where(and(eq(labDips.orgId, orgId), eq(labDips.id, id))).returning({ id: labDips.id }), keepFile(orgId, "dip", id, text, raw?.fileName, actorId)]) : [[]];
  if (!done.length) fail("Lab dip not found.");
  return { id, de: reading.diff.de };
}
export async function saveDipPhoto(orgId: string, id: string, body: unknown) {
  const was = await dipPhoto(orgId, id);
  if (!was) return fail("Lab dip not found.");
  const photo = readPhoto(body, `lab-dip-photos/${id}`, "lab-dip");
  await db.update(labDips).set(photo).where(and(eq(labDips.orgId, orgId), eq(labDips.id, id)));
  await removeOldPhoto(was.photoUrl, photo.photoUrl);
  return { saved: true };
}
