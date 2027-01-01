/**
 * Dye lots, database half (rules are pure, in dye-lot.ts). Custody only: nothing here moves stock or posts.
 * neon-http has no transactions, so everything is validated before the first write and re-checked after it.
 */

import { db } from "@/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  apItems, clientReceipts, customerDeliveries, customerDeliveryLines, dyeLotLines, dyeLots, inventoryLots, loadChecks,
  lotJobCards, lotReceiving, lotRolls, parties, processBatches, processBatchLots, reworkLines, shades, workCentres,
} from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { allocatedByLot } from "@/lib/inventory/valuation";
import { WET_SHADE, qualityStatus } from "@/lib/dyeing/loss";
import { fibresUnknown, type MaterialSpec } from "@/lib/dyeing/material-spec";
import { lightsText } from "@/lib/dyeing/sample-request";
import { colourRef } from "@/lib/dyeing/shades";
import { checkLoads } from "@/lib/dyeing/split";
import { limitsOf } from "@/lib/dyeing/batches-server";
import { askedProcesses, cleanProcesses, dyeLotKey, processesError } from "@/lib/dyeing/receiving";
import { dropUnusedDyeLot, dyeLotStarted } from "@/lib/dyeing/dye-lot-links";
import { attachFormula } from "@/lib/formulas/formula-server";
import { ordersOfLots, stateOrderLabDip } from "@/lib/dyeing/order-links";
import { LAB_NEED_TEXT, labNeed, startingDip, type ApprovalRule, type GateLine, type LabNeed } from "@/lib/dyeing/approval-gate";
import { approvedPairs, gateSettings, testedLots } from "@/lib/dyeing/approval-card-server";
import { listRoutes } from "@/lib/dyeing/routes-server";
import { lineRoute, type Step } from "@/lib/dyeing/routes";
import {
  KG_TOLERANCE, LAB_DIPS, batchPlanError, gateShare, kg2, lotState, nextLotNo, takeError,
  type LotBatch, type PlanLine,
} from "@/lib/dyeing/dye-lot";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
/** The person's own calendar day, else the server's. */
const dayOf = (v: unknown) => (isDay(v) ? v : new Date().toISOString().slice(0, 10));
const num = (v: unknown) => Number(v ?? 0);
const orNull = (v: unknown) => (v == null ? null : Number(v));
/** A roll is in no batch, or only in a cancelled one. */
const noBatch = sql<boolean>`(${lotRolls.batchId} is null or exists (select 1 from process_batches pb where pb.id = ${lotRolls.batchId} and pb.status = 'Cancelled'))`;

// ── what is free to take ──

export type ReceivedLine = {
  lotId: string; lotNo: string | null; partyId: string; partyName: string; itemId: string; itemName: string;
  shadeId: string | null; shade: string | null; colour: string | null; depth: string | null; pantone: string | null; processes: string[] | null;
  gatePassNo: string | null; gatePassDate: string | null; receivedDate: string | null; expectedDate: string | null;
  greyGsm: number | null; greyWidth: number | null; greyWidthForm: string | null;
  reqGsm: number | null; reqWidth: number | null; reqWidthForm: string | null;
  finishes: string[] | null; pdoNo: string | null; styleNo: string | null; exporterRef: string | null;
  fabricType: string | null; lycra: boolean; fibresUnknown: boolean;
  receivedKg: number; receivedRolls: number | null; gateKg: number | null;
  /** The customer order the goods came against, with the lab dip of this colour on it. */
  order: { id: string; no: string; customerRef: string | null; colourId: string; labDip: string | null } | null;
  /** The current approval covering this fabric in this shade, what the store saw, and why the lab must see the goods first (null = ready). */
  approvalNo: string | null; gate: GateLine; labNeed: LabNeed | null; fabricCheckNote: string | null; approvalRule: ApprovalRule;
  freeKg: number; freeRolls: number | null;
  /** For a line weighed roll by roll: the rolls that can still be taken. */
  rolls: { id: string; rollNo: number; tag: string | null; weight: number }[] | null;
};

