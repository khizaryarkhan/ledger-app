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
  apItems, dyeLots, exporterReceivingSettings, lotReceiving, processBatches, processBatchLots, processLimits,
  receivingSettings, shades, inventoryLots,
} from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { postClientReceipt } from "@/lib/dyeing/owned-stock-server";
import { cardsByLot, setJobCard } from "@/lib/dyeing/job-cards-server";
import { listShades, requireExporter } from "@/lib/dyeing/shades-server";
import {
  DEFAULT_WEIGHT_LIMIT_PCT, PROCESSES, WASTAGE_BASES, dyeLotKey, lineFigures, receivingError, weightDifference,
  type GatePassInput, type GatePassLine,
} from "@/lib/dyeing/receiving";
import type { ProcessLimit } from "@/lib/dyeing/reach";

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
  return { weightLimitPct: org ? Number(org.weightLimitPct) : DEFAULT_WEIGHT_LIMIT_PCT, processes };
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

  if (limit != null) await db.insert(receivingSettings).values({ orgId, weightLimitPct: limit })
    .onConflictDoUpdate({ target: receivingSettings.orgId, set: { weightLimitPct: limit } });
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
  if (!isUuid(partyId)) return { ...settings, shades: [], dyeLots: [], wastageBasis: "received" };
  const [list, lots, [basis]] = await Promise.all([
    listShades(orgId, partyId),
    db.select({ no: dyeLots.dyeLotNo, shadeId: dyeLots.shadeId }).from(dyeLots).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.partyId, partyId))),
    db.select().from(exporterReceivingSettings)
      .where(and(eq(exporterReceivingSettings.orgId, orgId), eq(exporterReceivingSettings.partyId, partyId))).limit(1),
  ]);
  return { ...settings, shades: list, dyeLots: lots, wastageBasis: basis?.wastageBasis ?? "received" };
}

// ── dye lots ──

async function dyeLotByKey(orgId: string, key: string) {
  const [row] = await db.select().from(dyeLots).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.noKey, key))).limit(1);
  return row ?? null;
}

const mismatch = (no: string) => `Dye lot ${no} already belongs to another exporter or shade. One dye lot is one exporter and one shade.`;

/** The dye lot with this number, created if new. `made` collects ids this call created, for compensation. */
async function dyeLotFor(orgId: string, partyId: string, shadeId: string, no: string, actorId: string | null, made: string[]) {
  const key = dyeLotKey(no)!;
  const [row] = await db.insert(dyeLots).values({ orgId, partyId, shadeId, dyeLotNo: no, noKey: key, createdBy: actorId }).onConflictDoNothing().returning();
  if (row) { made.push(row.id); return row.id; }
  const found = await dyeLotByKey(orgId, key);
  if (!found || found.partyId !== partyId || found.shadeId !== shadeId) fail(mismatch(no));
  return found!.id;
}

/** A dye lot no line uses any more is removed, so a mistyped number can be given again. */
export async function dropUnusedDyeLot(orgId: string, dyeLotId: string) {
  await db.delete(dyeLots).where(and(eq(dyeLots.orgId, orgId), eq(dyeLots.id, dyeLotId),
    sql`not exists (select 1 from lot_receiving lr where lr.dye_lot_id = ${dyeLotId})`));
}

/** A batch that has started, on any lot of this dye lot. */
async function batchStarted(orgId: string, dyeLotId: string) {
  const [row] = await db.select({ id: processBatches.id }).from(lotReceiving)
    .innerJoin(processBatchLots, eq(processBatchLots.lotId, lotReceiving.lotId))
    .innerJoin(processBatches, eq(processBatches.id, processBatchLots.batchId))
    .where(and(eq(lotReceiving.orgId, orgId), eq(lotReceiving.dyeLotId, dyeLotId), inArray(processBatches.status, ["Running", "Done"]))).limit(1);
  return !!row;
}

