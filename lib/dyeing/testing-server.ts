/**
 * Testing reports, database half (rules are pure, in testing.ts). Custody only: nothing moves or posts. A saved
 * report is a frozen snapshot and is never edited: a re-test is the next revision. It carries no dye-bath detail.
 */

import { db } from "@/db";
import { letterhead } from "@/lib/dyeing/letterhead";
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { batchSteps, loadChecks, parties, receivingSettings, testLimits, testReports } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { dyeLotDetail } from "@/lib/dyeing/dye-lot-server";
import { KG_TOLERANCE } from "@/lib/dyeing/dye-lot";
import {
  REPORT_CHECK, computedResult, finalResult, lineVerdict, mergeLimits, readFigures, readLimits, isJudged, worstOf,
  type LineFigures, type Limits, type Result,
} from "@/lib/dyeing/testing";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max) || null;

export type ReportLine = {
  lotId: string; itemId: string; label: string; trim: boolean; reqGsm: number | null; reqWidth: number | null; reqWidthForm: string | null;
  figures: LineFigures; failures: string[]; missing: string[];
};
export type ReportHeader = {
  dyeLotNo: string; partyName: string; shade: string; colourRef: string | null; process: string | null; machines: string[]; shadeId: string;
};

// ── limits ──

const limitsRow = async (orgId: string, partyId: string | null) =>
  (await db.select().from(testLimits).where(and(eq(testLimits.orgId, orgId), partyId ? eq(testLimits.partyId, partyId) : isNull(testLimits.partyId))).limit(1))[0];

/** What applies to an exporter: their own figures first, then the organisation's. GSM falls back to the receiving setting. */
export async function limitsFor(orgId: string, partyId: string): Promise<{ limits: Limits; required: boolean }> {
  const [own, org, [settings]] = await Promise.all([
    limitsRow(orgId, partyId), limitsRow(orgId, null),
    db.select({ pct: receivingSettings.gsmTolerancePct }).from(receivingSettings).where(eq(receivingSettings.orgId, orgId)).limit(1),
  ]);
  return {
    limits: mergeLimits(own?.limits as Partial<Limits>, org?.limits as Partial<Limits>, settings?.pct == null ? null : Number(settings.pct)),
    required: own ? own.reportRequired : !!org?.reportRequired,
  };
}

/** The figures as saved for one scope (null = the organisation), and the exporters to choose from. */
export async function savedLimits(orgId: string, partyId: string | null) {
  if (partyId && !isUuid(partyId)) fail("Choose a customer.");
  const [row, exporters] = await Promise.all([
    limitsRow(orgId, partyId),
    db.select({ id: parties.id, name: parties.name }).from(parties).where(and(eq(parties.orgId, orgId), eq(parties.partyType, "customer"))).orderBy(asc(parties.name)),
  ]);
  // An exporter with no figures of their own starts from the organisation's "required", so saving does not switch it off.
  const required = row ? row.reportRequired : partyId ? !!(await limitsRow(orgId, null))?.reportRequired : false;
  return { saved: !!row, limits: (row?.limits ?? {}) as Partial<Limits>, reportRequired: required, exporters };
}

export async function saveLimits(orgId: string, input: { partyId?: unknown; limits?: unknown; reportRequired?: unknown; clear?: unknown }) {
  const partyId = input.partyId ? String(input.partyId) : null;
  if (partyId) {
    if (!isUuid(partyId)) fail("Choose a customer.");
    const [p] = await db.select({ id: parties.id }).from(parties).where(and(eq(parties.id, partyId), eq(parties.orgId, orgId), eq(parties.partyType, "customer"))).limit(1);
    if (!p) fail("That customer was not found.");
  }
  const existing = await limitsRow(orgId, partyId);
  if (input.clear && partyId) {
    if (existing) await db.delete(testLimits).where(eq(testLimits.id, existing.id));
    return { saved: false };
  }
  const read = readLimits(input.limits as Record<string, unknown>);
  if ("error" in read) fail(read.error);
  const values = { limits: (read as { limits: Limits }).limits, reportRequired: !!input.reportRequired };
  if (existing) await db.update(testLimits).set(values).where(eq(testLimits.id, existing.id));
  else await db.insert(testLimits).values({ orgId, partyId, ...values });
  return { saved: true };
}

