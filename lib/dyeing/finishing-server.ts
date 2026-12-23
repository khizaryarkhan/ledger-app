/**
 * In-process controls, database half: the wet shade check, draining the bath, route steps per line, and top-ups.
 * Chemicals are used up when the bath is drained; finished rolls and kg are recorded per line at its last step, and
 * when every line has them the batch is finished through the ordinary completeLoad. Nothing here imports the ledger:
 * the caller (the route) books the chemicals.
 */

import { db } from "@/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { apItems, batchSteps, dyeLotLines, inventoryLots, loadChecks, lotReceiving, processBatches, processBatchLots, receivingSettings } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { qualityStatus } from "@/lib/dyeing/loss";
import { completeLoad } from "@/lib/dyeing/tracking-server";
import { dyeLotDetail } from "@/lib/dyeing/dye-lot-server";
import { dyeSettings } from "@/lib/dyeing/preflight-server";
import { requiresLabDip } from "@/lib/dyeing/preflight";
import { STEPS, STEP_LABELS, type Step } from "@/lib/dyeing/routes";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const num = (v: unknown) => Number(v ?? 0);
const text = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n) || null;

export const WET_SHADE = "Wet shade";
export const SETTING_KEYS = ["temp", "speed", "overfeed", "width", "compaction"] as const;
export const MEASURE_KEYS = ["gsm", "width"] as const;

export type Addition = { itemId: string; itemName: string; qty: number; baseUom: string | null; note: string | null; at: string };

async function batchOf(orgId: string, batchId: string) {
  if (!isUuid(batchId)) fail("Batch not found.");
  const [b] = await db.select().from(processBatches).where(and(eq(processBatches.orgId, orgId), eq(processBatches.id, batchId))).limit(1);
  if (!b) return fail("Batch not found.");
  if (!b.dyeLotId) return fail("This batch is not part of a dye lot. Finish it on Machine batches.");
  return b as typeof b & { dyeLotId: string };
}

const numbers = (v: unknown, keys: readonly string[]) => {
  const out: Record<string, number> = {};
  for (const k of keys) {
    const raw = (v as Record<string, unknown> | null)?.[k];
    if (raw === undefined || raw === null || raw === "") continue;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100000) fail(`Enter a number for ${k}.`);
    out[k] = Math.round(n * 100) / 100;
  }
  return out;
};

/** The settings of the last run that passed, for the same fabric, form and required GSM. The same machine first. */
async function lastSettings(orgId: string, step: string, itemId: string, reqForm: string | null, reqGsm: number | null, machineId: string) {
  if (reqGsm == null) return null;
  const rows = await db.select({ settings: batchSteps.settings, batchId: batchSteps.batchId, machine: processBatches.workCentreId, at: batchSteps.doneAt })
    .from(batchSteps)
    .innerJoin(processBatches, eq(processBatches.id, batchSteps.batchId))
    .innerJoin(inventoryLots, eq(inventoryLots.id, batchSteps.lotId))
    .innerJoin(lotReceiving, eq(lotReceiving.lotId, batchSteps.lotId))
    .where(and(eq(batchSteps.orgId, orgId), eq(batchSteps.step, step), eq(inventoryLots.itemId, itemId), eq(processBatches.status, "Done"),
      sql`${lotReceiving.reqGsm} = ${reqGsm}`, reqForm ? eq(lotReceiving.reqWidthForm, reqForm) : sql`${lotReceiving.reqWidthForm} is null`,
      sql`${batchSteps.settings} <> '{}'::jsonb`))
    .orderBy(desc(batchSteps.doneAt)).limit(30);
  if (!rows.length) return null;
  const checks = await db.select().from(loadChecks).where(and(eq(loadChecks.orgId, orgId), inArray(loadChecks.batchId, rows.map(r => r.batchId))));
  const passed = rows.filter(r => !["Failed", "Hold"].includes(qualityStatus(checks.filter(c => c.batchId === r.batchId) as any)));
  return ((passed.find(r => r.machine === machineId) ?? passed[0])?.settings ?? null) as Record<string, number> | null;
}

