/**
 * Samples and fabric tests, database half (rules are pure, in samples.ts). Nothing here is stock or posts anything, with one exception:
 * a test that finds a received LOT to be another fabric moves that lot to the right one, while it is still exactly as received.
 *
 * Each write is one db.batch, which Neon runs as a single transaction. The guarded UPDATE decides; the test row then takes its
 * `revision` only if the UPDATE left the fabric it names, so if the guard refused, that value is null and the whole transaction fails.
 */

import { db } from "@/db";
import { randomUUID } from "crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { apItems, dyeSamples, fabricTests, inventoryLots, inventoryMovements, labDipReplies, labDips, lotReceiving, lotRelots, parties, reworkLines, shades } from "@/db/schema";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { LedgerValidationError } from "@/lib/ledger";
import { allocatedByLot } from "@/lib/inventory/valuation";
import { dyeLotNosByLot } from "@/lib/dyeing/dye-lot-links";
import { listsFor } from "@/lib/dyeing/material-spec-server";
import { readPhoto, removeOldPhoto } from "@/lib/dyeing/receipt-photo-server";
import { openOrderLines } from "@/lib/dyeing/orders-server";
import { orderLinesById } from "@/lib/dyeing/order-links";
import { dropFile, fileNames, keepFile } from "@/lib/dyeing/colour-files-server";
import { dipsOf } from "@/lib/dyeing/lab-dips-server";
import { colourRef } from "@/lib/dyeing/shades";
import { isCalendarDay } from "@/lib/dyeing/job-card";
import { QTX_MAX, familyOf, screenColour, unlikeColour, readQtx, readingIn, suggestFrom, swatchOf, type Lab, type SwatchReading } from "@/lib/dyeing/colour-reading";
import { requireExporter } from "@/lib/dyeing/shades-server";
import { replyText } from "@/lib/dyeing/customer-window";
import { limitsFor } from "@/lib/dyeing/testing-server";
import { limitsText, testsMissing, type SampleStart } from "@/lib/dyeing/sample-request";
import { readFabricTest, readSample, sampleEnd, sampleStage, weightProblem, type SampleInput, type TestFigures } from "@/lib/dyeing/samples";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const code = (e: any) => e?.code ?? e?.cause?.code;

// ── reading ──

const SAMPLE_LIMIT = 1000;
/** The reading. Its curve only for one sample: a list has no use for it. */
const swatchFigures = (raw: unknown, curve = false) => { const x = raw as SwatchReading | null; return x ? { name: x.name, viewing: x.viewing, lab: x.lab, ...suggestFrom(x), info: x.info, r: curve ? x.r : undefined } : null; };