// ── reports ──

const reportsOf = (orgId: string, dyeLotId: string) =>
  db.select().from(testReports).where(and(eq(testReports.orgId, orgId), eq(testReports.dyeLotId, dyeLotId))).orderBy(desc(testReports.revision));

/** What a new report would start from: the lot's lines, what finishing measured, and the limits that apply. */
export async function draftFor(orgId: string, dyeLotId: string) {
  const lot = await dyeLotDetail(orgId, dyeLotId);
  const live = lot.batches.filter(b => b.status !== "Cancelled");
  const notReady = !live.length ? "No batch has been finished yet." : live.some(b => b.status !== "Done") ? "Finish every batch of this dye lot first." : null;
  const ids = live.map(b => b.id);
  // A batch re-dyed in full has no goods left: what it measured then says nothing about the goods now. Part re-dyed, it still speaks.
  const redyed = (b: (typeof live)[number]) => live.filter(x => x.rerunOfId === b.id).reduce((s, x) => s + x.qty, 0);
  const speaking = live.filter(b => redyed(b) < (b.outKg ?? b.qty) - KG_TOLERANCE).map(b => b.id);
  const [steps, { limits, required }, reports] = await Promise.all([
    speaking.length ? db.select({ batchId: batchSteps.batchId, lotId: batchSteps.lotId, measures: batchSteps.measures }).from(batchSteps)
      .where(and(eq(batchSteps.orgId, orgId), inArray(batchSteps.batchId, speaking))).orderBy(asc(batchSteps.doneAt)) : Promise.resolve([]),
    limitsFor(orgId, lot.partyId),
    reportsOf(orgId, dyeLotId),
  ]);
  const lines = lot.lines.map(l => {
    // Per batch: the last figure taken of this line, since a later step changes it.
    const perBatch = new Map<string, { gsm?: number; width?: number }>();
    for (const s of steps) if (s.lotId === l.lotId) perBatch.set(s.batchId, { ...perBatch.get(s.batchId), ...((s.measures ?? {}) as { gsm?: number; width?: number }) });
    const seen = [...perBatch.values()];
    const gsms = seen.flatMap(m => (m.gsm != null ? [m.gsm] : [])), widths = seen.flatMap(m => (m.width != null ? [m.width] : []));
    const measured: LineFigures = {};
    const gsm = worstOf(gsms, l.reqGsm), width = worstOf(widths, l.reqWidth);
    if (gsm != null) measured.finGsm = gsm;
    if (width != null) measured.finWidth = width;
    return {
      batchGsms: gsms,
      lotId: l.lotId, itemId: l.itemId, label: l.label, trim: l.fabricType === "trim",
      reqGsm: l.reqGsm, reqWidth: l.reqWidth, reqWidthForm: l.reqWidthForm, measured,
    };
  });
  const header: ReportHeader = {
    dyeLotNo: lot.dyeLotNo, partyName: lot.partyName, shade: lot.shade, shadeId: lot.shadeId, colourRef: lot.colourRef,
    process: lot.processes?.join(" + ") ?? null, machines: [...new Set(live.map(b => b.machine))],
  };
  return { header, lines, limits, required, notReady, batchIds: ids, partyId: lot.partyId, reports };
}

export type ReportInput = {
  dyeLotId?: unknown; testDate?: unknown; testedBy?: unknown; note?: unknown; result?: unknown; concessionReason?: unknown;
  lines?: { lotId?: string; figures?: Record<string, unknown> }[];
};

