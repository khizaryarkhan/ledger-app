/**
 * One report for one person. The access rule is the screen's own: whoever may not open the screen that shows these figures is refused here,
 * whatever a model asked for, and money is left out for whoever may not see it there. This is the only way an agent reaches the data.
 */

import { db } from "@/db";
import { eq } from "drizzle-orm";
import { organisations } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { holds, jobRequestRefusal } from "@/lib/dyeing/job-duties";
import type { Held } from "@/lib/dyeing/work-roles";
import { hasModule, moduleForApi, MODULES } from "@/lib/modules";
import { roleAllows, type OrgRole } from "@/lib/roles";
import { MAX_DAYS, datasetOf, type ReportRequest } from "@/lib/pax/dyeing/catalog";
import { buildReport, periodOf, previousOf, type Report } from "@/lib/pax/dyeing/engine";
import { readFacts } from "@/lib/pax/dyeing/facts-server";

export type Caller = { orgId: string; role: string | null; job: Held; custom: OrgRole | null };

/** Why this person may not have this dataset, in words; null when they may. Pure, so every combination is tested. */
export function datasetRefusal(dataset: ReportRequest["dataset"], who: Omit<Caller, "orgId">, enabledModules: unknown): string | null {
  const d = datasetOf(dataset), what = d.label.toLowerCase();
  if (!who.role || !["company_admin", "super_admin", "company_user"].includes(who.role)) return `Your login does not include ${what}.`;
  for (const m of ["customer_stock", "manufacturing"] as const) {
    if (!hasModule(enabledModules, m)) return `${MODULES[m].label} is not enabled for this organisation.`;
    if (who.custom && who.role !== "super_admin" && !roleAllows(who.custom, m, "GET")) return `Your role (${who.custom.name}) does not include ${MODULES[m].label}.`;
  }
  const owner = moduleForApi(d.screen);
  if (owner && who.custom && who.role !== "super_admin" && !roleAllows(who.custom, owner, "GET")) return `Your role (${who.custom.name}) does not include ${what}.`;
  return jobRequestRefusal(who.job, "GET", d.screen);
}

export async function runReport(who: Caller, request: ReportRequest, today: string, tz: number): Promise<Report> {
  const [org] = await db.select({ modules: organisations.enabledModules, currency: organisations.currency }).from(organisations).where(eq(organisations.id, who.orgId)).limit(1);
  const no = datasetRefusal(request.dataset, who, org?.modules);
  if (no) throw new LedgerValidationError(no);
  const d = datasetOf(request.dataset), p = periodOf(request, today), period = d.time === "period";
  // An open end is today, which the request alone cannot know.
  if (period && (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000 > MAX_DAYS) throw new LedgerValidationError("Ask for two years at most.");
  const previous = period && request.compare ? previousOf(p.from, p.to) : null, base = { orgId: who.orgId, today, tz };
  const [now, before] = await Promise.all([readFacts(request.dataset, { ...base, from: p.from, to: p.to }), previous ? readFacts(request.dataset, { ...base, ...previous }) : null]);
  // For dates at risk the period is about when a job is DUE.
  const facts = d.time === "due" && (request.from || request.to) ? now.facts.filter(f => f.day && (!request.from || f.day >= request.from) && (!request.to || f.day <= request.to)) : now.facts;
  return buildReport({
    request, facts, before: before?.facts, from: period ? p.from : request.from ?? null, to: period ? p.to : request.to ?? null, previous,
    canSeeCost: holds(who.job, "bill"), currency: now.currency ?? org?.currency ?? null, refreshedAt: new Date().toISOString(),
    notes: [...(period && p.assumed ? ["No period was named, so this is the month so far."] : []), ...now.notes],
  });
}