async function read(orgId: string, by: { id?: string; open?: boolean } = {}) {
  const received = alias(apItems, "received_item");
  const rows = await db.select({ s: dyeSamples, partyName: parties.name, shade: shades, itemName: apItems.name, receivedName: received.name }).from(dyeSamples)
    .innerJoin(parties, and(eq(parties.id, dyeSamples.partyId), eq(parties.orgId, orgId)))
    .leftJoin(shades, eq(shades.id, dyeSamples.shadeId)).leftJoin(apItems, eq(apItems.id, dyeSamples.itemId)).leftJoin(received, eq(received.id, dyeSamples.receivedItemId))
    .where(and(eq(dyeSamples.orgId, orgId), by.id ? eq(dyeSamples.id, by.id) : undefined, by.open ? eq(dyeSamples.status, "Open") : undefined)).orderBy(desc(dyeSamples.createdAt)).limit(SAMPLE_LIMIT);
  const dips = rows.length ? await db.select({ id: labDips.id, sampleId: labDips.sampleId, decision: labDips.decision, sentDate: labDips.sentDate, option: labDips.option, round: labDips.round, measured: sql<Lab | null>`${labDips.reading}->'sampleLab'`, against: sql<Lab | null>`${labDips.reading}->'standardLab'`, r: labDipReplies }).from(labDips).leftJoin(labDipReplies, eq(labDipReplies.dipId, labDips.id))
    .where(and(eq(labDips.orgId, orgId), inArray(labDips.sampleId, rows.map(r => r.s.id)))) : [];
  const found = new Map<string, TestFigures[]>();
  if (rows.length) for (const x of await db.select({ id: fabricTests.sampleId, f: fabricTests.figures }).from(fabricTests)
    .where(and(eq(fabricTests.orgId, orgId), inArray(fabricTests.sampleId, rows.map(r => r.s.id))))) found.set(x.id!, [...(found.get(x.id!) ?? []), x.f as TestFigures]);
  return rows.map(({ s, partyName, shade, itemName, receivedName }) => {
    const tested = found.get(s.id) ?? [], testsLeft = testsMissing(s.tests, tested);
    const mine = dips.filter(d => d.sampleId === s.id), out = mine.filter(d => d.decision === "Pending" && d.sentDate).map(d => d.sentDate!).sort();
    // Their yes is what matters when they said something about more than one option.
    // The newest lab dips beside the colour wanted. A file that can hardly be this colour is never shown as it.
    const round = Math.max(0, ...mine.map(d => d.round)), newest = mine.filter(d => d.round === round).sort((a, b) => a.option.localeCompare(b.option));
    const wantedLab = [(s.reading as SwatchReading | null)?.lab, (shade?.reading as SwatchReading | null)?.lab, ...newest.map(d => d.against)].find(x => x && !unlikeColour(shade?.colour, familyOf(x)));
    const said = mine.filter(d => d.decision === "Pending" && d.r).sort((a, b) => Number(b.r!.decision === "Approved") - Number(a.r!.decision === "Approved") || +b.r!.createdAt - +a.r!.createdAt)[0];
    return {
    id: s.id, sampleNo: s.sampleNo, partyId: s.partyId, partyName, receivedDate: s.receivedDate, hasFabric: s.hasFabric,
    shadeId: s.shadeId, colour: shade?.name ?? s.colour ?? (s.kind === "test" ? "Testing only" : s.repeatOfId && !s.hasStandard ? "As before" : "As the swatch"), colourText: s.colour, colourRef: shade ? colourRef(shade) : null, colourFamily: shade?.colour ?? null, depth: shade?.depth ?? null, light1: s.light1 ?? shade?.lightSource ?? null, light2: s.light1 ? s.light2 : shade?.lightSource2 ?? null, shadePhoto: !!shade?.photoName, shadeImage: !!shade?.photoName && !!shade.photoType?.startsWith("image/"), wantedHex: wantedLab ? screenColour(wantedLab) : null,
    round, options: newest.map(d => ({ option: d.option, hex: d.measured ? screenColour(d.measured) : null, decision: d.decision })),
    kind: s.kind, repeatOfId: s.repeatOfId, optionsWanted: s.optionsWanted, tolerance: s.tolerance === null ? null : Number(s.tolerance), returnSwatch: s.returnSwatch, returnFabric: s.returnFabric, incomingState: s.incomingState,
    processes: s.processes, finishes: s.finishes, brand: s.brand, orderRef: s.orderRef, styleNo: s.styleNo, season: s.season, endUse: s.endUse, contact: s.contact, rush: s.rush, askedTests: s.tests, testStandard: s.testStandard, washTemp: s.washTemp,  statedFabric: s.statedFabric,
    itemId: s.itemId, itemName: itemName ?? null, receivedItemId: s.receivedItemId, receivedName: receivedName ?? null,
    grams: s.grams === null ? null : Number(s.grams), size: s.size, hasStandard: s.hasStandard, standardPlace: s.standardPlace, swatchReading: swatchFigures(s.reading, !!by.id),
    customerRef: s.customerRef, neededBy: s.neededBy, note: s.note, photoName: s.photoName, status: s.status, statusReason: s.statusReason,
    tests: tested.length, testsLeft, stage: sampleStage({ kind: s.kind, status: s.status, hasFabric: s.hasFabric, tests: tested.length, left: testsLeft.length, fabricKnown: !!s.itemId, dips: mine }),
    dips: mine.length, answered: mine.filter(d => d.decision === "Adjust" || d.decision === "Rejected").length, sentOn: out[0] ?? null,   // the longest wait
    customerSaid: said ? { text: replyText(said.r!, said.option), dipId: said.id } : null,
  }; });
}
export type SampleRow = Awaited<ReturnType<typeof read>>[number];

