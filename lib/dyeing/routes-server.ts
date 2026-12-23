/** Process routes, database half (rules are pure, in routes.ts). */

import { db } from "@/db";
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { dyeLotLines, processBatches, processBatchLots, processRoutes } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { FINISHES, PROCESSES } from "@/lib/dyeing/receiving";
import { BUILT_IN_ROUTES, FABRIC_TYPES, FORMS, readSteps, type RouteRule } from "@/lib/dyeing/routes";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** The organisation's saved routes, or the built-in ones until it saves its own. */
export async function listRoutes(orgId: string): Promise<RouteRule[]> {
  const rows = await db.select().from(processRoutes).where(eq(processRoutes.orgId, orgId)).orderBy(asc(processRoutes.sortOrder));
  if (!rows.length) return BUILT_IN_ROUTES;
  return rows.map(r => ({ id: r.id, name: r.name, process: r.process, fabricType: r.fabricType, form: r.form, lycra: r.lycra, steps: r.steps as RouteRule["steps"] }));
}

/** Replace all the organisation's routes. New rows are written before the old ones are removed. */
export async function saveRoutes(orgId: string, input: unknown) {
  if (!Array.isArray(input) || !input.length) fail("Keep at least one route.");
  if ((input as unknown[]).length > 50) fail("That is too many routes.");
  const rows = (input as any[]).map((r, i) => {
    const name = String(r?.name ?? "").trim();
    const label = `Route ${i + 1}`;
    if (!name || name.length > 60) fail(`${label}: give it a name of up to 60 characters.`);
    if (r.process && !(PROCESSES as readonly string[]).includes(r.process)) fail(`${label}: unknown process.`);
    if (r.fabricType && !(FABRIC_TYPES as readonly string[]).includes(r.fabricType)) fail(`${label}: choose fabric or trim.`);
    if (r.form && !(FORMS as readonly string[]).includes(r.form)) fail(`${label}: choose tube or open.`);
    const got = readSteps(r.steps);
    if ("error" in got) fail(`${label}: ${got.error}`);
    return {
      orgId, name, process: r.process || null, fabricType: r.fabricType || null, form: r.form || null,
      lycra: typeof r.lycra === "boolean" ? r.lycra : null, steps: (got as { steps: string[] }).steps, sortOrder: i,
    };
  });
  const keys = rows.map(r => [r.process, r.fabricType, r.form, r.lycra].join("|"));
  if (new Set(keys).size !== keys.length) fail("Two routes are chosen by exactly the same details.");
  const old = await db.select({ id: processRoutes.id }).from(processRoutes).where(eq(processRoutes.orgId, orgId));
  await db.insert(processRoutes).values(rows);
  if (old.length) await db.delete(processRoutes).where(and(eq(processRoutes.orgId, orgId), inArray(processRoutes.id, old.map(o => o.id))));
  return listRoutes(orgId);
}

/** Set or clear (null = follow the rules) the route of one line of a dye lot. */
export async function setLineRoute(orgId: string, dyeLotId: string, lotId: string, steps: unknown, finishes?: unknown) {
  if (!isUuid(dyeLotId) || !isUuid(lotId)) fail("Line not found.");
  let value: string[] | null = null;
  if (steps !== null) {
    const got = readSteps(steps);
    if ("error" in got) fail(got.error);
    value = (got as { steps: string[] }).steps;
  }
  let treatments: string[] | null | undefined = finishes === null ? null : undefined;   // null = back to what was asked
  if (finishes !== undefined && finishes !== null) {
    if (!Array.isArray(finishes) || finishes.some(x => !(FINISHES as readonly string[]).includes(String(x)))) fail("Choose each treatment from the list.");
    treatments = FINISHES.filter(x => (finishes as unknown[]).includes(x));
  }
  const [drained] = await db.select({ id: processBatches.id }).from(processBatches)
    .innerJoin(processBatchLots, eq(processBatchLots.batchId, processBatches.id))
    .where(and(eq(processBatches.orgId, orgId), eq(processBatches.dyeLotId, dyeLotId), eq(processBatchLots.lotId, lotId), isNotNull(processBatches.drainedAt))).limit(1);
  if (drained) fail("This line has already been dyed, so its route is fixed.");
  const done = await db.update(dyeLotLines).set({ route: value, ...(treatments === undefined ? {} : { finishes: treatments }) })
    .where(and(eq(dyeLotLines.orgId, orgId), eq(dyeLotLines.dyeLotId, dyeLotId), eq(dyeLotLines.lotId, lotId))).returning({ id: dyeLotLines.id });
  if (!done.length) fail("Line not found.");
  return { lotId };
}
