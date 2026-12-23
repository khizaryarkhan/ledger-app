/**
 * What a load cost to run: the database half (rules are pure, in service-cost.ts).
 *
 * The cost is labour + overhead for the hours the machine ran, at the work centre's own hourly rates, plus the utilities used at the
 * organisation's per-unit rates. It is stored on the load when the load is finished (`service_cost`, with how it was worked out in
 * `service_cost_detail`), and can be recalculated at any time because NOTHING POSTS from it: a recalculation uses the rates as they are now.
 * Finishing a load never fails because of it (`costOnFinish` never throws).
 */

import { db } from "@/db";
import { and, eq } from "drizzle-orm";
import { processBatches, utilityRates, workCentres } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { hoursBetween } from "@/lib/dyeing/reports";
import {
  UTILITY_KINDS, cleanUsage, computeServiceCost, defaultUnit, isUtilityKind, resolveHours, utilityLabel,
  type ServiceCost, type Usage, type UtilityRate,
} from "@/lib/dyeing/service-cost";

const num = (v: unknown) => Number(v ?? 0);
const fail = (m: string): never => { throw new LedgerValidationError(m); };
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/* ───────────────────────────── utility rates ───────────────────────────── */

export async function listUtilityRates(orgId: string) {
  const rows = await db.select().from(utilityRates).where(eq(utilityRates.orgId, orgId));
  const by = new Map(rows.map(r => [r.kind, r]));
  // Every kind is listed, set or not, so the screen can show what is still missing.
  return UTILITY_KINDS.map(k => ({ kind: k.kind, label: k.label, unit: by.get(k.kind)?.unit ?? k.unit, rate: by.has(k.kind) ? num(by.get(k.kind)!.rate) : null }));
}

/** Set one utility's rate per unit (null removes it). Admin-only at the route. */
export async function setUtilityRate(orgId: string, kind: unknown, unit: unknown, rate: number | null) {
  if (!isUtilityKind(kind)) fail("Choose power, steam, water, effluent or other.");
  const k = kind as string;
  if (rate == null) { await db.delete(utilityRates).where(and(eq(utilityRates.orgId, orgId), eq(utilityRates.kind, k))); return { kind: k, rate: null }; }
  if (!Number.isFinite(rate) || rate < 0) fail("The rate must be a number, zero or more.");
  if (rate > 1e9) fail("That rate is too large.");
  const u = String(unit ?? "").trim().slice(0, 16) || defaultUnit(k);
  const value = rate.toFixed(6);
  const upd = await db.update(utilityRates).set({ unit: u, rate: value, updatedAt: new Date() }).where(and(eq(utilityRates.orgId, orgId), eq(utilityRates.kind, k))).returning({ id: utilityRates.id });
  if (!upd.length) {
    // The unique index (org, kind) decides a race: whoever lost updates instead.
    try { await db.insert(utilityRates).values({ orgId, kind: k, unit: u, rate: value }); }
    catch { await db.update(utilityRates).set({ unit: u, rate: value, updatedAt: new Date() }).where(and(eq(utilityRates.orgId, orgId), eq(utilityRates.kind, k))); }
  }
  return { kind: k, unit: u, rate };
}

async function ratesMap(orgId: string): Promise<Map<string, UtilityRate>> {
  const rows = await db.select().from(utilityRates).where(eq(utilityRates.orgId, orgId));
  return new Map(rows.map(r => [r.kind, { unit: r.unit, rate: num(r.rate) }]));
}

/* ───────────────────────────── the load's cost ───────────────────────────── */

async function loadFacts(orgId: string, batchId: string) {
  if (!uuidRe.test(batchId)) fail("Batch not found.");
  const [b] = await db.select({
    id: processBatches.id, batchNo: processBatches.batchNo, status: processBatches.status, startedAt: processBatches.startedAt, endedAt: processBatches.endedAt, drainedAt: processBatches.drainedAt,
    usage: processBatches.utilityUsage, cost: processBatches.serviceCost, detail: processBatches.serviceCostDetail,
    machine: workCentres.name, labourRate: workCentres.labourRate, overheadRate: workCentres.overheadRate, cycleHours: workCentres.cycleHours,
  }).from(processBatches).innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId))
    .where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId))).limit(1);
  if (!b) return fail("Batch not found.");
  return b!;
}