/** Customer lots with their receiving details and what is still free for a dye lot. */
async function receivedLines(orgId: string, lotIds: string[] | null, partyId?: string): Promise<ReceivedLine[]> {
  if (lotIds && !lotIds.length) return [];
  const rows = await db.select({
    lot: inventoryLots, r: lotReceiving, itemName: apItems.name, partyName: parties.name,
    shade: shades.name, colour: shades.colour, depth: shades.depth, pantone: shades.pantoneCode, card: lotJobCards, spec: apItems.materialSpec,
    gatePassNo: clientReceipts.clientRef, gatePassDate: clientReceipts.gatePassDate,
  }).from(inventoryLots)
    .innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .innerJoin(parties, eq(parties.id, inventoryLots.ownerPartyId))
    .leftJoin(lotReceiving, eq(lotReceiving.lotId, inventoryLots.id))
    .leftJoin(shades, eq(shades.id, lotReceiving.shadeId))
    .leftJoin(lotJobCards, eq(lotJobCards.lotId, inventoryLots.id))
    .leftJoin(clientReceipts, eq(clientReceipts.id, lotReceiving.receiptId))
    .where(and(eq(inventoryLots.orgId, orgId), sql`${inventoryLots.ownerPartyId} is not null`, sql`lower(coalesce(${apItems.baseUom}, '')) = 'kg'`,
      lotIds ? inArray(inventoryLots.id, lotIds) : eq(inventoryLots.status, "Open"), partyId ? eq(inventoryLots.ownerPartyId, partyId) : undefined))
    .orderBy(asc(inventoryLots.receivedDate), asc(inventoryLots.createdAt)).limit(lotIds ? lotIds.length : 2000);   // lots asked for by name are never cut off
  if (!rows.length) return [];
  const ids = rows.map(r => r.lot.id);

  const [held, allocs, batched, rolls, orders, approved, tested, gateRule] = await Promise.all([
    allocatedByLot(orgId, ids, null),
    db.select().from(dyeLotLines).where(and(eq(dyeLotLines.orgId, orgId), inArray(dyeLotLines.lotId, ids))),
    db.select({ lotId: processBatchLots.lotId, qty: sql<string>`sum(${processBatchLots.qty})` }).from(processBatchLots)
      .innerJoin(processBatches, eq(processBatches.id, processBatchLots.batchId))
      .where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.lotId, ids), sql`${processBatches.dyeLotId} is not null`,
        sql`${processBatches.status} <> 'Cancelled'`, sql`${processBatches.rerunOfId} is null`, eq(processBatches.fromReturn, false)))
      .groupBy(processBatchLots.lotId),
    db.select({ id: lotRolls.id, lotId: lotRolls.lotId, rollNo: lotRolls.rollNo, tag: lotRolls.tag, weight: lotRolls.weight, dyeLotId: lotRolls.dyeLotId, free: noBatch })
      .from(lotRolls).where(and(eq(lotRolls.orgId, orgId), inArray(lotRolls.lotId, ids))).orderBy(asc(lotRolls.rollNo)),
    ordersOfLots(orgId, ids),
    approvedPairs(orgId, rows.map(r => r.r?.shadeId).filter(Boolean) as string[]), testedLots(orgId, ids), gateSettings(orgId),
  ]);
  const batchedBy = new Map(batched.map(b => [b.lotId, num(b.qty)]));

  return rows.map(({ lot, r, itemName, partyName, shade, colour, depth, pantone, card, gatePassNo, gatePassDate, spec }) => {
    const mine = allocs.filter(a => a.lotId === lot.id);
    const allocKg = mine.reduce((s, a) => s + num(a.kg), 0);
    const receivedKg = num(r?.weightReceived ?? lot.origQty);
    const receivedRolls = r?.rollsReceived ?? lot.packageCount ?? null;
    // What is held elsewhere already covers the dye lots' own batches, so only their unbatched part is added.
    const reserved = allocKg - (batchedBy.get(lot.id) ?? 0);
    let freeKg = kg2(Math.max(0, Math.min(receivedKg - allocKg, num(lot.remainingQty) - (held.get(lot.id) ?? 0) - reserved)));
    const listed = rolls.filter(x => x.lotId === lot.id);
    const freeList = listed.filter(x => x.free && !x.dyeLotId)
      .map(x => ({ id: x.id, rollNo: x.rollNo, tag: x.tag, weight: num(x.weight) }));
    let freeRolls = listed.length ? freeList.length
      : receivedRolls == null ? null : Math.max(0, receivedRolls - mine.reduce((s, a) => s + (a.rolls ?? 0), 0));
    if (freeKg < KG_TOLERANCE || freeRolls === 0) { freeKg = 0; freeRolls = freeRolls == null ? null : 0; }
    const order = orders.get(lot.id), approvalNo = approved.get(`${r?.shadeId}|${lot.itemId}`) ?? null;
    const gate: GateLine = { approved: !!approvalNo, fabricCheck: r?.fabricCheck ?? null, tested: tested.has(lot.id), orderDip: order?.labDip ?? null, processes: r?.processes ?? null };
    return {
      lotId: lot.id, lotNo: lot.lotNo, partyId: lot.ownerPartyId!, partyName, itemId: lot.itemId, itemName,
      shadeId: r?.shadeId ?? null, shade: shade ?? card?.shade ?? null, colour: colour ?? null, depth: depth ?? null, pantone: pantone ?? null, processes: r?.processes ?? null,
      gatePassNo, gatePassDate, receivedDate: lot.receivedDate as string | null, expectedDate: card?.promisedDate ?? null,
      greyGsm: orNull(r?.greyGsm), greyWidth: orNull(r?.greyWidth), greyWidthForm: r?.greyWidthForm ?? null,
      reqGsm: orNull(r?.reqGsm), reqWidth: orNull(r?.reqWidth), reqWidthForm: r?.reqWidthForm ?? null,
      finishes: r?.finishes ?? null, pdoNo: r?.pdoNo ?? null, styleNo: r?.styleNo ?? null, exporterRef: r?.exporterRef ?? null,
      fabricType: (spec as { type?: string } | null)?.type ?? null, lycra: !!(spec as { lycra?: boolean } | null)?.lycra, fibresUnknown: fibresUnknown(spec as MaterialSpec | null),
      receivedKg, receivedRolls, gateKg: orNull(r?.weightGate),
      order: order ? { id: order.orderId, no: order.orderNo, customerRef: order.customerRef, colourId: order.colourId, labDip: order.labDip } : null,
      freeKg, freeRolls, rolls: listed.length ? freeList : null,
      approvalNo, gate, labNeed: labNeed(gate, gateRule.rule, gateRule.listed), fabricCheckNote: r?.fabricCheckNote ?? null, approvalRule: gateRule.rule,
    };
  });
}

export async function waitingLines(orgId: string, partyId?: string) {
  return (await receivedLines(orgId, null, partyId)).filter(l => l.freeKg >= KG_TOLERANCE);
}

/** Kg of each lot that no dye lot, batch or delivery has taken yet. */
export async function freeKgByLot(orgId: string, lotIds: string[]) {
  return new Map((await receivedLines(orgId, lotIds)).map(l => [l.lotId, l.freeKg]));
}

// ── lot numbers ──

/** The next number after the last one given for this process, or for any process when none is named. */
export async function suggestLotNo(orgId: string, process: string | null) {
  const all = await db.select({ no: dyeLots.dyeLotNo, key: dyeLots.noKey, processes: dyeLots.processes }).from(dyeLots)
    .where(eq(dyeLots.orgId, orgId)).orderBy(desc(dyeLots.createdAt));
  const taken = new Set(all.map(a => a.key));
  const last = process ? all.find(a => a.processes?.includes(process)) : all[0];
  return nextLotNo(last?.no, no => taken.has(dyeLotKey(no)!));
}

