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
import { MAX_AHEAD, MAX_DAYS, datasetOf, type ReportRequest } from "@/lib/pax/dyeing/catalog";
import { addDays, buildReport, periodOf, previousOf, type Report } from "@/lib/pax/dyeing/engine";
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
  if (d.adminOnly && who.role === "company_user") return `Only an administrator can see ${what}.`;
  const owner = moduleForApi(d.screen);
  if (owner && who.custom && who.role !== "super_admin" && !roleAllows(who.custom, owner, "GET")) return `Your role (${who.custom.name}) does not include ${what}.`;
  return jobRequestRefusal(who.job, "GET", d.screen);
}

export async function runReport(who: Caller, request: ReportRequest, today: string, tz: number): Promise<Report> {
  const [org] = await db.select({ modules: organisations.enabledModules, currency: organisations.currency }).from(organisations).where(eq(organisations.id, who.orgId)).limit(1);
  const no = datasetRefusal(request.dataset, who, org?.modules);
  if (no) throw new LedgerValidationError(no);
  const d = datasetOf(request.dataset), period = d.time === "period", ahead = d.time === "ahead";
  const p = ahead ? { from: request.from ?? today, to: request.to ?? addDays(request.from ?? today, 6), assumed: !request.from && !request.to } : periodOf(request, today);
  if (ahead && (p.from > p.to || (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000 >= MAX_AHEAD)) throw new LedgerValidationError(`Ask for ${MAX_AHEAD} days at most, from the first day on.`);
  // An open end is today, which the request alone cannot know.
  if (period && (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000 > MAX_DAYS) throw new LedgerValidationError("Ask for two years at most.");
  const previous = period && request.compare ? previousOf(p.from, p.to) : null, base = { orgId: who.orgId, today, tz };
  const [now, before] = await Promise.all([readFacts(request.dataset, { ...base, from: p.from, to: p.to }), previous ? readFacts(request.dataset, { ...base, ...previous }) : null]);
  // Here the period is about a date of the record: when a job is due, a batch planned, a shade approved.
  const facts = d.time === "due" && (request.from || request.to) ? now.facts.filter(f => f.day && (!request.from || f.day >= request.from) && (!request.to || f.day <= request.to)) : now.facts;
  return buildReport({
    request, facts, before: before?.facts, from: period || ahead ? p.from : request.from ?? null, to: period || ahead ? p.to : request.to ?? null, previous,
    canSeeCost: holds(who.job, "bill"), currency: now.currency ?? org?.currency ?? null, refreshedAt: new Date().toISOString(),
    notes: [...(period && p.assumed ? ["No period was named, so this is the month so far."] : []), ...(ahead && p.assumed ? ["No dates were named, so this is the next 7 days."] : []), ...now.notes,
      ...Object.entries(now.about ?? {}).filter(([m]) => request.measures?.includes(m) || (!request.groupBy?.length && request.view !== "kpi")).map(([, t]) => t)],
  });
}