export const listSamples = (orgId: string) => read(orgId);
export const openSamples = (orgId: string) => read(orgId, { open: true });

async function testsOf(orgId: string, where: ReturnType<typeof eq>) {
  const before = alias(apItems, "before_item");
  const rows = await db.select({ t: fabricTests, after: apItems.name, before: before.name }).from(fabricTests)
    .leftJoin(apItems, eq(apItems.id, fabricTests.itemAfter)).leftJoin(before, eq(before.id, fabricTests.itemBefore))
    .where(and(eq(fabricTests.orgId, orgId), where)).orderBy(desc(fabricTests.revision));
  return rows.map(({ t, after, before: was }) => ({
    id: t.id, revision: t.revision, testDate: t.testDate, testedBy: t.testedBy, method: t.method, note: t.note, figures: t.figures as TestFigures,
    itemAfter: t.itemAfter, fabric: after ?? "", before: t.itemBefore && t.itemBefore !== t.itemAfter ? was ?? null : null, wasUnknown: !t.itemBefore,
  }));
}
export type TestRow = Awaited<ReturnType<typeof testsOf>>[number];

export async function sampleDetail(orgId: string, id: string) {
  const [row] = isUuid(id) ? await read(orgId, { id }) : [];
  if (!row) return fail("Sample not found.");
  const [history, labDipRows, files] = await Promise.all([testsOf(orgId, eq(fabricTests.sampleId, id)), dipsOf(orgId, eq(labDips.sampleId, id)), fileNames(orgId, "sample", [id])]);
  const [again] = row.repeatOfId ? await db.select({ no: dyeSamples.sampleNo }).from(dyeSamples).where(and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.id, row.repeatOfId))).limit(1) : [];
  return { ...row, repeatOfNo: again?.no ?? null, history, labDips: labDipRows, colourFile: files.get(id) ?? null };
}

// ── samples ──

/** The shade and fabric named must be this customer's shade and a customer material. */
async function checkLinks(orgId: string, partyId: string, shadeId: string | null, itemId: string | null) {
  if (shadeId) {
    const [s] = await db.select({ id: shades.id }).from(shades).where(and(eq(shades.orgId, orgId), eq(shades.id, shadeId), eq(shades.partyId, partyId))).limit(1);
    if (!s) fail("That colour does not belong to this customer.");
  }
  if (itemId) await customerFabric(orgId, itemId);
}