// ── create and change ──

export type TakeInput = { lotId: string; rolls?: number | null; kg?: number | null; rollIds?: string[] };
export type DyeLotInput = {
  dyeLotNo?: string; processes?: string[] | null; expectedDate?: string | null; labDip?: string | null; today?: string; lines?: TakeInput[];
  isSample?: boolean;
  /** For lines received without a shade. */
  shadeId?: string | null;
};

type Taken = { line: ReceivedLine; rolls: number | null; kg: number; rollIds: string[] };
type LotHead = { partyId?: string | null; shadeId?: string | null };

/** Check every line before anything is written. All lines: one exporter and one shade. What a line asked for never blocks. */
async function checkTakes(orgId: string, input: DyeLotInput, lot: LotHead) {
  const takes = input.lines ?? [];
  if (!Array.isArray(takes) || !takes.length) fail("Add at least one line.");
  if (takes.length > 100) fail("That is too many lines for one dye lot.");
  if (takes.some(t => !isUuid(t?.lotId))) fail("One of the lines is not valid.");
  if (new Set(takes.map(t => t.lotId)).size !== takes.length) fail("A line is listed twice.");
  const found = new Map((await receivedLines(orgId, takes.map(t => t.lotId))).map(l => [l.lotId, l]));

  let { partyId = null, shadeId = null } = lot;
  let chosen: string | null = null;
  if (input.shadeId) {
    if (!isUuid(input.shadeId)) fail("Choose a colour.");
    const [s] = await db.select().from(shades).where(and(eq(shades.orgId, orgId), eq(shades.id, input.shadeId!))).limit(1);
    if (!s) fail("That colour was not found.");
    chosen = s!.id; shadeId ??= s!.id; partyId ??= s!.partyId;
    if (shadeId !== s!.id || partyId !== s!.partyId) fail("One dye lot is one customer and one colour.");
  }
  shadeId ??= takes.map(t => found.get(t.lotId)?.shadeId).find(Boolean) ?? null;
  const [open] = await db.select({ lotId: processBatchLots.lotId, batchNo: processBatches.batchNo }).from(processBatchLots)
    .innerJoin(processBatches, eq(processBatches.id, processBatchLots.batchId))
    .where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.lotId, takes.map(t => t.lotId)), sql`${processBatches.dyeLotId} is null`,
      inArray(processBatches.status, ["Planned", "Running"]))).limit(1);
  if (open) fail(`${found.get(open.lotId)?.itemName ?? "A line"} has machine batch ${open.batchNo ?? ""} open outside a dye lot. Finish or cancel it first.`);
  const needShade: string[] = [];
  const out: Taken[] = takes.map(t => {
    const line = found.get(t.lotId) ?? fail("One of the lines was not found, or is not kept in kg.");
    const label = `${line.itemName} (${line.lotNo ?? ""})`;
    const lineShade = line.shadeId ?? shadeId;
    if (!lineShade) fail(`${label}: this line has no colour. Choose one for the dye lot.`);
    partyId ??= line.partyId; shadeId ??= lineShade;
    if (line.partyId !== partyId) fail("One dye lot is one customer.");
    if (lineShade !== shadeId) fail("One dye lot is one colour.");
    if (!line.shadeId) needShade.push(line.lotId);

    let rolls = t.rolls == null ? null : Number(t.rolls), kg = kg2(Number(t.kg)), rollIds: string[] = [];
    if (line.rolls) {
      rollIds = [...new Set((t.rollIds ?? []).map(String))];
      const picked = line.rolls.filter(r => rollIds.includes(r.id));
      if (!picked.length || picked.length !== rollIds.length) fail(`${label}: tick the rolls to take.`);
      rolls = picked.length; kg = kg2(picked.reduce((s, r) => s + r.weight, 0));
      if (kg > line.freeKg + KG_TOLERANCE) fail(`${label}: only ${line.freeKg} kg is free.`);
    } else {
      // The last take of a line clears its exact free weight, so no hundredth is left stranded.
      if (Math.abs(kg - line.freeKg) <= KG_TOLERANCE) kg = line.freeKg;
      const why = takeError(label, { rolls: line.freeRolls, kg: line.freeKg }, { rolls, kg });
      if (why) fail(why);
    }
    return { line, rolls: line.freeRolls == null ? null : rolls, kg, rollIds };
  });
  // Until the planner says otherwise, the lot does what its lines asked for.
  const { rule, listed } = await gateSettings(orgId);
  const gates = out.map(t => ({ ...t.line.gate, processes: input.processes?.length ? input.processes : t.line.processes }));
  return {
    takes: out, partyId: partyId!, shadeId: shadeId!, asked: askedProcesses(out.map(t => t.line.processes)), needShade,
    dip: startingDip(gates, rule, listed, !lot.shadeId),
    held: rule === "hold" ? gates.map(g => labNeed(g, rule, listed)).find(Boolean) ?? null : null,
  };
}

