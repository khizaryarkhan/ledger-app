/**
 * Reports on finished machine loads: the db half of lib/dyeing/reports.ts. READ-ONLY: writes nothing, never reads or posts to the ledger,
 * and shows quantities only. Every query is scoped to the organisation. A load counts in the period it FINISHED in (its end instant, read in
 * UTC). Loads finished before finishing recorded what went in and out (older than migration 0162) have no figures to report, so they are
 * counted and named rather than silently left out.
 */

import { db } from "@/db";
import { and, eq, sql } from "drizzle-orm";
import { formulas, parties, processBatches, workCentres } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { loadExtras } from "@/lib/dyeing/tracking-server";
import { hoursBetween, overall, rerunByReason, summarise, type LoadFact } from "@/lib/dyeing/reports";
import { periodError } from "@/lib/dyeing/statement";
import { rftReport } from "@/lib/dyeing/rft-server";

const num = (v: unknown) => Number(v ?? 0);
const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isDay = (v: unknown): v is string => {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dim = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= dim;
};
const MAX_LOADS = 5000;

export async function loadReports(orgId: string, from: unknown, to: unknown) {
  const bad = periodError(from, to, isDay);
  if (bad) fail(bad);
  const f = String(from), t = String(to);
  const inPeriod = and(
    eq(processBatches.orgId, orgId), eq(processBatches.status, "Done"),
    sql`${processBatches.endedAt} >= ${f}::date and ${processBatches.endedAt} < (${t}::date + 1)`,
  );

  const [{ n: withoutFigures }] = await db.select({ n: sql<number>`count(*)::int` }).from(processBatches)
    .where(and(inPeriod, sql`${processBatches.actualOutQty} is null`));

  const rows = await db.select({
    id: processBatches.id, workCentreId: processBatches.workCentreId, machine: workCentres.name, maxLoad: workCentres.maxLoad, uom: workCentres.loadUom,
    customerId: processBatches.ownerPartyId, customerName: parties.name, formulaSnapshot: processBatches.formulaSnapshot,
    formulaCode: formulas.code, formulaReference: formulas.reference, formulaName: formulas.name,
    rerunReason: processBatches.rerunReason, rerunOfId: processBatches.rerunOfId, reworkLineId: processBatches.reworkLineId, inQty: processBatches.actualInQty, outQty: processBatches.actualOutQty,
    startedAt: processBatches.startedAt, endedAt: processBatches.endedAt, drainedAt: processBatches.drainedAt, status: processBatches.status, ingredientCost: processBatches.ingredientCost, serviceCost: processBatches.serviceCost,
  }).from(processBatches)
    .innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId))
    .leftJoin(parties, eq(parties.id, processBatches.ownerPartyId))
    .leftJoin(formulas, eq(formulas.id, processBatches.formulaId))
    .where(and(inPeriod, sql`${processBatches.actualOutQty} is not null`))
    .orderBy(processBatches.endedAt).limit(MAX_LOADS + 1);
  const truncated = rows.length > MAX_LOADS;
  const used = truncated ? rows.slice(0, MAX_LOADS) : rows;

  const extras = await loadExtras(orgId, used.map(r => ({ id: r.id, status: r.status, workCentreId: r.workCentreId, startedAt: r.startedAt, endedAt: r.drainedAt ?? r.endedAt })));
  const all: (LoadFact & { rework: boolean })[] = used.map(r => {
    const snap = r.formulaSnapshot as { code?: string; name?: string } | null;
    const code = r.formulaCode ?? snap?.code ?? null;
    return {
      rework: !!r.reworkLineId,
      id: r.id, workCentreId: r.workCentreId, machine: r.machine, maxLoad: r.maxLoad == null ? null : num(r.maxLoad), uom: r.uom ?? null,
      customerId: r.customerId ?? null, customerName: r.customerName ?? null,
      formulaCode: code, formulaLabel: code ? (r.formulaReference ?? r.formulaName ?? snap?.name ?? null) : null,
      // A re-run is a load with a reason; a re-run saved without one still counts as a re-run.
      rerunReason: r.rerunReason ?? (r.rerunOfId ? "other" : null),
      inQty: num(r.inQty), outQty: num(r.outQty), hours: hoursBetween(r.startedAt, r.drainedAt ?? r.endedAt), downtimeMinutes: extras.get(r.id)?.downtimeMinutes ?? 0,
      ingredientCost: r.ingredientCost == null ? null : num(r.ingredientCost),
      serviceCost: r.serviceCost == null ? null : num(r.serviceCost),
    };
  });

  // Rework of returned goods is kept out of every first-pass figure and shown on its own.
  const facts = all.filter(x => !x.rework);
  const back = all.filter(x => x.rework).map(x => ({ ...x, rerunReason: null }));
  return {
    rework: { loads: back.length, overall: overall(back), machines: summarise(back, "machine"), customers: summarise(back, "customer") },
    from: f, to: t, loads: facts.length, withoutFigures, truncated, limit: MAX_LOADS,
    overall: overall(facts), machines: summarise(facts, "machine"), formulas: summarise(facts, "formula"), customers: summarise(facts, "customer"), reasons: rerunByReason(facts),
    // Right first time follows each first-time load forward to see whether it was ever run again (a different cohort from `reasons`, which
    // counts re-runs that finished in the period), so it is its own block.
    rft: await rftReport(orgId, f, t),
  };
}