/** The usage stored on a load, read back through the same cleaning as when it was saved. */
function storedUsage(raw: unknown): Usage {
  const c = cleanUsage(raw ?? {});
  return "usage" in c ? c.usage : { hours: null, items: [] };
}

function compute(b: Awaited<ReturnType<typeof loadFacts>>, rates: Map<string, UtilityRate>): ServiceCost {
  const usage = storedUsage(b.usage);
  const { hours, basis } = resolveHours({
    entered: usage.hours, recorded: hoursBetween(b.startedAt, b.drainedAt ?? b.endedAt), standard: b.cycleHours == null ? null : num(b.cycleHours),
  });
  return computeServiceCost({ hours, basis, labourRate: num(b.labourRate), overheadRate: num(b.overheadRate), items: usage.items, rates });
}

/** What the screen shows: the usage entered, the rates, the cost as it would be worked out now, and the cost frozen at finish. */
export async function serviceCostFor(orgId: string, batchId: string) {
  const b = await loadFacts(orgId, batchId);
  const rates = await ratesMap(orgId);
  const usage = storedUsage(b.usage);
  return {
    status: b.status, machine: b.machine, labourRate: num(b.labourRate), overheadRate: num(b.overheadRate), standardHours: b.cycleHours == null ? null : num(b.cycleHours),
    usage, rates: [...rates.entries()].map(([kind, r]) => ({ kind, label: utilityLabel(kind), unit: r.unit, rate: r.rate })),
    now: compute(b, rates), frozen: b.cost == null ? null : { total: num(b.cost), detail: b.detail as ServiceCost | null },
  };
}

/** Work the cost out and store it on the load (a finished load only). Recalculating overwrites it with today's rates; nothing posts. */
export async function costLoad(orgId: string, batchId: string) {
  const b = await loadFacts(orgId, batchId);
  if (b.status !== "Done") fail("A batch is costed when it is finished.");
  const c = compute(b, await ratesMap(orgId));
  await db.update(processBatches).set({ serviceCost: c.total.toFixed(4), serviceCostDetail: { ...c, at: new Date().toISOString() } as any, updatedAt: new Date() })
    .where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId)));
  return c;
}

/**
 * Record what the load used: optional hours run and a quantity per utility. Allowed on any load that is not cancelled. On a finished
 * load the cost is worked out again straight away, since nothing posted from the old figure.
 */
export async function saveUsage(orgId: string, batchId: string, input: unknown) {
  const b = await loadFacts(orgId, batchId);
  if (b.status === "Cancelled") fail("A cancelled batch takes no usage.");
  const clean = cleanUsage(input);
  if ("error" in clean) return fail(clean.error);
  await db.update(processBatches).set({ utilityUsage: clean.usage as any, updatedAt: new Date() }).where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId)));
  if (b.status === "Done") await costLoad(orgId, batchId);
  return serviceCostFor(orgId, batchId);
}

/** Called when a load is finished. NEVER throws: the finish is a fact of the floor; the reason comes back for the screen. */
export async function costOnFinish(orgId: string, batchId: string): Promise<{ costed: true; total: number; basis: string } | { costed: false; reason: string }> {
  try { const c = await costLoad(orgId, batchId); return { costed: true, total: c.total, basis: c.basis }; }
  catch (e: any) {
    if (e instanceof LedgerValidationError) return { costed: false, reason: e.message };
    console.error(`[service-cost] costing failed for batch ${batchId}:`, e);
    return { costed: false, reason: "The cost of running the batch could not be worked out. Open the batch to try again." };
  }
}