/** Write the allocations, then make sure no line ended up over-taken by a save made at the same moment. */
async function writeTakes(orgId: string, dyeLotId: string, shadeId: string, takes: Taken[], needShade: string[]) {
  const ids = takes.map(t => t.line.lotId);
  const prior = await db.select().from(dyeLotLines).where(and(eq(dyeLotLines.orgId, orgId), inArray(dyeLotLines.lotId, ids)));
  const made: string[] = [];
  try {
    for (const lotId of needShade) {
      await db.insert(lotReceiving).values({ orgId, lotId, shadeId }).onConflictDoUpdate({ target: lotReceiving.lotId, set: { shadeId } });
    }
    for (const t of takes) {
      const mine = prior.filter(p => p.lotId === t.line.lotId);
      const gate = gateShare(t.line.gateKg, t.line.receivedKg, t.kg,
        { kg: mine.reduce((s, p) => s + num(p.kg), 0), gateKg: mine.reduce((s, p) => s + num(p.gateKg), 0) });
      const [row] = await db.insert(dyeLotLines).values({
        orgId, dyeLotId, lotId: t.line.lotId, rolls: t.rolls, kg: t.kg.toFixed(6), gateKg: gate == null ? null : gate.toFixed(6),
      }).returning({ id: dyeLotLines.id });
      made.push(row.id);
      if (t.rollIds.length) {
        const got = await db.update(lotRolls).set({ dyeLotId }).where(and(eq(lotRolls.orgId, orgId), inArray(lotRolls.id, t.rollIds),
          sql`${lotRolls.dyeLotId} is null`, noBatch)).returning({ id: lotRolls.id });
        if (got.length !== t.rollIds.length) fail("Some of these rolls were taken by someone else at the same time. Try again.");
      }
    }
    const after = await db.select({ lotId: dyeLotLines.lotId, kg: sql<string>`sum(${dyeLotLines.kg})` }).from(dyeLotLines)
      .where(and(eq(dyeLotLines.orgId, orgId), inArray(dyeLotLines.lotId, ids))).groupBy(dyeLotLines.lotId);
    for (const a of after) {
      const t = takes.find(x => x.line.lotId === a.lotId)!;
      if (num(a.kg) > t.line.receivedKg + KG_TOLERANCE) fail(`${t.line.itemName}: someone else took it at the same time. Try again.`);
    }
  } catch (e) {
    try {
      if (made.length) await db.delete(dyeLotLines).where(and(eq(dyeLotLines.orgId, orgId), inArray(dyeLotLines.id, made)));
      const rollIds = takes.flatMap(t => t.rollIds);
      if (rollIds.length) await db.update(lotRolls).set({ dyeLotId: null }).where(and(eq(lotRolls.orgId, orgId), inArray(lotRolls.id, rollIds), eq(lotRolls.dyeLotId, dyeLotId)));
    } catch (undo) { console.error("[dye-lot] could not undo a failed allocation for dye lot", dyeLotId, undo); }
    throw e;
  }
}

function header(input: DyeLotInput) {
  const out: { expectedDate?: string | null; labDip?: string | null; isSample?: boolean } = {};
  if (input.isSample !== undefined) out.isSample = !!input.isSample;
  if (input.expectedDate !== undefined) {
    if (input.expectedDate && !isDay(input.expectedDate)) fail("The Expected Completion Date must be a real day.");
    out.expectedDate = input.expectedDate || null;
  }
  if (input.labDip !== undefined) {
    if (input.labDip && !(LAB_DIPS as readonly string[]).includes(input.labDip)) fail("Unknown lab dip status.");
    out.labDip = input.labDip || null;
  }
  return out;
}

function lotNoOf(v: unknown) {
  const no = String(v ?? "").trim();
  if (!no || !dyeLotKey(no)) fail("Enter the dye lot number.");
  if (no.length > 40) fail("Keep the dye lot number under 40 characters.");
  return no;
}

export async function createDyeLot(orgId: string, input: DyeLotInput, actorId: string | null) {
  const no = lotNoOf(input.dyeLotNo);
  const head = header(input);
  const badProcess = processesError(input.processes);
  if (badProcess) fail(badProcess);
  const got = await checkTakes(orgId, input, {});
  // Under Hold the customer's yes is recorded on the dye lot, where it asks which lab dip was approved; it is never just picked here.
  if (got.held && !head.isSample && (head.labDip ?? got.dip) !== "pending") fail(`${LAB_NEED_TEXT[got.held]} Make the dye lot with its lab dip pending, then record the customer's approval on it.`);
  const expected = head.expectedDate !== undefined ? head.expectedDate
    : got.takes.map(t => t.line.expectedDate).filter(Boolean).sort()[0] ?? null;
  const [lot] = await db.insert(dyeLots).values({
    orgId, partyId: got.partyId, shadeId: got.shadeId, dyeLotNo: no, noKey: dyeLotKey(no)!, processes: input.processes !== undefined ? cleanProcesses(input.processes) : got.asked,
    expectedDate: expected, labDip: head.labDip ?? got.dip, isSample: !!head.isSample, createdBy: actorId,
  }).onConflictDoNothing().returning({ id: dyeLots.id });
  if (!lot) fail(`Dye lot ${no} already exists.`);
  try { await writeTakes(orgId, lot.id, got.shadeId, got.takes, got.needShade); }
  catch (e) { await dropUnusedDyeLot(orgId, lot.id); throw e; }
  if (head.labDip && head.labDip !== got.dip) await stateOrderLabDip(orgId, lot.id, head.labDip, dayOf(input.today));
  return { id: lot.id, dyeLotNo: no };
}

async function lotOf(orgId: string, id: string) {
  if (!isUuid(id)) fail("Dye lot not found.");
  const [lot] = await db.select().from(dyeLots).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.id, id))).limit(1);
  return lot ?? fail("Dye lot not found.");
}

const STARTED = "A batch of this dye lot has started, so its number and lines are fixed.";

