/**
 * Receiving an exporter's gate pass, database half (rules are pure, in receiving.ts).
 *
 * Custody only: a receipt is written by postClientReceipt (owned lots at no cost, nothing posted), and this adds
 * what the gate pass said, the job card and the dye lot. Everything is validated before the first write; the
 * details are written inside that receipt's compensation, so a failure leaves nothing behind.
 */

import { db } from "@/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  apItems, dyeLots, exporterReceivingSettings, lotReceiving, processLimits, receivingSettings, shades,
} from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { postClientReceipt } from "@/lib/dyeing/owned-stock-server";
import { listShades, requireExporter } from "@/lib/dyeing/shades-server";
import {
  DEFAULT_WEIGHT_LIMIT_PCT, PROCESSES, WASTAGE_BASES, dyeLotKey, lineFigures, receivingError, weightDifference,
  type GatePassInput, type GatePassLine, askedProcesses, cleanProcesses } from "@/lib/dyeing/receiving";
import type { ProcessLimit } from "@/lib/dyeing/reach";
import { dyeLotStarted } from "@/lib/dyeing/dye-lot-links";
import { orderLinesById } from "@/lib/dyeing/order-links";
import { openOrderLines } from "@/lib/dyeing/orders-server";
import { takeWholeLine } from "@/lib/dyeing/dye-lot-server";
import { APPROVAL_RULES, ruleOf, startingDip, type GateLine } from "@/lib/dyeing/approval-gate";
import { approvedFabrics, approvedPairs } from "@/lib/dyeing/approval-card-server";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const text = (v: unknown) => String(v ?? "").trim() || null;
const measure = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(Number(v)));

// ── settings ──

export async function receivingSettingsFor(orgId: string) {
  const [[org], rows] = await Promise.all([
    db.select().from(receivingSettings).where(eq(receivingSettings.orgId, orgId)).limit(1),
    db.select().from(processLimits).where(eq(processLimits.orgId, orgId)),
  ]);
  const processes: Record<string, ProcessLimit> = Object.fromEntries(rows.map(r =>
    [r.process, { lossPct: Number(r.lossPct), maxShortenPct: Number(r.maxShortenPct), maxLengthenPct: Number(r.maxLengthenPct) }]));
  return {
    weightLimitPct: org ? Number(org.weightLimitPct) : DEFAULT_WEIGHT_LIMIT_PCT, processes,
    labDipProcesses: org?.labDipProcesses ?? PROCESSES.filter(p => p !== "Wash only"), chemLeadDays: org?.chemLeadDays ?? 2, gsmTolerancePct: org?.gsmTolerancePct == null ? null : Number(org.gsmTolerancePct),
    approvalRule: ruleOf(org?.approvalRule),
  };
}

const percent = (v: unknown, label: string) => {
  const n = v === "" || v === null || v === undefined ? NaN : Number(v);
  if (!(n >= 0 && n < 100)) fail(`${label}: enter a percentage from 0 to under 100.`);
  return n.toFixed(2);
};

/**
 * Admin only (the route checks). Each part is optional: weightLimitPct, one or more processes (a row with all
 * three figures blank removes that process), and one exporter's wastage basis.
 */