/** What the form starts from once the customer is known: what they asked for last time, their earlier samples and buyers, and their saved test limits. */
export async function sampleStart(orgId: string, rawParty: unknown): Promise<SampleStart> {
  const partyId = await requireExporter(orgId, rawParty);
  const [rows, { limits }] = await Promise.all([
    db.select({ s: dyeSamples, shade: shades.name }).from(dyeSamples).leftJoin(shades, eq(shades.id, dyeSamples.shadeId))
      .where(and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.partyId, partyId), sql`${dyeSamples.status} <> 'Cancelled'`)).orderBy(desc(dyeSamples.createdAt)).limit(100),
    limitsFor(orgId, partyId),
  ]);
  const last = rows.find(r => r.s.light1 || r.s.optionsWanted || r.s.tolerance || r.s.testStandard || r.s.washTemp)?.s;
  return {
    defaults: last ? { sampleNo: last.sampleNo, light1: last.light1, light2: last.light2, optionsWanted: last.optionsWanted, tolerance: last.tolerance === null ? null : Number(last.tolerance), testStandard: last.testStandard, washTemp: last.washTemp } : null,
    earlier: rows.filter(r => r.s.kind !== "test").map(({ s, shade }) => ({ id: s.id, sampleNo: s.sampleNo, colour: shade ?? s.colour ?? "As the swatch", receivedDate: s.receivedDate, shadeId: s.shadeId, colourText: s.colour, itemId: s.itemId, statedFabric: s.statedFabric, brand: s.brand, endUse: s.endUse, processes: s.processes, finishes: s.finishes })),
    brands: [...new Set(rows.map(r => r.s.brand).filter((b): b is string => !!b))].slice(0, 30), limits: limitsText(limits),
  };
}
async function checkRepeat(orgId: string, partyId: string, repeatOfId: string | null, self?: string) {
  if (!repeatOfId) return;
  const [r] = await db.select({ id: dyeSamples.id }).from(dyeSamples).where(and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.id, repeatOfId), eq(dyeSamples.partyId, partyId))).limit(1);
  if (!r || r.id === self) fail("Choose the earlier sample from this customer's list.");
}
const qtxOf = (raw: SampleInput) => raw?.qtx as { text: string; fileName?: unknown };
/** A spectrophotometer file that came with the sample, read here so that what is kept is what the file says. */
function readingOf(raw: SampleInput): SwatchReading | null {
  const got = raw?.kind === "test" ? null : readingIn(raw?.qtx as Parameters<typeof readingIn>[0]);
  return got && "error" in got ? fail(got.error) : got as SwatchReading | null;
}
const kept = (s: { grams: number | null; tolerance: number | null }) => ({ grams: s.grams === null ? null : String(s.grams), tolerance: s.tolerance === null ? null : String(s.tolerance) });

/** `same`: the fabric is not being changed, so one since switched off may still be named. */
async function customerFabric(orgId: string, itemId: string, same = false) {
  const [item] = await db.select().from(apItems).where(and(eq(apItems.orgId, orgId), eq(apItems.id, itemId))).limit(1);
  if (!item || (!same && !item.customerMaterial)) return fail("Choose the fabric from Fabrics & Trims.");
  if (!same && item.status === "Inactive") fail(`${item.name} is switched off.`);
  return item;
}

export async function createSample(orgId: string, raw: SampleInput, actorId: string | null) {
  const reading = readingOf(raw), got = readSample({ ...raw, hasReading: !!reading });
  if ("error" in got) return fail(got.error);
  const s = got.sample, light = weightProblem(s);
  if (light) fail(light);
  const partyId = await requireExporter(orgId, raw?.partyId);
  await Promise.all([checkLinks(orgId, partyId, s.shadeId, s.itemId), checkRepeat(orgId, partyId, s.repeatOfId)]);
  const sampleNo = await nextDocNumber(orgId, "DyeSample");
  const id = randomUUID();
  const add = db.insert(dyeSamples).values({ id, orgId, sampleNo, partyId, ...s, ...kept(s), reading, receivedItemId: s.itemId, createdBy: actorId });
  if (reading) await db.batch([add, keepFile(orgId, "sample", id, qtxOf(raw).text, qtxOf(raw).fileName, actorId)]); else await add;
  return { id, sampleNo };
}