/** Change the number (until dyeing starts), the date or lab dip (any time), or add lines (until dyeing starts). */
export async function updateDyeLot(orgId: string, id: string, input: DyeLotInput) {
  const lot = await lotOf(orgId, id);
  const patch: Partial<typeof dyeLots.$inferInsert> = header(input);
  // The day a customer's hold ended (approved or waived), on the person's own calendar, so a late lot can be told apart
  // from our own delay.
  if (input.labDip !== undefined && patch.labDip !== lot.labDip) {
    patch.labDipApprovedOn = lot.labDip === "pending" && patch.labDip !== "pending"
      ? dayOf(input.today) : null;
  }
  const started = await dyeLotStarted(orgId, id);
  if (input.dyeLotNo !== undefined) {
    const no = lotNoOf(input.dyeLotNo);
    if (no !== lot.dyeLotNo) {
      if (started) fail(STARTED);
      const [clash] = await db.select({ id: dyeLots.id }).from(dyeLots).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.noKey, dyeLotKey(no)!))).limit(1);
      if (clash && clash.id !== id) fail(`Dye lot ${no} already exists.`);
      patch.dyeLotNo = no; patch.noKey = dyeLotKey(no)!;
    }
  }
  if (input.processes !== undefined) {
    const badProcess = processesError(input.processes);
    if (badProcess) fail(badProcess);
    const [drained] = await db.select({ id: processBatches.id }).from(processBatches)
      .where(and(eq(processBatches.orgId, orgId), eq(processBatches.dyeLotId, id), sql`${processBatches.drainedAt} is not null`)).limit(1);
    if (drained) fail("This dye lot has been dyed, so its process is fixed.");
    patch.processes = cleanProcesses(input.processes);
  }
  if (input.lines?.length) {
    if (started) fail(STARTED);
    const have = await db.select({ lotId: dyeLotLines.lotId }).from(dyeLotLines).where(and(eq(dyeLotLines.orgId, orgId), eq(dyeLotLines.dyeLotId, id)));
    if (input.lines.some(l => have.some(h => h.lotId === l.lotId))) fail("That line is already in this dye lot. Remove it first to change its quantity.");
    const got = await checkTakes(orgId, { ...input, shadeId: null }, { partyId: lot.partyId, shadeId: lot.shadeId });
    await writeTakes(orgId, id, lot.shadeId, got.takes, got.needShade);
    if (input.processes === undefined && !lot.processes && got.asked) patch.processes = got.asked;
    // Goods of an order still waiting for its lab dip hold the whole lot: nothing has started yet.
    if (input.labDip === undefined && got.dip && (!lot.labDip || got.dip === "pending")) { patch.labDip = got.dip; patch.labDipApprovedOn = null; }
  }
  if (Object.keys(patch).length) await db.update(dyeLots).set(patch).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.id, id)));
  if (input.labDip && input.labDip !== lot.labDip) await stateOrderLabDip(orgId, id, input.labDip, dayOf(input.today));
  return { id };
}

/** Planned batches that hold any of these lines are cancelled, which frees their rolls and quantity. */
async function cancelPlanned(orgId: string, dyeLotId: string, lotId: string | null) {
  const where = [eq(processBatches.orgId, orgId), eq(processBatches.dyeLotId, dyeLotId), eq(processBatches.status, "Planned")];
  if (lotId) where.push(sql`exists (select 1 from process_batch_lots pl where pl.batch_id = ${processBatches.id} and pl.lot_id = ${lotId})`);
  await db.update(processBatches).set({ status: "Cancelled", updatedAt: new Date() } as any).where(and(...where));
}

export async function removeDyeLotLine(orgId: string, id: string, lotId: string) {
  await lotOf(orgId, id);
  if (!isUuid(lotId)) fail("Line not found.");
  if (await dyeLotStarted(orgId, id)) fail(STARTED);
  await cancelPlanned(orgId, id, lotId);
  await db.delete(dyeLotLines).where(and(eq(dyeLotLines.orgId, orgId), eq(dyeLotLines.dyeLotId, id), eq(dyeLotLines.lotId, lotId)));
  await db.update(lotRolls).set({ dyeLotId: null }).where(and(eq(lotRolls.orgId, orgId), eq(lotRolls.lotId, lotId), eq(lotRolls.dyeLotId, id)));
  await dropUnusedDyeLot(orgId, id);
  const [left] = await db.select({ id: dyeLots.id }).from(dyeLots).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.id, id))).limit(1);
  return { id, deleted: !left };
}

export async function deleteDyeLot(orgId: string, id: string) {
  await lotOf(orgId, id);
  if (await dyeLotStarted(orgId, id)) fail("A batch of this dye lot has started, so it cannot be deleted.");
  await cancelPlanned(orgId, id, null);
  await db.delete(dyeLots).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.id, id)));   // lines go with it; the FK frees the rolls
  return { id };
}

// ── reading ──


/** Batches of these dye lots with their quality and what has been handed back, plus rework still waiting. */
export async function batchesOf(orgId: string, dyeLotIds: string[]) {
  const rows = dyeLotIds.length ? await db.select({ b: processBatches, machine: workCentres.name, maxLoad: workCentres.maxLoad })
    .from(processBatches).innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId))
    .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.dyeLotId, dyeLotIds)))
    .orderBy(asc(processBatches.createdAt), asc(processBatches.seq)) : [];
  const ids = rows.map(r => r.b.id);
  const checks = ids.length ? await db.select().from(loadChecks).where(and(eq(loadChecks.orgId, orgId), inArray(loadChecks.batchId, ids))) : [];
  const delivered = ids.length ? await db.select({ batchId: customerDeliveryLines.batchId, qty: sql<string>`sum(${customerDeliveryLines.releasedQty})` })
    .from(customerDeliveryLines).innerJoin(customerDeliveries, eq(customerDeliveries.id, customerDeliveryLines.deliveryId))
    .where(and(eq(customerDeliveryLines.orgId, orgId), inArray(customerDeliveryLines.batchId, ids), eq(customerDeliveries.status, "Posted")))
    .groupBy(customerDeliveryLines.batchId) : [];
  const waiting = ids.length ? await db.select({
    batchId: reworkLines.originalBatchId, weight: reworkLines.weightReceived,
    planned: sql<string>`coalesce((select sum(pb.planned_qty) from process_batches pb where pb.rework_line_id = rework_lines.id and pb.from_return and pb.status <> 'Cancelled'), 0)`,
  }).from(reworkLines).innerJoin(clientReceipts, eq(clientReceipts.id, reworkLines.receiptId))
    .where(and(eq(reworkLines.orgId, orgId), inArray(reworkLines.originalBatchId, ids), eq(clientReceipts.status, "Posted"))) : [];
  const out = rows.map(({ b, machine, maxLoad }) => ({
    ...b, machine, maxLoad: orNull(maxLoad),
    quality: qualityStatus(checks.filter(c => c.batchId === b.id) as any),
    shadeChecks: checks.filter(c => c.batchId === b.id && c.name === WET_SHADE).map(c => c.note || c.value || c.result),
    delivered: num(delivered.find(d => d.batchId === b.id)?.qty),
  }));
  const waitingFor = (dyeLotId: string) => waiting.filter(w => out.some(b => b.id === w.batchId && b.dyeLotId === dyeLotId))
    .reduce((s, w) => s + Math.max(0, num(w.weight) - num(w.planned)), 0);
  return { batches: out, waitingFor };
}