export async function createReport(orgId: string, input: ReportInput, isAdmin: boolean, actorId: string | null) {
  if (!isUuid(input.dyeLotId)) fail("Dye lot not found.");
  if (!isDay(input.testDate)) fail("Give the test date as a real day.");
  const draft = await draftFor(orgId, input.dyeLotId as string);
  if (draft.notReady) fail(draft.notReady);
  const lines: ReportLine[] = draft.lines.map(({ measured, batchGsms, ...l }) => {
    const typed = (Array.isArray(input.lines) ? input.lines : []).find(x => x?.lotId === l.lotId)?.figures;
    const read = readFigures(typed, l.trim, l.label);
    if ("error" in read) fail(read.error);
    const figures = (read as { figures: LineFigures }).figures;
    return { ...l, figures, ...lineVerdict(l, figures, draft.limits) };
  });
  if (lines.every(l => !Object.keys(l.figures).length)) fail("Enter at least one test figure.");
  if (!isJudged(draft.lines, draft.limits) && !input.result) fail("No test limits apply to these goods, so choose the result: Pass, Hold or Fail.");
  const computed = computedResult(lines);
  const final = finalResult(computed, input.result ? String(input.result) : null, isAdmin, input.concessionReason as string, lines.some(l => l.missing.length > 0));
  if ("error" in final) fail(final.error);
  const { result, concession } = final as { result: Result; concession: string | null };

  const last = draft.reports[0];
  const reportNo = last?.reportNo ?? await nextDocNumber(orgId, "TestingReport");
  const revision = (last?.revision ?? 0) + 1;
  const [row] = await db.insert(testReports).values({
    orgId, dyeLotId: input.dyeLotId as string, partyId: draft.partyId, reportNo, revision, result, computedResult: computed,
    concessionReason: concession, testedBy: text(input.testedBy, 128), testDate: input.testDate as string, note: text(input.note, 255),
    header: draft.header, lines, limits: draft.limits, createdBy: actorId,
  }).onConflictDoNothing().returning({ id: testReports.id });
  if (!row) fail("Someone else saved a report for this lot at the same moment. Reload and check it.");
  try {
    // The verdict goes on every batch, so the delivery block reads it like any other check.
    await db.insert(loadChecks).values(draft.batchIds.map(batchId => ({
      orgId, batchId, name: REPORT_CHECK, result, value: `${reportNo} v${revision}`, note: concession, checkedBy: actorId,
    })));
  } catch (e) {
    await db.delete(testReports).where(eq(testReports.id, row.id)).catch(c => console.error("[testing] COULD NOT remove the report after its checks failed:", row.id, c));
    throw e;
  }
  return { id: row.id, reportNo, revision, result };
}

export async function reportById(orgId: string, id: string) {
  if (!isUuid(id)) fail("Report not found.");
  const [row] = await db.select().from(testReports).where(and(eq(testReports.orgId, orgId), eq(testReports.id, id))).limit(1);
  if (!row) return fail("Report not found.");
  return { ...row, from: await letterhead(orgId) };
}

/** What passed reports actually achieved, newest first: fed back to receiving for the same fabric and required GSM. */
export async function gsmHistory(orgId: string) {
  const rows = await db.select().from(testReports).where(eq(testReports.orgId, orgId)).orderBy(desc(testReports.createdAt)).limit(300);
  const seen = new Set<string>();
  const out: { itemId: string; reqGsm: number; form: string | null; shadeId: string; gsm: number; width: number | null; date: string; reportNo: string }[] = [];
  for (const r of rows) {
    // Only the latest revision of a lot speaks for it, and only when it passed.
    if (seen.has(r.dyeLotId)) continue;
    const latest = rows.filter(x => x.dyeLotId === r.dyeLotId).reduce((a, b) => (b.revision > a.revision ? b : a), r);
    seen.add(r.dyeLotId);
    if (latest.result !== "Pass" || latest.concessionReason) continue;   // an accepted miss is not what was achieved
    for (const l of latest.lines as ReportLine[]) {
      if (l.trim || l.reqGsm == null || l.figures.finGsm == null) continue;
      out.push({
        itemId: l.itemId, reqGsm: l.reqGsm, form: l.reqWidthForm, shadeId: (latest.header as ReportHeader).shadeId,
        gsm: l.figures.finGsm, width: l.figures.finWidth ?? null, date: latest.testDate, reportNo: latest.reportNo,
      });
    }
  }
  return out;
}

/** Which of these batches still wait for a report, for an exporter who requires one. */
export async function waitingForReport(orgId: string, partyId: string, batches: { id: string; dyeLotId: string | null }[], checks: { batchId: string; name: string }[]) {
  if (!(await limitsFor(orgId, partyId)).required) return new Set<string>();
  return new Set(batches.filter(b => b.dyeLotId && !checks.some(c => c.batchId === b.id && c.name === REPORT_CHECK)).map(b => b.id));
}