export async function saveReceivingSettings(orgId: string, body: any) {
  const limit = body?.weightLimitPct === undefined ? null : percent(body.weightLimitPct, "Weight difference limit");
  const processes = (Array.isArray(body?.processes) ? body.processes : []).map((p: any) => {
    if (!(PROCESSES as readonly string[]).includes(p?.process)) fail("Unknown process.");
    const blank = [p.lossPct, p.maxShortenPct, p.maxLengthenPct].every(v => v === "" || v === null || v === undefined);
    return {
      process: String(p.process),
      values: blank ? null : {
        lossPct: percent(p.lossPct, `${p.process} weight loss`),
        maxShortenPct: percent(p.maxShortenPct, `${p.process} maximum shortening`),
        maxLengthenPct: percent(p.maxLengthenPct, `${p.process} maximum lengthening`),
      },
    };
  });
  let exporter: { partyId: string; wastageBasis: string } | null = null;
  if (body?.wastageBasis !== undefined) {
    if (!(WASTAGE_BASES as readonly string[]).includes(body.wastageBasis)) fail("Choose gate pass weight or received weight.");
    exporter = { partyId: await requireExporter(orgId, body.partyId), wastageBasis: body.wastageBasis };
  }

  const extra: { labDipProcesses?: string[]; chemLeadDays?: number; gsmTolerancePct?: string; approvalRule?: string | null } = {};
  if (body?.gsmTolerancePct !== undefined) extra.gsmTolerancePct = body.gsmTolerancePct === "" || body.gsmTolerancePct === null ? null : percent(body.gsmTolerancePct, "GSM tolerance");
  if (body?.approvalRule !== undefined) {
    if (!APPROVAL_RULES.includes(body.approvalRule)) fail("Choose Off, Warn or Hold.");
    extra.approvalRule = body.approvalRule;
  }
  if (body?.labDipProcesses !== undefined) {
    if (!Array.isArray(body.labDipProcesses) || body.labDipProcesses.some((p: unknown) => !(PROCESSES as readonly string[]).includes(p as string))) fail("Unknown process.");
    extra.labDipProcesses = body.labDipProcesses;
  }
  if (body?.chemLeadDays !== undefined) {
    const n = Number(body.chemLeadDays);
    if (!Number.isInteger(n) || n < 0 || n > 60) fail("Days ahead must be a whole number from 0 to 60.");
    extra.chemLeadDays = n;
  }
  if (limit != null) await db.insert(receivingSettings).values({ orgId, weightLimitPct: limit })
    .onConflictDoUpdate({ target: receivingSettings.orgId, set: { weightLimitPct: limit } });
  if (Object.keys(extra).length) await db.insert(receivingSettings).values({ orgId, ...extra })
    .onConflictDoUpdate({ target: receivingSettings.orgId, set: extra });
  for (const p of processes) {
    if (!p.values) await db.delete(processLimits).where(and(eq(processLimits.orgId, orgId), eq(processLimits.process, p.process)));
    else await db.insert(processLimits).values({ orgId, process: p.process, ...p.values })
      .onConflictDoUpdate({ target: [processLimits.orgId, processLimits.process], set: p.values });
  }
  if (exporter) await db.insert(exporterReceivingSettings).values({ orgId, ...exporter })
    .onConflictDoUpdate({ target: [exporterReceivingSettings.orgId, exporterReceivingSettings.partyId], set: { wastageBasis: exporter.wastageBasis } });
  return receivingSettingsFor(orgId);
}

/** What the receiving screen needs for one exporter. */
export async function receivingOptions(orgId: string, partyId: string | null) {
  const settings = await receivingSettingsFor(orgId);
  if (!isUuid(partyId)) return { ...settings, shades: [], dyeLots: [], orderLines: [], approved: [], wastageBasis: "received" };
  const [list, lots, [basis], orderLines, approved] = await Promise.all([
    listShades(orgId, partyId),
    db.select({ no: dyeLots.dyeLotNo, shadeId: dyeLots.shadeId }).from(dyeLots).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.partyId, partyId))),
    db.select().from(exporterReceivingSettings)
      .where(and(eq(exporterReceivingSettings.orgId, orgId), eq(exporterReceivingSettings.partyId, partyId))).limit(1),
    openOrderLines(orgId, partyId),
    approvedFabrics(orgId, partyId),
  ]);
  return { ...settings, shades: list, dyeLots: lots, orderLines, approved, wastageBasis: basis?.wastageBasis ?? "received" };
}

// ── dye lots ──

async function dyeLotByKey(orgId: string, key: string) {
  const [row] = await db.select().from(dyeLots).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.noKey, key))).limit(1);
  return row ?? null;
}

const mismatch = (no: string) => `Dye lot ${no} already belongs to another customer or colour. One dye lot is one customer and one colour.`;

/** The dye lot with this number, created if new. `made` collects ids this call created, for compensation. */
async function dyeLotFor(orgId: string, partyId: string, shadeId: string, no: string, actorId: string | null, made: string[]) {
  const key = dyeLotKey(no)!;
  const [row] = await db.insert(dyeLots).values({ orgId, partyId, shadeId, dyeLotNo: no, noKey: key, createdBy: actorId }).onConflictDoNothing().returning();
  if (row) { made.push(row.id); return row.id; }
  const found = await dyeLotByKey(orgId, key);
  if (!found || found.partyId !== partyId || found.shadeId !== shadeId) fail(mismatch(no));
  return found!.id;
}