/** Change an open sample. Its customer never changes, and once it has been tested only a new test may say what fabric it is. */
export async function updateSample(orgId: string, id: string, raw: SampleInput, actorId: string | null = null) {
  const was = await sampleDetail(orgId, id);
  if (was.status !== "Open") fail(`${was.sampleNo} is ${was.status.toLowerCase()}. Reopen it to change it.`);
  const reading = readingOf(raw), got = readSample({ ...raw, hasReading: !!reading || !!was.swatchReading });
  if ("error" in got) return fail(got.error);
  const s = got.sample, light = weightProblem(s, was);
  if (light) fail(light);
  if (s.kind === "test" && was.dips) fail("A lab dip has been made for this sample, so it cannot become testing only.");
  await checkRepeat(orgId, was.partyId, s.repeatOfId, id);
  if (was.tests && !s.hasFabric) fail("This sample's fabric has been tested, so it cannot become a colour reference only.");
  await checkLinks(orgId, was.partyId, s.shadeId, was.tests || s.itemId === was.itemId ? null : s.itemId);
  const { itemId, ...rest } = s;
  // The fabric is written only while no test exists, checked in the statement itself: a test saved meanwhile is never overwritten.
  const untested = sql`not exists (select 1 from fabric_tests t where t.sample_id = ${id})`;
  const change = db.update(dyeSamples).set({
    ...rest, ...kept(s), ...(reading ? { reading } : {}), updatedAt: new Date(),
    itemId: sql`case when ${untested} then ${itemId}::uuid else ${dyeSamples.itemId} end`,
    receivedItemId: sql`case when ${untested} then ${itemId}::uuid else ${dyeSamples.receivedItemId} end`,
  }).where(and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.id, id), eq(dyeSamples.status, "Open"))).returning({ id: dyeSamples.id });
  const done = reading ? (await db.batch([change, keepFile(orgId, "sample", id, qtxOf(raw).text, qtxOf(raw).fileName, actorId)]))[0] : await change;
  if (!done.length) fail("That sample was just closed by someone else. Reload it.");
  return { id };
}

export async function setSampleStatus(orgId: string, id: string, status: unknown, reasonRaw: unknown) {
  if (status !== "Open" && status !== "Closed" && status !== "Cancelled") return fail("Unknown status.");
  const was = await sampleDetail(orgId, id);
  const reason = String(reasonRaw ?? "").trim().slice(0, 255);
  if (was.status === status) return { id, status };
  if (status === "Cancelled" && !reason) fail("Say why it is cancelled.");
  if (was.status !== "Open" && status !== "Open") fail(`${was.sampleNo} is ${was.status.toLowerCase()}. Reopen it first.`);
  if (status === "Closed") {
    const end = sampleEnd({ ...was, dips: was.labDips });
    if (end.status !== "Closed") fail("Nothing was sent to the customer, so there is nothing to close. Cancel the sample instead.");
    if (end.needsReason && !reason) fail(end.why === "unfinished" ? "Say why the other tests are not needed." : "Say why it is closed without an approval.");
  }
  const done = await db.update(dyeSamples).set({ status, statusReason: status === "Open" ? null : reason || null, updatedAt: new Date() })
    .where(and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.id, id), eq(dyeSamples.status, was.status))).returning({ id: dyeSamples.id });
  if (!done.length) fail("Someone else just changed this sample. Reload it.");
  return { id, status };
}

/** Bring several open samples forward at once: a rush, or the day they are needed by. All of them, or none. */
export async function planSamples(orgId: string, raw: Record<string, unknown> | null | undefined) {
  const ids = [...new Set(Array.isArray(raw?.ids) ? raw.ids : [])].filter(isUuid), day = raw?.neededBy;
  if (!ids.length || ids.length > SAMPLE_LIMIT) return fail("Tick the samples first.");
  if (typeof raw?.rush !== "boolean" && day === undefined) return fail("Say what to change.");
  if (day !== undefined && day !== null && !isCalendarDay(day)) return fail("Give the day they are needed by.");
  const mine = await db.select({ no: dyeSamples.sampleNo, status: dyeSamples.status, received: dyeSamples.receivedDate }).from(dyeSamples).where(and(eq(dyeSamples.orgId, orgId), inArray(dyeSamples.id, ids)));
  if (mine.length !== ids.length) fail("Some of these samples were not found. Reload the page.");
  const over = mine.filter(s => s.status !== "Open"), early = typeof day === "string" ? mine.filter(s => day < s.received) : [];
  if (over.length) fail(`${over.map(s => s.no).join(", ")} ${over.length === 1 ? "is" : "are"} not open.`);
  if (early.length) fail(`${early.map(s => s.no).join(", ")} ${early.length === 1 ? "was" : "were"} received after that day.`);
  const done = await db.update(dyeSamples).set({ ...(typeof raw?.rush === "boolean" ? { rush: raw.rush } : {}), ...(day !== undefined ? { neededBy: day as string | null } : {}), updatedAt: new Date() })
    .where(and(eq(dyeSamples.orgId, orgId), inArray(dyeSamples.id, ids), eq(dyeSamples.status, "Open"))).returning({ id: dyeSamples.id });
  return { changed: done.length };
}