/** Everything the finishing panel shows for one batch. No money. */
export async function finishingState(orgId: string, batchId: string) {
  const b = await batchOf(orgId, batchId);
  const lot = await dyeLotDetail(orgId, b.dyeLotId);
  const [shares, done, checks, settings, [tol]] = await Promise.all([
    db.select().from(processBatchLots).where(and(eq(processBatchLots.orgId, orgId), eq(processBatchLots.batchId, batchId))),
    db.select().from(batchSteps).where(and(eq(batchSteps.orgId, orgId), eq(batchSteps.batchId, batchId))),
    db.select().from(loadChecks).where(and(eq(loadChecks.orgId, orgId), eq(loadChecks.batchId, batchId))).orderBy(asc(loadChecks.checkedAt)),
    dyeSettings(orgId),
    db.select({ pct: receivingSettings.gsmTolerancePct }).from(receivingSettings).where(eq(receivingSettings.orgId, orgId)).limit(1),
  ]);
  const shade = checks.filter(c => c.name === WET_SHADE);
  const last = shade[shade.length - 1];
  const lines = await Promise.all(shares.map(async s => {
    const line = lot.lines.find(l => l.lotId === s.lotId)!;
    const route = line.route as Step[];
    const at = route.indexOf("dye");
    const mine = done.filter(d => d.lotId === s.lotId);
    const after = route.slice(at + 1);
    const view = async (step: Step) => {
      const row = mine.find(d => d.step === step);
      return {
        step, label: STEP_LABELS[step], done: !!row, operator: row?.operator ?? null, doneAt: row?.doneAt ?? null,
        settings: (row?.settings ?? null) as Record<string, number> | null, measures: (row?.measures ?? null) as Record<string, number> | null,
        previous: row || (step !== "stenter" && step !== "compact") ? null : await lastSettings(orgId, step, line.itemId, line.reqWidthForm, line.reqGsm, b.workCentreId),
      };
    };
    return {
      lotId: s.lotId, label: line.label, inKg: num(s.qty), rolls: s.rolls, reqGsm: line.reqGsm, reqWidth: line.reqWidth,
      outKg: s.outQty == null ? null : num(s.outQty), outRolls: s.outRolls,
      before: await Promise.all(route.slice(0, at).map(view)),
      // A route that ends at the bath still needs its finished weight, taken after drying.
      after: await Promise.all((after.length ? after : (["dry"] as Step[])).map(view)),
    };
  }));
  return {
    batchId, batchNo: b.batchNo, dyeLotNo: lot.dyeLotNo, status: b.status, drainedAt: b.drainedAt,
    needsShade: requiresLabDip(lot.processes, settings.labDipProcesses),
    shade: shade.map(c => ({ result: c.result, note: c.note ?? c.value, at: c.checkedAt })),
    matched: last?.result === "Pass",
    additions: (b.additions ?? []) as Addition[], overrideReason: b.drainOverrideReason,
    gsmTolerancePct: tol?.pct == null ? null : num(tol.pct),
    lines,
  };
}

export async function recordShade(orgId: string, batchId: string, input: { result?: unknown; note?: unknown }, actorId: string | null) {
  const b = await batchOf(orgId, batchId);
  if (b.status !== "Running" || b.drainedAt) fail("The shade is checked while the batch is in the bath.");
  const kind = String(input.result);
  const map: Record<string, string> = { match: "Pass", topup: "Fail", hold: "Hold", reject: "Fail" };
  if (!map[kind]) fail("Choose Match, Top-up, Hold or Reject.");
  const value = kind === "topup" ? "Top-up" : kind === "reject" ? "Rejected" : kind === "match" ? "Match" : "Hold";
  await db.insert(loadChecks).values({ orgId, batchId, name: WET_SHADE, result: map[kind], value, note: text(input.note, 255), checkedBy: actorId });
}

/** A chemical added at the bath. Own stock only; it is used up with the formula when the bath is drained. */
export async function addTopUp(orgId: string, batchId: string, input: { itemId?: unknown; qty?: unknown; note?: unknown }) {
  const b = await batchOf(orgId, batchId);
  if (b.consumedAt || b.drainedAt) fail("The bath has been drained, so nothing more can be added.");
  if (b.status !== "Running") fail("Chemicals are added while the batch is running.");
  const qty = Math.round(Number(input.qty) * 1e6) / 1e6;
  if (!(qty > 0 && qty < 1e6)) fail("Enter the quantity added.");
  if (!isUuid(input.itemId)) fail("Choose what was added.");
  const [item] = await db.select().from(apItems).where(and(eq(apItems.orgId, orgId), eq(apItems.id, input.itemId as string))).limit(1);
  if (!item || item.customerMaterial || !["RawMaterial", "StockItem", "WorkInProgress", "FinishedProduct"].includes(String(item.productType))) {
    fail("Choose a stocked item of our own: a customer's goods are never an ingredient.");
  }
  const add: Addition = { itemId: item!.id, itemName: item!.name, qty, baseUom: item!.baseUom ?? null, note: text(input.note, 120), at: new Date().toISOString() };
  const done = await db.update(processBatches).set({ additions: sql`coalesce(${processBatches.additions}, '[]'::jsonb) || ${JSON.stringify([add])}::jsonb`, updatedAt: new Date() } as any)
    .where(and(eq(processBatches.orgId, orgId), eq(processBatches.id, batchId), eq(processBatches.status, "Running"), sql`${processBatches.drainedAt} is null`))
    .returning({ id: processBatches.id });
  if (!done.length) fail("That batch changed while you were adding. Reload it.");
}