// ── receiving ──

export async function receiveGatePass(orgId: string, input: GatePassInput, actorId: string | null) {
  const settings = await receivingSettingsFor(orgId);
  const why = receivingError(input, settings.weightLimitPct);
  if (why) fail(why);
  const partyId = await requireExporter(orgId, input.partyId);
  const lines = input.lines!;

  const itemIds = [...new Set(lines.map(l => String(l.itemId)))];
  if (itemIds.some(i => !isUuid(i))) fail("One of the materials was not found.");
  const items = new Map((await db.select().from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, itemIds)))).map(i => [i.id, i]));
  const shadeById = new Map((await listShades(orgId, partyId)).map(s => [s.id, s]));
  const orderLineIds = [...new Set(lines.map(l => text(l.orderLineId)).filter(Boolean))] as string[];
  if (orderLineIds.some(x => !isUuid(x))) fail("One of the order lines was not found.");
  const orderLines = await orderLinesById(orgId, orderLineIds);
  const newLots = new Map<string, string>();   // dye lot key -> shade, for numbers not yet on file
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], n = `Line ${i + 1}`;
    const item = items.get(String(l.itemId));
    if (!item?.customerMaterial) fail(`${n}: choose the fabric or trim.`);
    if (item!.status === "Inactive") fail(`${n}: ${item!.name} is switched off.`);
    if (String(item!.baseUom ?? "").toLowerCase() !== "kg") fail(`${n}: ${item!.name} is kept in ${item!.baseUom ?? "no unit"}, and receiving records kilograms.`);
    if (!shadeById.has(String(l.shadeId))) fail(`${n}: that colour does not belong to this customer.`);
    if (text(l.orderLineId)) {
      const o = orderLines.get(text(l.orderLineId)!);
      if (!o || o.partyId !== partyId) fail(`${n}: that order line does not belong to this customer.`);
      if (o!.status !== "Open") fail(`${n}: order ${o!.orderNo} is ${o!.status.toLowerCase()}. Reopen it, or receive the goods without an order.`);
      if (o!.itemId !== l.itemId || o!.shadeId !== l.shadeId) fail(`${n}: the material or colour is not the one on order ${o!.orderNo}.`);
    }
    const no = text(l.dyeLotNo);
    if (!no) continue;
    const key = dyeLotKey(no)!;
    const found = await dyeLotByKey(orgId, key);
    const shade = found ? found.shadeId : newLots.get(key);
    if ((found && found.partyId !== partyId) || (shade && shade !== l.shadeId)) fail(`${n}: ${mismatch(no)}`);
    if (found && await dyeLotStarted(orgId, found.id)) fail(`${n}: dyeing has started on dye lot ${no}, so nothing more can be added to it.`);
    newLots.set(key, String(l.shadeId));
  }

  const isTrim = (l: GatePassLine) => (items.get(String(l.itemId))!.materialSpec as { type?: string } | null)?.type === "trim";
  // The approval is looked up here, never taken from the form.
  const approved = await approvedPairs(orgId, lines.map(l => String(l.shadeId)));
  const gateOf = (l: GatePassLine): GateLine => ({
    approved: approved.has(`${l.shadeId}|${l.itemId}`), fabricCheck: text(l.fabricCheck), tested: false,
    orderDip: orderLines.get(String(l.orderLineId))?.labDip ?? null, processes: cleanProcesses(l.processes),
  });
  const made: string[] = [];
  try {
    return await postClientReceipt(orgId, {
      partyId, receivedDate: input.receivedDate, clientRef: String(input.gatePassNo).trim(), note: input.note, locationId: input.locationId,
      lines: lines.map(l => {
        const f = lineFigures(l);
        return {
          itemId: l.itemId, sourceLotNo: l.sourceLotNo, qty: f.weightReceived, packageCount: f.rollsReceived,
          rolls: f.method === "rolls" ? l.rolls : "", descriptor: l.descriptor, altQty: l.altQty, altUom: l.altUom,
          shade: shadeById.get(String(l.shadeId))!.name, wash: l.wash, promisedDate: l.expectedDate || input.expectedDate,
        };
      }),
    }, actorId, {
      header: {
        gatePassDate: input.gatePassDate, receivedTime: text(input.receivedTime), expectedDate: text(input.expectedDate),
        vehicle: text(input.vehicle), driver: text(input.driver),
      },
      afterLots: async (lotIds, receiptId) => {
        const rows: (typeof lotReceiving.$inferInsert)[] = [];
        const takes: { dyeLotId: string; lotId: string; rolls: number; kg: number; gateKg: number; processes: string[] | null; expected: string | null; gate: GateLine }[] = [];
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i], f = lineFigures(l), trim = isTrim(l), diff = weightDifference(l, settings.weightLimitPct);
          const no = text(l.dyeLotNo);
          const reqWidth = trim ? null : measure(l.reqWidth), greyWidth = trim ? null : measure(l.greyWidth);
          if (no) takes.push({
            dyeLotId: await dyeLotFor(orgId, partyId, String(l.shadeId), no, actorId, made), lotId: lotIds[i],
            rolls: f.rollsReceived, kg: f.weightReceived, gateKg: f.weightGate, processes: cleanProcesses(l.processes), expected: text(l.expectedDate || input.expectedDate),
            gate: gateOf(l),
          });
          rows.push({
            orgId, lotId: lotIds[i], receiptId, orderLineId: text(l.orderLineId), shadeId: String(l.shadeId),
            processes: cleanProcesses(l.processes), finishes: l.finishes?.length ? [...new Set(l.finishes)] : null,
            pdoNo: text(l.pdoNo), styleNo: text(l.styleNo), exporterRef: text(l.exporterRef),
            reqGsm: trim ? null : measure(l.reqGsm), reqWidth, reqWidthForm: reqWidth ? l.reqWidthForm || "open" : null,
            greyGsm: trim ? null : measure(l.greyGsm), greyWidth, greyWidthForm: greyWidth ? l.greyWidthForm || "open" : null,
            rollsGate: f.rollsGate, weightGate: f.weightGate.toFixed(6), method: f.method,
            rollsReceived: f.rollsReceived, weightReceived: f.weightReceived.toFixed(6),
            diffReason: diff?.flagged ? l.diffReason : null, diffNote: diff?.flagged ? text(l.diffNote) : null,
            fabricCheck: text(l.fabricCheck), fabricCheckNote: l.fabricCheck === "no" ? text(l.fabricCheckNote) : null,
          });
        }
        await db.insert(lotReceiving).values(rows);
        // The order may have been closed or changed since it was checked: then this receipt is undone, not left on it.
        const still = await orderLinesById(orgId, orderLineIds);
        for (const [id, was] of orderLines) {
          const now = still.get(id);
          if (now?.status !== "Open" || now.itemId !== was.itemId || now.shadeId !== was.shadeId) fail(`Order ${was.orderNo} was changed while you were receiving. Nothing was recorded; try again.`);
        }
        for (const t of takes) {
          await takeWholeLine(orgId, t.dyeLotId, t.lotId, t);
          await db.update(dyeLots).set({
            expectedDate: sql`least(${dyeLots.expectedDate}, ${t.expected}::date)`,
          }).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.id, t.dyeLotId)));
        }
        // A dye lot with no process yet takes what these lines asked for; one already set is the planner's.
        for (const id of new Set(takes.map(t => t.dyeLotId))) {
          const asked = askedProcesses(takes.filter(t => t.dyeLotId === id).map(t => t.processes));
          if (asked) await db.update(dyeLots).set({ processes: asked }).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.id, id), sql`${dyeLots.processes} is null`));
          const gates = takes.filter(t => t.dyeLotId === id).map(t => t.gate);
          // An approval speaks for a dye lot made here. One that already had lines may hold goods it does not cover.
          const dip = startingDip(gates, settings.approvalRule, settings.labDipProcesses, made.includes(id));
          if (dip) await db.update(dyeLots).set({ labDip: dip, labDipApprovedOn: null }).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.id, id), dip === "pending" ? undefined : sql`${dyeLots.labDip} is null`));
        }
      },
    });
  } catch (e) {
    if (made.length) await db.delete(dyeLots).where(and(eq(dyeLots.orgId, orgId), inArray(dyeLots.id, made)));
    throw e;
  }
}
