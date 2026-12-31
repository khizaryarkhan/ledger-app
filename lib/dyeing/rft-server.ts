/**
 * Right first time: the database half (rules are pure, in rft.ts). READ-ONLY: it writes nothing and never reads or posts to the ledger.
 *
 * The cohort is the FIRST-TIME loads (not themselves re-runs) that finished in the period, the same period rule as the load reports: its
 * end instant, read in UTC. For each, the live re-runs made of it (planned, running or done; a cancelled one does not count) and every
 * check recorded on it. Every query is scoped to the organisation.
 */

import { db } from "@/db";
import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { formulas, loadChecks, parties, processBatches, workCentres } from "@/db/schema";
import { qualityStatus } from "@/lib/dyeing/loss";
import { shadeByBatch } from "@/lib/dyeing/preflight-server";
import { causeBreakdown, rftBy, rftOverall, rftTrend, type RftLoad } from "@/lib/dyeing/rft";

const num = (v: unknown) => Number(v ?? 0);
const MAX_LOADS = 5000;

/** First-time loads that finished and match `where`, each with its re-runs and checks: what every right-first-time figure is made of. */
export async function rftLoads(orgId: string, where: SQL | undefined): Promise<{ loads: RftLoad[]; truncated: boolean }> {
  const rows = await db.select({
    id: processBatches.id, workCentreId: processBatches.workCentreId, machine: workCentres.name, uom: workCentres.loadUom,
    customerId: processBatches.ownerPartyId, customerName: parties.name, formulaSnapshot: processBatches.formulaSnapshot,
    formulaCode: formulas.code, formulaReference: formulas.reference, formulaName: formulas.name,
    operator: processBatches.operator, outQty: processBatches.actualOutQty, endedAt: processBatches.endedAt,
  }).from(processBatches)
    .innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId))
    .leftJoin(parties, eq(parties.id, processBatches.ownerPartyId))
    .leftJoin(formulas, eq(formulas.id, processBatches.formulaId))
    .where(and(
      eq(processBatches.orgId, orgId), eq(processBatches.status, "Done"), isNull(processBatches.rerunOfId), isNull(processBatches.reworkLineId), sql`${processBatches.actualOutQty} is not null`, where,
    ))
    .orderBy(processBatches.endedAt).limit(MAX_LOADS + 1);
  const truncated = rows.length > MAX_LOADS;
  const used = truncated ? rows.slice(0, MAX_LOADS) : rows;
  const ids = used.map(r => r.id);

  const [reruns, checks, shadeOf] = ids.length ? await Promise.all([
    db.select({ of: processBatches.rerunOfId, reason: processBatches.rerunReason }).from(processBatches)
      .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.rerunOfId, ids), inArray(processBatches.status, ["Planned", "Running", "Done"]),
        // Goods returned through the exporter's own fault are not our miss.
        sql`not (${processBatches.fromReturn} and exists (select 1 from rework_lines rl where rl.id = ${processBatches.reworkLineId} and rl.fault = 'exporter'))`))
      .orderBy(asc(processBatches.createdAt)),
    db.select({ batchId: loadChecks.batchId, name: loadChecks.name, result: loadChecks.result, checkedAt: loadChecks.checkedAt }).from(loadChecks)
      .where(and(eq(loadChecks.orgId, orgId), inArray(loadChecks.batchId, ids))).orderBy(asc(loadChecks.checkedAt)),
    shadeByBatch(orgId, ids),
  ]) : [[], [], new Map() as Awaited<ReturnType<typeof shadeByBatch>>];

  const reasonsBy = new Map<string, string[]>();
  // A re-run saved without a reason is still a re-run: it counts, under "other".
  for (const r of reruns) if (r.of) reasonsBy.set(r.of, [...(reasonsBy.get(r.of) ?? []), r.reason ?? "other"]);
  const checksBy = new Map<string, typeof checks>();
  for (const c of checks) checksBy.set(c.batchId, [...(checksBy.get(c.batchId) ?? []), c]);

  const loads: RftLoad[] = used.map(r => {
    const snap = r.formulaSnapshot as { code?: string; name?: string } | null;
    const code = r.formulaCode ?? snap?.code ?? null;
    const cs = checksBy.get(r.id) ?? [], sh = shadeOf.get(r.id);
    return {
      id: r.id, workCentreId: r.workCentreId, machine: r.machine, uom: r.uom ?? null, outQty: num(r.outQty),
      customerId: r.customerId ?? null, customerName: r.customerName ?? null,
      formulaCode: code, formulaLabel: code ? (r.formulaReference ?? r.formulaName ?? snap?.name ?? null) : null,
      shadeId: sh?.shadeId ?? null, shade: sh?.name ?? null, colour: sh?.colour ?? null, depth: sh?.depth ?? null, operator: r.operator,
      endedDay: (r.endedAt ? new Date(r.endedAt) : new Date(0)).toISOString().slice(0, 10),
      rerunReasons: reasonsBy.get(r.id) ?? [],
      everFailed: cs.some(c => c.result === "Fail"),
      quality: qualityStatus(cs),
    };
  });
  return { loads, truncated };
}

/** `from` and `to` must already be valid days (the caller validates them). */
export async function rftReport(orgId: string, from: string, to: string) {
  const { loads, truncated } = await rftLoads(orgId, sql`${processBatches.endedAt} >= ${from}::date and ${processBatches.endedAt} < (${to}::date + 1)`);
  return {
    truncated, limit: MAX_LOADS,
    overall: rftOverall(loads), causes: causeBreakdown(loads), trend: rftTrend(loads),
    machines: rftBy(loads, "machine"), formulas: rftBy(loads, "formula"), customers: rftBy(loads, "customer"),
    shades: rftBy(loads, "shade"), colours: rftBy(loads, "colour"), operators: rftBy(loads, "operator"),
  };
}