/** The bath is emptied. For a process that needs a dip, the last wet shade check must be a Match, unless an admin says why not. */
export async function drain(orgId: string, batchId: string, isAdmin: boolean, overrideReason: unknown) {
  const state = await finishingState(orgId, batchId);
  if (state.status !== "Running") fail(state.status === "Planned" ? "Start the batch first." : "This batch is not running.");
  if (state.drainedAt) fail("The bath has already been drained.");
  let reason: string | null = null;
  if (state.needsShade && !state.matched) {
    reason = text(overrideReason, 255);
    if (!isAdmin) fail("The wet shade has not been passed. Record a Match first, or ask a supervisor.");
    if (!reason) fail("The wet shade has not been passed. Give a reason to drain anyway.");
  }
  // The route each line was on is kept, so a later change to the rules cannot move the finishing steps.
  const state2 = await dyeLotDetail(orgId, (await batchOf(orgId, batchId)).dyeLotId);
  for (const l of state.lines) {
    const route = state2.lines.find(x => x.lotId === l.lotId)?.route;
    if (route) await db.update(dyeLotLines).set({ route }).where(and(eq(dyeLotLines.orgId, orgId), eq(dyeLotLines.dyeLotId, state2.id), eq(dyeLotLines.lotId, l.lotId)));
  }
  const done = await db.update(processBatches).set({ drainedAt: new Date(), drainOverrideReason: reason, updatedAt: new Date() } as any)
    .where(and(eq(processBatches.orgId, orgId), eq(processBatches.id, batchId), eq(processBatches.status, "Running"), sql`${processBatches.drainedAt} is null`))
    .returning({ id: processBatches.id });
  if (!done.length) fail("That batch was drained by someone else.");
}

export type StepInput = { lotId?: unknown; step?: unknown; operator?: unknown; settings?: unknown; measures?: unknown; outKg?: unknown; outRolls?: unknown };

/**
 * One line has been through one step. The last step of a line takes its finished rolls and kg; when every line has
 * them the batch is finished. Returns the completion result then, else null.
 */
export async function recordStep(orgId: string, batchId: string, input: StepInput, actorId: string | null) {
  const state = await finishingState(orgId, batchId);
  const line = state.lines.find(l => l.lotId === input.lotId) ?? fail("That line is not in this batch.");
  const step = String(input.step) as Step;
  if (!(STEPS as readonly string[]).includes(step)) fail("Unknown step.");
  const before = line.before.find(s => s.step === step);
  const after = line.after.find(s => s.step === step);
  if (!before && !after) fail(`${line.label} does not go through that step.`);
  const redo = !!after?.done && state.status === "Running" && line.after[line.after.length - 1].step === step;
  if ((before ?? after)!.done && !redo) fail("That step is already recorded.");
  if (after && !redo) {
    if (!state.drainedAt) fail("Drain the bath before the finishing steps.");
    if (line.after.find(s => !s.done)?.step !== step) fail("Do the steps of this line in order.");
  }
  if (state.status === "Done" || state.status === "Cancelled") fail("This batch is closed.");
  const isLast = !!after && line.after[line.after.length - 1].step === step;
  let outKg: number | null = null, outRolls: number | null = null;
  if (isLast) {
    outKg = Math.round(Number(input.outKg) * 100) / 100;
    if (!(outKg > 0)) fail("This is the last step: enter the finished weight in kg.");
    if (outKg > line.inKg * 3) fail("That is far more than went in. Check the weight.");
    outRolls = input.outRolls === "" || input.outRolls == null ? null : Number(input.outRolls);
    if (outRolls != null && !(Number.isInteger(outRolls) && outRolls > 0 && outRolls < 10000)) fail("Enter whole finished rolls.");
  }
  const inserted = await db.insert(batchSteps).values({
    orgId, batchId, lotId: line.lotId, step, operator: text(input.operator, 128), doneBy: actorId,
    settings: numbers(input.settings, SETTING_KEYS), measures: numbers(input.measures, MEASURE_KEYS),
  }).onConflictDoNothing().returning({ id: batchSteps.id });
  if (!inserted.length && !redo) fail("That step was just recorded by someone else.");
  if (!isLast) return null;
  await db.update(processBatchLots).set({ outQty: outKg!.toFixed(6), outRolls }).where(and(eq(processBatchLots.orgId, orgId), eq(processBatchLots.batchId, batchId), eq(processBatchLots.lotId, line.lotId)));

  const shares = await db.select().from(processBatchLots).where(and(eq(processBatchLots.orgId, orgId), eq(processBatchLots.batchId, batchId)));
  if (shares.some(s => s.outQty == null)) return null;
  return completeLoad(orgId, batchId, {
    inQty: shares.reduce((t, s) => t + num(s.qty), 0), outQty: shares.reduce((t, s) => t + num(s.outQty), 0), operator: input.operator,
  });
}

/** Own stocked items a top-up may name. Names and units only. */
export async function topUpItems(orgId: string) {
  return db.select({ id: apItems.id, name: apItems.name, baseUom: apItems.baseUom }).from(apItems)
    .where(and(eq(apItems.orgId, orgId), eq(apItems.customerMaterial, false), sql`${apItems.productType} in ('RawMaterial','StockItem')`, sql`coalesce(${apItems.status}, 'Active') <> 'Inactive'`))
    .orderBy(asc(apItems.name)).limit(500);
}