// ── testing ──

async function readTest(orgId: string, raw: SampleInput, current: string | null, earlier = false) {
  const got = readFabricTest(raw, (await listsFor(orgId)).fibre, { unknown: !current, earlier });
  if ("error" in got) return fail(got.error);
  const item = got.test.itemId ? await customerFabric(orgId, got.test.itemId, got.test.itemId === current) : null;
  return { test: got.test, item };
}

const LATER = "Someone else changed this while you were testing. Reload it and try again; nothing was saved.";
/** 23502: the guard refused, so the revision came back null. 23505: someone saved the same revision first. */
async function commit(steps: unknown[]) {
  try { await db.batch(steps as any); }
  catch (e) { if (["23502", "23505"].includes(code(e))) fail(LATER); throw e; }
}

export async function testSample(orgId: string, id: string, raw: SampleInput, actorId: string | null) {
  const was = await sampleDetail(orgId, id);
  if (was.status !== "Open") fail(`${was.sampleNo} is ${was.status.toLowerCase()}. Reopen it first.`);
  if (!was.hasFabric) fail("Only a colour reference came with this sample, so there is no fabric to test.");
  const { test, item } = await readTest(orgId, raw, was.itemId, was.history.length > 0);
  const { itemId, ...rest } = test;
  const mine = and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.id, id), eq(dyeSamples.status, "Open"));
  await commit([
    db.update(dyeSamples).set({ itemId, updatedAt: new Date() }).where(and(mine, sql`${dyeSamples.itemId} is not distinct from ${was.itemId}::uuid`)),
    db.insert(fabricTests).values({
      orgId, sampleId: id, ...rest, itemBefore: was.itemId, itemAfter: itemId, createdBy: actorId,
      revision: sql`(select ${(was.history[0]?.revision ?? 0) + 1}::int from dye_samples s where s.id = ${id} and s.status = 'Open' and s.item_id is not distinct from ${itemId}::uuid)`,
    }),
  ]);
  return { id, fabric: item?.name ?? null, changed: was.itemId !== itemId };
}

/** A received lot as the test screen needs it: what it is, why its fabric can no longer change, and the order it came against. */
export async function lotTestState(orgId: string, lotId: string) {
  const [row] = isUuid(lotId) ? await db.select({ lot: inventoryLots, itemName: apItems.name, partyName: parties.name, rec: lotReceiving }).from(inventoryLots)
    .innerJoin(apItems, eq(apItems.id, inventoryLots.itemId)).innerJoin(parties, eq(parties.id, inventoryLots.ownerPartyId))
    .leftJoin(lotReceiving, eq(lotReceiving.lotId, inventoryLots.id))
    .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, lotId))).limit(1) : [];
  if (!row) return fail("Those goods were not found.");
  const { lot, rec } = row;
  const order = rec?.orderLineId ? (await orderLinesById(orgId, [rec.orderLineId])).get(rec.orderLineId) ?? null : null;
  return {
    lotId: lot.id, lotNo: lot.lotNo, partyId: lot.ownerPartyId!, partyName: row.partyName, itemId: lot.itemId, itemName: row.itemName, fixed: await whyFixed(orgId, lot),
    order: order ? { lineId: rec!.orderLineId!, orderNo: order.orderNo } : null,
    /** Lines of this customer's open orders for the same shade: where the goods may belong once the fabric is known. */
    orderLines: order ? (await openOrderLines(orgId, lot.ownerPartyId!)).filter(o => o.shadeId === rec!.shadeId)
      .map(o => ({ id: o.id, itemId: o.itemId, orderNo: o.orderNo, customerRef: o.customerRef, toCome: o.toCome })) : [],
    history: await testsOf(orgId, eq(fabricTests.lotId, lot.id)),
  };
}
export type LotTestState = Awaited<ReturnType<typeof lotTestState>>;