/** Pick, create, change or clear the dye lot of one received lot. */
export async function setLotDyeLot(orgId: string, lotId: string, body: any, actorId: string | null) {
  if (!isUuid(lotId)) fail("Lot not found.");
  const [lot] = await db.select({ id: inventoryLots.id, owner: inventoryLots.ownerPartyId }).from(inventoryLots)
    .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.id, lotId))).limit(1);
  if (!lot?.owner) fail("That lot of a customer's goods was not found.");
  const [row] = await db.select().from(lotReceiving).where(and(eq(lotReceiving.orgId, orgId), eq(lotReceiving.lotId, lotId))).limit(1);
  const no = text(body?.dyeLotNo);
  if ((no?.length ?? 0) > 40) fail("Keep the dye lot under 40 characters.");

  let shadeId = row?.shadeId ?? null;
  if (!shadeId && isUuid(body?.shadeId)) {
    const [s] = await db.select().from(shades).where(and(eq(shades.orgId, orgId), eq(shades.id, body.shadeId), eq(shades.partyId, lot!.owner!))).limit(1);
    if (!s) fail("That shade does not belong to this exporter.");
    shadeId = s!.id;
  }
  if (no && !shadeId) fail("Choose the shade first: a dye lot is one exporter and one shade.");

  const current = row?.dyeLotId ?? null;
  const existing = no ? await dyeLotByKey(orgId, dyeLotKey(no)!) : null;
  if (existing && (existing.partyId !== lot!.owner || existing.shadeId !== shadeId)) fail(mismatch(no!));
  const unchanged = no ? !!existing && existing.id === current : !current;
  if (!unchanged && current && await batchStarted(orgId, current)) {
    fail("A machine batch has already started on this dye lot, so the line cannot move to another.");
  }
  const made: string[] = [];
  const dyeLotId = no ? await dyeLotFor(orgId, lot!.owner!, shadeId!, no, actorId, made) : null;
  await db.insert(lotReceiving).values({ orgId, lotId, shadeId, dyeLotId })
    .onConflictDoUpdate({ target: lotReceiving.lotId, set: { shadeId, dyeLotId } });
  if (current && current !== dyeLotId) await dropUnusedDyeLot(orgId, current);
  if (!row?.shadeId && shadeId) {
    const [s] = await db.select({ name: shades.name }).from(shades).where(eq(shades.id, shadeId)).limit(1);
    const card = (await cardsByLot(orgId, [lotId])).get(lotId);
    await setJobCard(orgId, lotId, { ...card, shade: s?.name }, actorId);
  }
  return { lotId, dyeLotId };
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
  const newLots = new Map<string, string>();   // dye lot key -> shade, for numbers not yet on file
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], n = `Line ${i + 1}`;
    const item = items.get(String(l.itemId));
    if (!item?.customerMaterial) fail(`${n}: choose a customer material.`);
    if (item!.status === "Inactive") fail(`${n}: ${item!.name} is switched off.`);
    if (String(item!.baseUom ?? "").toLowerCase() !== "kg") fail(`${n}: ${item!.name} is kept in ${item!.baseUom ?? "no unit"}, and receiving records kilograms.`);
    if (!shadeById.has(String(l.shadeId))) fail(`${n}: that shade does not belong to this exporter.`);
    const no = text(l.dyeLotNo);
    if (!no) continue;
    const key = dyeLotKey(no)!;
    const found = await dyeLotByKey(orgId, key);
    const shade = found ? found.shadeId : newLots.get(key);
    if ((found && found.partyId !== partyId) || (shade && shade !== l.shadeId)) fail(`${n}: ${mismatch(no)}`);
    newLots.set(key, String(l.shadeId));
  }

  const isTrim = (l: GatePassLine) => (items.get(String(l.itemId))!.materialSpec as { type?: string } | null)?.type === "trim";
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
        for (let i = 0; i < lines.length; i++) {
          const l = lines[i], f = lineFigures(l), trim = isTrim(l), diff = weightDifference(l, settings.weightLimitPct);
          const no = text(l.dyeLotNo);
          const reqWidth = trim ? null : measure(l.reqWidth), greyWidth = trim ? null : measure(l.greyWidth);
          rows.push({
            orgId, lotId: lotIds[i], receiptId, shadeId: String(l.shadeId),
            dyeLotId: no ? await dyeLotFor(orgId, partyId, String(l.shadeId), no, actorId, made) : null,
            process: text(l.process), finishes: l.finishes?.length ? [...new Set(l.finishes)] : null,
            pdoNo: text(l.pdoNo), styleNo: text(l.styleNo), exporterRef: text(l.exporterRef),
            reqGsm: trim ? null : measure(l.reqGsm), reqWidth, reqWidthForm: reqWidth ? l.reqWidthForm || "open" : null,
            greyGsm: trim ? null : measure(l.greyGsm), greyWidth, greyWidthForm: greyWidth ? l.greyWidthForm || "open" : null,
            rollsGate: f.rollsGate, weightGate: f.weightGate.toFixed(6), method: f.method,
            rollsReceived: f.rollsReceived, weightReceived: f.weightReceived.toFixed(6),
            diffReason: diff?.flagged ? l.diffReason : null, diffNote: diff?.flagged ? text(l.diffNote) : null,
          });
        }
        await db.insert(lotReceiving).values(rows);
      },
    });
  } catch (e) {
    if (made.length) await db.delete(dyeLots).where(and(eq(dyeLots.orgId, orgId), inArray(dyeLots.id, made)));
    throw e;
  }
}