type BatchRow = Awaited<ReturnType<typeof batchesOf>>["batches"][number];
const asLotBatch = (b: BatchRow): LotBatch =>
  ({ id: b.id, status: b.status, qty: num(b.plannedQty), rerunOfId: b.rerunOfId, fromReturn: b.fromReturn, quality: b.quality, delivered: b.delivered, drained: !!b.drainedAt });

export async function listDyeLots(orgId: string) {
  const lots = await db.select({ d: dyeLots, partyName: parties.name, shade: shades.name, pantone: shades.pantoneCode }).from(dyeLots)
    .innerJoin(parties, eq(parties.id, dyeLots.partyId)).innerJoin(shades, eq(shades.id, dyeLots.shadeId))
    .where(eq(dyeLots.orgId, orgId)).orderBy(desc(dyeLots.createdAt)).limit(1000);
  const ids = lots.map(l => l.d.id);
  const lines = ids.length ? await db.select().from(dyeLotLines).where(and(eq(dyeLotLines.orgId, orgId), inArray(dyeLotLines.dyeLotId, ids))) : [];
  const { batches, waitingFor } = await batchesOf(orgId, ids);
  return lots.map(({ d, partyName, shade, pantone }) => {
    const mine = lines.filter(l => l.dyeLotId === d.id);
    const kg = kg2(mine.reduce((s, l) => s + num(l.kg), 0));
    return {
      id: d.id, dyeLotNo: d.dyeLotNo, partyId: d.partyId, partyName, shadeId: d.shadeId, shade, pantone, processes: d.processes,
      expectedDate: d.expectedDate, labDip: d.labDip, kg, rolls: mine.reduce((s, l) => s + (l.rolls ?? 0), 0), lines: mine.length,
      state: lotState({ kg, batches: batches.filter(b => b.dyeLotId === d.id).map(asLotBatch), reworkWaiting: waitingFor(d.id) }),
    };
  });
}