/** Why the fabric of a received lot can no longer be changed, or null while it is exactly as it was received. */
async function whyFixed(orgId: string, lot: typeof inventoryLots.$inferSelect): Promise<string | null> {
  if (lot.sourceType !== "customer") return "these goods were made from other lots";
  if (lot.status !== "Open" || lot.remainingQty !== lot.origQty) return "some of these goods have been used or delivered";
  const nos = (await dyeLotNosByLot(orgId, [lot.id])).get(lot.id) ?? [];
  if (nos.length) return `these goods are in dye lot ${nos.join(", ")}`;
  if ((await allocatedByLot(orgId, [lot.id], null)).get(lot.id)) return "these goods are planned in a batch";
  const [linked] = await db.select({ id: lotRelots.id }).from(lotRelots).where(and(eq(lotRelots.orgId, orgId), sql`(${lotRelots.fromLotId} = ${lot.id} or ${lotRelots.toLotId} = ${lot.id})`)).limit(1);
  if (linked) return "these goods were converted into other lots";
  const [back] = await db.select({ id: reworkLines.id }).from(reworkLines).where(and(eq(reworkLines.orgId, orgId), eq(reworkLines.lotId, lot.id))).limit(1);
  return back ? "some of these goods came back for rework" : null;
}

/**
 * Test a received lot. When the lab finds another fabric, the lot and its stock movement move to it together, and so does its place on the
 * customer's order: to `orderLineId` (a line for that fabric), or off the order. The app never keeps a link that no longer matches.
 */
export async function testLot(orgId: string, lotId: string, raw: SampleInput, actorId: string | null) {
  const was = await lotTestState(orgId, lotId);
  const { test, item } = await readTest(orgId, raw, was.itemId);
  const { itemId, ...rest } = test;
  if (!item || !itemId) return fail("Choose the fabric this is.");   // goods in the store always have one
  const changed = itemId !== was.itemId;
  // On another order line, the goods take what THAT line asks for: the old line's GSM, width and style were for the other fabric.
  let asked: Partial<typeof lotReceiving.$inferInsert> = { orderLineId: null };
  if (changed) {
    if (was.fixed) fail(`The fabric cannot be changed because ${was.fixed}. Record the test against ${was.itemName}, or undo that first.`);
    if (String(item.baseUom ?? "").toLowerCase() !== "kg") fail(`${item.name} is kept in ${item.baseUom ?? "no unit"}, and customers' goods are received in kilograms.`);
    if (was.order && raw?.orderLineId) {
      const line = was.orderLines.find(o => o.id === raw.orderLineId);
      if (line?.itemId !== itemId) fail("That order line is not for this fabric. Choose another, or take the goods off the order.");
      const o = (await openOrderLines(orgId, was.partyId)).find(x => x.id === line!.id);
      if (!o) return fail(LATER);
      asked = {
        orderLineId: o.id, pdoNo: o.customerRef, styleNo: o.styleNo, processes: o.processes, finishes: o.finishes,
        reqGsm: o.reqGsm === null ? null : String(o.reqGsm), reqWidth: o.reqWidth === null ? null : String(o.reqWidth), reqWidthForm: o.reqWidth === null ? null : o.reqWidthForm ?? "open",
      };
    } else if (was.order && raw?.offOrder !== true) fail(`These goods came against order ${was.order.orderNo} for ${was.itemName}. Choose the order line they belong to now, or take them off the order.`);
  }
  const now = sql`exists (select 1 from inventory_lots l where l.id = ${lotId} and l.item_id = ${itemId})`;
  const steps: unknown[] = !changed ? [] : [
    db.update(inventoryLots).set({ itemId }).where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, lotId), eq(inventoryLots.itemId, was.itemId),
      eq(inventoryLots.status, "Open"), sql`${inventoryLots.remainingQty} = ${inventoryLots.origQty}`,
      sql`not exists (select 1 from dye_lot_lines d where d.lot_id = ${lotId})`,
      sql`not exists (select 1 from process_batch_lots b join process_batches p on p.id = b.batch_id where b.lot_id = ${lotId} and p.status <> 'Cancelled')`,
      sql`not exists (select 1 from lot_relots r where r.from_lot_id = ${lotId} or r.to_lot_id = ${lotId})`)),
    db.update(inventoryMovements).set({ itemId }).where(and(eq(inventoryMovements.orgId, orgId), eq(inventoryMovements.lotId, lotId), now)),
    ...(was.order ? [db.update(lotReceiving).set(asked).where(and(eq(lotReceiving.orgId, orgId), eq(lotReceiving.lotId, lotId), now))] : []),
  ];
  await commit([...steps, db.insert(fabricTests).values({
    orgId, lotId, ...rest, itemBefore: was.itemId, itemAfter: itemId, createdBy: actorId,
    revision: sql`(select ${(was.history[0]?.revision ?? 0) + 1}::int from inventory_lots l where l.id = ${lotId} and l.item_id = ${itemId})`,
  })]);
  return { id: lotId, lotNo: was.lotNo, fabric: item.name, before: was.itemName, changed };
}