export async function dyeLotDetail(orgId: string, id: string) {
  const d = await lotOf(orgId, id);
  const [party] = await db.select({ name: parties.name }).from(parties).where(eq(parties.id, d.partyId)).limit(1);
  const [shade] = await db.select().from(shades).where(eq(shades.id, d.shadeId)).limit(1);
  const allocs = await db.select().from(dyeLotLines).where(and(eq(dyeLotLines.orgId, orgId), eq(dyeLotLines.dyeLotId, id))).orderBy(asc(dyeLotLines.createdAt));
  const { batches, waitingFor } = await batchesOf(orgId, [id]);
  const batchIds = batches.map(b => b.id);
  const received = await receivedLines(orgId, allocs.map(a => a.lotId));
  const shares = batchIds.length ? await db.select().from(processBatchLots).where(and(eq(processBatchLots.orgId, orgId), inArray(processBatchLots.batchId, batchIds))) : [];
  const rolls = await db.select({ lotId: lotRolls.lotId, weight: lotRolls.weight, free: noBatch }).from(lotRolls)
    .where(and(eq(lotRolls.orgId, orgId), eq(lotRolls.dyeLotId, id))).orderBy(asc(lotRolls.rollNo));
  const reworkIds = batches.map(b => b.reworkLineId).filter(Boolean) as string[];
  const reworkNos = reworkIds.length ? await db.select({ id: reworkLines.id, no: clientReceipts.receiptNo, gatePass: clientReceipts.clientRef }).from(reworkLines)
    .innerJoin(clientReceipts, eq(clientReceipts.id, reworkLines.receiptId))
    .where(and(eq(reworkLines.orgId, orgId), inArray(reworkLines.id, reworkIds))) : [];

  const rules = await listRoutes(orgId);
  const firstIds = new Set(batches.filter(b => b.status !== "Cancelled" && !b.rerunOfId && !b.fromReturn).map(b => b.id));
  const lines = allocs.map(a => {
    const info = received.find(r => r.lotId === a.lotId)!;
    const used = shares.filter(s => s.lotId === a.lotId && firstIds.has(s.batchId));
    const listed = rolls.filter(r => r.lotId === a.lotId);
    const loose = listed.filter(r => r.free).map(r => num(r.weight));
    return {
      ...info, takenKg: num(a.kg), takenRolls: a.rolls, gateShareKg: orNull(a.gateKg),
      ...(() => {
        const finishes = a.finishes ?? info.finishes ?? [];
        const auto = lineRoute(rules, { processes: d.processes, fabricType: info.fabricType, lycra: info.lycra, greyForm: info.greyWidthForm, reqForm: info.reqWidthForm, finishes, fibresUnknown: info.fibresUnknown });
        const ruleSteps = lineRoute(rules, { processes: d.processes, fabricType: info.fabricType, lycra: info.lycra, greyForm: info.greyWidthForm, reqForm: info.reqWidthForm, finishes: [] }).steps;
        // Draining stores every line's route, so a stored one counts as changed only when it differs from the rules.
        const route = (a.route as Step[] | null) ?? auto.steps;
        const routeEdited = route.join() !== auto.steps.join();
        return { finishes, ruleSteps, route, routeEdited, routeName: routeEdited ? "Changed for this line" : auto.name, routeWarnings: auto.warnings };
      })(),
      unbatchedKg: kg2(num(a.kg) - used.reduce((s, x) => s + num(x.qty), 0)),
      unbatchedRolls: listed.length ? loose.length : a.rolls == null ? null : a.rolls - used.reduce((s, x) => s + (x.rolls ?? 0), 0),
      unbatchedWeights: listed.length ? loose : null,
    };
  });

  const label = new Map<string, string>();
  let n = 0;
  for (const b of batches) if (!b.rerunOfId && !b.fromReturn) label.set(b.id, b.status === "Cancelled" ? "Cancelled batch" : `Batch ${++n}`);
  for (const b of batches) if (!label.has(b.id)) {
    const rw = b.reworkLineId ? reworkNos.find(x => x.id === b.reworkLineId) : null;
    label.set(b.id, rw ? `Rework · ${rw.no ?? ""}${rw.gatePass ? `, gate pass ${rw.gatePass}` : ""}` : `Re-dye of ${label.get(b.rerunOfId ?? "") ?? "a batch"}`);
  }
  const kg = kg2(allocs.reduce((s, a) => s + num(a.kg), 0));
  return {
    id: d.id, dyeLotNo: d.dyeLotNo, partyId: d.partyId, partyName: party?.name ?? "", shadeId: d.shadeId, shade: shade?.name ?? "",
    pantone: shade?.pantoneCode ?? null, colourRef: shade ? colourRef(shade) : null, colour: shade?.colour ?? null, depth: shade?.depth ?? null, light: lightsText(shade?.lightSource, shade?.lightSource2), processes: d.processes, expectedDate: d.expectedDate, labDip: d.labDip, isSample: d.isSample,
    kg, rolls: allocs.reduce((s, a) => s + (a.rolls ?? 0), 0),
    dyed: batches.some(b => !!b.drainedAt),
    started: batches.some(b => b.status === "Running" || b.status === "Done"),
    state: lotState({ kg, batches: batches.map(asLotBatch), reworkWaiting: waitingFor(id) }),
    // Two lines of one material are told apart by our lot number.
    lines: lines.map(l => ({ ...l, label: lines.filter(x => x.itemName === l.itemName).length > 1 ? `${l.itemName} (${l.lotNo ?? ""})` : l.itemName })),
    batches: batches.map(b => ({
      id: b.id, batchNo: b.batchNo, label: label.get(b.id)!, status: b.status, quality: b.quality, qty: num(b.plannedQty), outKg: b.actualOutQty == null ? null : num(b.actualOutQty),
      workCentreId: b.workCentreId, machine: b.machine, maxLoad: b.maxLoad, liquorRatio: orNull(b.liquorRatio),
      drainedAt: b.drainedAt, shadeChecks: b.shadeChecks, additions: (b.additions ?? []) as { qty: number; baseUom: string | null; itemName: string }[], plannedStart: b.plannedStart, operator: b.operator, startedAt: b.startedAt, endedAt: b.endedAt,
      isExtra: !!b.rerunOfId || b.fromReturn, rerunOfId: b.fromReturn ? null : b.rerunOfId,
      formulaId: b.formulaId, formula: b.formulaSnapshot as any,
      shares: shares.filter(s => s.batchId === b.id).map(s => ({ lotId: s.lotId, kg: num(s.qty), rolls: s.rolls })),
    })),
  };
}

// ── batches ──

export type PlanInput = {
  batches?: { workCentreId?: string; plannedStart?: string | null; liquorRatio?: number | string | null; formulaId?: string | null; shares?: { lotId: string; rolls?: number | null; kg?: number | null }[] }[];
};

const ratioOf = (v: unknown) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!(n > 0 && n < 100)) fail("The liquor ratio must be more than zero and under 100.");
  return Math.round(n * 100) / 100;
};