// ── photo ──

/** Takes away a wrong file, unless it is the only thing that says which colour is wanted. */
async function removeReading(orgId: string, id: string) {
  const was = await sampleDetail(orgId, id);
  if (was.status !== "Open") fail("That sample is not open.");
  if (!was.shadeId && !was.colourText && !was.hasStandard && !was.repeatOfId) fail("This file is the only thing that says which colour is wanted. Choose the right file, or give the colour first.");
  await db.batch([db.update(dyeSamples).set({ reading: null, updatedAt: new Date() }).where(and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.id, id), eq(dyeSamples.status, "Open"))), dropFile(orgId, "sample", id)]);
  return { id, name: null };
}

/** The colour asked for, read before anything is dyed. The file is read again here: what is kept is what it says, not what a browser says it says. */
export async function saveSwatchReading(orgId: string, id: string, raw: Record<string, unknown> | null | undefined, actorId: string | null = null) {
  if (raw?.remove === true) return removeReading(orgId, id);
  const text = raw?.text;
  if (typeof text !== "string" || !text.trim()) return fail("Choose the file from the spectrophotometer.");
  if (text.length > QTX_MAX) fail("This file is too big. Export only the reading you need.");
  const reading = swatchOf(readQtx(text).readings, Number(raw?.reading));
  if (!reading) return fail("Choose the reading of the customer's swatch.");
  const [done] = isUuid(id) ? await db.batch([db.update(dyeSamples).set({ reading, updatedAt: new Date() }).where(and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.id, id), eq(dyeSamples.status, "Open"))).returning({ id: dyeSamples.id }), keepFile(orgId, "sample", id, text, raw?.fileName, actorId)]) : [[]];
  if (!done.length) fail("That sample is not open.");
  return { id, name: reading.name };
}

export async function samplePhoto(orgId: string, id: string) {
  if (!isUuid(id)) return null;
  const [row] = await db.select({ photoUrl: dyeSamples.photoUrl, photoType: dyeSamples.photoType, photoName: dyeSamples.photoName }).from(dyeSamples)
    .where(and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.id, id))).limit(1);
  return row ?? null;
}

export async function saveSamplePhoto(orgId: string, id: string, body: unknown) {
  const was = await samplePhoto(orgId, id);
  if (!was) return fail("Sample not found.");
  const photo = readPhoto(body, `sample-photos/${id}`, "sample");
  await db.update(dyeSamples).set({ ...photo, updatedAt: new Date() }).where(and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.id, id)));
  await removeOldPhoto(was.photoUrl, photo.photoUrl);
  return { saved: true };
}