/** Plan machine batches from what the dye lot holds. Planning moves no stock; it holds the quantity. */
export async function planDyeBatches(orgId: string, id: string, input: PlanInput, actorId: string | null) {
  const lot = await dyeLotDetail(orgId, id);
  const reqs = input.batches ?? [];
  if (!Array.isArray(reqs) || !reqs.length) fail("Add at least one batch.");
  if (reqs.length > 50) fail("That is too many batches at once.");
  const open: PlanLine[] = lot.lines.map(l => ({ key: l.lotId, label: l.label, kg: l.unbatchedKg, rolls: l.unbatchedRolls, weights: l.unbatchedWeights }));
  const plan = reqs.map(r => ({ shares: (r.shares ?? []).map(s => ({ key: String(s.lotId), rolls: s.rolls == null ? null : Number(s.rolls), kg: kg2(Number(s.kg)) })) }));
  // Listed lines: a batch's weight is its rolls', taken in roll order, never what the browser says.
  for (const line of open) {
    if (!line.weights) continue;
    let at = 0;
    for (const b of plan) for (const s of b.shares) if (s.key === line.key) {
      const rolls = Math.max(0, Math.floor(s.rolls ?? 0));
      s.kg = kg2(line.weights.slice(at, (at += rolls)).reduce((t, w) => t + w, 0));
    }
  }
  const why = batchPlanError(open, plan);
  if (why) fail(why);

  const wcIds = [...new Set(reqs.map(r => String(r.workCentreId)))];
  if (wcIds.some(x => !isUuid(x))) fail("Choose a machine for every batch.");
  const wcs = new Map((await db.select().from(workCentres).where(and(eq(workCentres.orgId, orgId), inArray(workCentres.id, wcIds)))).map(w => [w.id, w]));
  const ratios = reqs.map((r, i) => {
    const w = wcs.get(String(r.workCentreId)) ?? fail(`Batch ${i + 1}: choose a machine.`);
    if (w.status !== "Active") fail(`Batch ${i + 1}: ${w.name} is inactive.`);
    if (r.plannedStart && !isDay(r.plannedStart)) fail(`Batch ${i + 1}: the planned date must be a real day.`);
    if (r.formulaId && !isUuid(r.formulaId)) fail(`Batch ${i + 1}: that formula is not valid.`);
    return ratioOf(r.liquorRatio) ?? orNull(w.liquorRatio);
  });
  const qtys = plan.map(b => kg2(b.shares.reduce((s, x) => s + x.kg, 0)));
  const chk = checkLoads(kg2(qtys.reduce((s, q) => s + q, 0)),
    reqs.map((r, i) => ({ qty: qtys[i], limits: limitsOf(wcs.get(String(r.workCentreId))!), label: `Batch ${i + 1} (${wcs.get(String(r.workCentreId))!.name})` })));
  if (chk.errors.length) fail(chk.errors[0]);

  const batchNos: string[] = [];
  for (let i = 0; i < reqs.length; i++) batchNos.push(await nextDocNumber(orgId, "ProcessBatch"));
  const now = new Date();
  const made = await db.insert(processBatches).values(reqs.map((r, i) => ({
    orgId, batchNo: batchNos[i], workCentreId: String(r.workCentreId), dyeLotId: id, seq: i + 1,
    liquorRatio: ratios[i] == null ? null : String(ratios[i]), plannedQty: qtys[i].toFixed(6), status: "Planned",
    plannedStart: r.plannedStart || null, ownerPartyId: lot.partyId, createdBy: actorId, createdAt: now, updatedAt: now,
  })) as any).returning({ id: processBatches.id, batchNo: processBatches.batchNo });
  const batchIds = made.map(b => b.id);
  try {
    await db.insert(processBatchLots).values(made.flatMap((b, i) => plan[i].shares.map(s => ({
      orgId, batchId: b.id, lotId: s.key, qty: s.kg.toFixed(6), rolls: s.rolls,
    }))) as any);
    // Listed lines: claim the actual rolls, front of the list first.
    for (const line of lot.lines.filter(l => l.unbatchedWeights)) {
      const free = await db.select({ id: lotRolls.id }).from(lotRolls)
        .where(and(eq(lotRolls.orgId, orgId), eq(lotRolls.lotId, line.lotId), eq(lotRolls.dyeLotId, id), noBatch))
        .orderBy(asc(lotRolls.rollNo));
      let at = 0;
      for (let i = 0; i < made.length; i++) {
        const n = plan[i].shares.find(s => s.key === line.lotId)?.rolls ?? 0;
        if (!n) continue;
        const ids = free.slice(at, (at += n)).map(f => f.id);
        const got = await db.update(lotRolls).set({ batchId: made[i].id }).where(and(eq(lotRolls.orgId, orgId), inArray(lotRolls.id, ids), noBatch)).returning({ id: lotRolls.id });
        if (got.length !== n) fail("The rolls changed while you were planning. Try again.");
      }
    }
    // Two plans saved at once must not both stand: no line may be batched beyond what the lot holds.
    const after = await dyeLotDetail(orgId, id);
    const over = after.lines.find(l => l.unbatchedKg < -KG_TOLERANCE || (l.unbatchedRolls ?? 0) < 0);
    if (over) fail(`${over.itemName} was planned by someone else at the same time. Nothing was planned; try again.`);
  } catch (e) {
    console.error("[dye-lot] planning failed; removing the batches this call created", e);
    try { await db.delete(processBatches).where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, batchIds))); }
    catch (cleanup) { console.error("[dye-lot] COULD NOT remove the batches after a failed plan; delete these:", batchIds, cleanup); }
    throw e;
  }
  const notes: string[] = [];
  for (let i = 0; i < made.length; i++) {
    const formulaId = reqs[i].formulaId;
    if (!formulaId) continue;
    try { await attachFormula(orgId, made[i].id, formulaId); }
    catch (e: any) { notes.push(`${made[i].batchNo}: ${e?.message ?? "the formula could not be added"}`); }
  }
  return { batches: made, notes };
}

/** Change a planned batch's liquor ratio; a formula already on it is worked out again at the new ratio. */
export async function setBatchRatio(orgId: string, batchId: string, ratio: unknown) {
  if (!isUuid(batchId)) fail("Batch not found.");
  const value = ratioOf(ratio);
  const done = await db.update(processBatches).set({ liquorRatio: value == null ? null : String(value), updatedAt: new Date() } as any)
    .where(and(eq(processBatches.orgId, orgId), eq(processBatches.id, batchId), eq(processBatches.status, "Planned")))
    .returning({ formulaId: processBatches.formulaId });
  if (!done.length) fail("Only a planned batch can have its liquor ratio changed.");
  if (done[0].formulaId) await attachFormula(orgId, batchId, done[0].formulaId);
  return { id: batchId };
}

/** The dye lot number typed on a received line at intake takes the whole line. The caller has checked the dye lot. */
export async function takeWholeLine(orgId: string, dyeLotId: string, lotId: string, q: { rolls: number | null; kg: number; gateKg: number | null }) {
  await db.insert(dyeLotLines).values({ orgId, dyeLotId, lotId, rolls: q.rolls, kg: q.kg.toFixed(6), gateKg: q.gateKg == null ? null : q.gateKg.toFixed(6) });
  await db.update(lotRolls).set({ dyeLotId }).where(and(eq(lotRolls.orgId, orgId), eq(lotRolls.lotId, lotId)));
}
