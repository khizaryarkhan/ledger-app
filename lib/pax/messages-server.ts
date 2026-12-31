/**
 * Sending saved reports and alerts (database half; rules are in messages.ts). Everything is for the person who asked, to the address they
 * sign in with, worked out with the access they have at that moment: taken away, it stops. Each message is claimed before it is sent, so
 * two runs at once send one, and put back if it could not be sent.
 */

import { db } from "@/db";
import type { z } from "zod";
import { and, eq, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { organisations, paxAlerts, paxSavedReports, processBatches, reps, userOrganisations, users } from "@/db/schema";
import { logEvent } from "@/lib/audit";
import { LedgerValidationError } from "@/lib/ledger";
import { clockIn } from "@/lib/dyeing/morning";
import { lateForecast } from "@/lib/dyeing/late-server";
import { chemicalShortages } from "@/lib/dyeing/preflight-server";
import { hasModule } from "@/lib/modules";
import { roleAllows } from "@/lib/roles";
import { memberRole } from "@/lib/roles-server";
import { runAnalyzeQuery } from "@/lib/pax/analyze-run";
import { datasetRefusal, runReport, type Caller } from "@/lib/pax/dyeing/run-server";
import { ALERTS, ALERT_FROM, ALERT_INPUT, ALERT_KINDS, ALERT_TO, SEND_WHEN, alertEmail, booksModel, isSendTime, lateProblems, outProblems, overProblems, reportEmail, rftProblems, whatIsNew, type AlertKind, type Problem, type SendWhen, type Told } from "@/lib/pax/messages";
import { parseStoredDefinition, resolveBody, resolveReport } from "@/lib/pax/saved-reports";
import { isOrgBlocked } from "@/lib/subscription-block";
import { getAppUrl, sendSystemEmail } from "@/lib/system-mailer";
import { exportOf } from "@/components/pax/export";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
type Live = Caller & { repId: string | null; email: string; org: string; modules: unknown };

/** Who this person is in this organisation right now, or null when PAX Intelligence is no longer theirs to use. */
export async function liveCaller(orgId: string, userId: string): Promise<Live | null> {
  const [u] = await db.select({ email: users.email, status: users.status, global: users.role, home: users.orgId, repId: users.repId }).from(users).where(eq(users.id, userId)).limit(1);
  const [org] = await db.select({ name: organisations.name, shown: organisations.displayName, modules: organisations.enabledModules }).from(organisations).where(eq(organisations.id, orgId)).limit(1);
  const [m] = await db.select({ role: userOrganisations.role }).from(userOrganisations).where(and(eq(userOrganisations.orgId, orgId), eq(userOrganisations.userId, userId))).limit(1);
  const top = u?.global === "super_admin" && (!!m || u.home === orgId);
  if (!u?.email || u.status !== "Active" || !org || !(m || top) || !hasModule(org.modules, "pax_console")) return null;
  const role = top ? "super_admin" : m.role, custom = top ? null : await memberRole(orgId, userId);
  if (!["super_admin", "company_admin", "company_user", "rep"].includes(role)) return null;
  // A view-only role could not switch it off again, so it is not sent to one.
  if (custom && !roleAllows(custom, "pax_console", "POST")) return null;
  let repId: string | null = null;
  if (role === "rep") {
    const [r] = u.repId ? await db.select({ id: reps.id }).from(reps).where(and(eq(reps.id, u.repId), eq(reps.orgId, orgId))).limit(1) : [];
    if (!r) return null;   // without a book of their own there is nothing that is theirs to see
    repId = r.id;
  }
  return { orgId, role, job: custom?.job ?? null, custom, repId, email: u.email, org: org.shown || org.name, modules: org.modules };
}

// ── a report on a schedule ──

/** Refused when it is set up, not found out on Monday. */
export async function mustReach(orgId: string, userId: string): Promise<void> { if (!await liveCaller(orgId, userId)) fail("Emails from PAX Intelligence are only for people who belong to this organisation and may change things in it."); }

export function parseWhen(raw: unknown): SendWhen {
  const p = SEND_WHEN.safeParse(raw);
  return p.success ? { ...p.data, ...(p.data.days ? { days: [...new Set(p.data.days)].sort() } : {}) } : fail((p as { error: z.ZodError }).error.issues[0]?.message ?? "Choose when it should be sent.");
}
/** The columns for a schedule. One whose hour has passed today starts with the next one. */
export function whenColumns(w: SendWhen, lastSentOn: string | null, now = new Date()) {
  const at = clockIn(w.timeZone, now)!;
  return { sendDays: w.days ?? null, sendMonthDay: w.monthDay ?? null, sendHour: w.hour, sendTimeZone: w.timeZone, sendNote: null, lastSentOn: at.hour >= w.hour ? at.day : lastSentOn };
}
export async function setSchedule(orgId: string, userId: string, reportId: string, raw: unknown) {
  const mine = and(eq(paxSavedReports.id, reportId), eq(paxSavedReports.orgId, orgId), eq(paxSavedReports.ownerUserId, userId));
  const when = raw === null ? null : parseWhen(raw), [was] = await db.select({ lastSentOn: paxSavedReports.lastSentOn }).from(paxSavedReports).where(mine).limit(1);
  if (!was) return fail("Report not found.");
  if (when) await mustReach(orgId, userId);
  await db.update(paxSavedReports).set(when ? whenColumns(when, was.lastSentOn) : { sendDays: null, sendMonthDay: null, sendHour: null, sendTimeZone: null, sendNote: null }).where(mine);
  return { schedule: when ? { days: when.days ?? null, monthDay: when.monthDay ?? null, hour: when.hour, timeZone: when.timeZone } : null };
}

// ── alerts ──

export async function myAlerts(orgId: string, userId: string) {
  const [who, rows] = await Promise.all([liveCaller(orgId, userId), db.select().from(paxAlerts).where(and(eq(paxAlerts.orgId, orgId), eq(paxAlerts.userId, userId)))]);
  return {
    email: who?.email ?? null,
    // One that is on but no longer theirs to see is still listed, so it can be switched off.
    alerts: ALERT_KINDS.map(kind => ({ kind, r: rows.find(x => x.kind === kind), may: !!who && datasetRefusal(ALERTS[kind].dataset, who, who.modules) === null })).filter(x => x.may || x.r).map(({ kind, r, may }) => ({ kind, may, on: !!r, threshold: r?.threshold == null ? null : Number(r.threshold), lastSentAt: r?.lastSentAt?.toISOString() ?? null, note: r?.note ?? null })),
  };
}
export async function setAlert(orgId: string, userId: string, raw: unknown) {
  const p = ALERT_INPUT.safeParse(raw);
  if (p.success === false) return fail(p.error.issues[0]?.message ?? "Choose an alert.");
  const { kind, timeZone } = p.data, limit = ALERTS[kind].limit, who = await liveCaller(orgId, userId), no = who ? datasetRefusal(ALERTS[kind].dataset, who, who.modules) : "Alerts are not part of your access.";
  if (no) return fail(no);
  const threshold = limit ? String(p.data.threshold ?? limit.start) : null;
  // A new limit is a new question: what was told under the old one no longer counts.
  await db.insert(paxAlerts).values({ orgId, userId, kind, threshold, timeZone }).onConflictDoUpdate({ target: [paxAlerts.orgId, paxAlerts.userId, paxAlerts.kind], set: { threshold, timeZone, note: null, rev: sql`${paxAlerts.rev} + 1`, told: sql`case when ${paxAlerts.threshold} is distinct from ${threshold}::numeric then '{}'::jsonb else ${paxAlerts.told} end` } });
  return myAlerts(orgId, userId);
}
export async function stopAlert(orgId: string, userId: string, kind: unknown) {
  if (!(ALERT_KINDS as readonly unknown[]).includes(kind)) return fail("Choose an alert.");
  await db.delete(paxAlerts).where(and(eq(paxAlerts.orgId, orgId), eq(paxAlerts.userId, userId), eq(paxAlerts.kind, kind as AlertKind)));
  return myAlerts(orgId, userId);
}

/** Batches still to take their chemicals, and what each is short of when all of them are supplied in order of day. */
async function shortBatches(orgId: string, today: string) {
  const rows = await db.select({ id: processBatches.id, no: processBatches.batchNo, status: processBatches.status, day: processBatches.plannedStart, snapshot: processBatches.formulaSnapshot }).from(processBatches)
    .where(and(eq(processBatches.orgId, orgId), inArray(processBatches.status, ["Planned", "Running"]), isNull(processBatches.consumedAt), isNotNull(processBatches.formulaSnapshot), or(eq(processBatches.status, "Running"), isNotNull(processBatches.plannedStart))));
  // A batch that is running, or whose day has passed, needs its chemicals now.
  const list = rows.map(r => ({ id: r.id, no: r.no ?? "without a number", day: r.status === "Running" || !r.day || r.day < today ? today : r.day, snapshot: r.snapshot })), short = await chemicalShortages(orgId, list);
  return list.map(b => ({ no: b.no, day: b.day, short: short.get(b.id) ?? [] }));
}

/** What is wrong now, of one kind, as this person may see it. */
export async function problemsOf(kind: AlertKind, who: Live, threshold: number | null, today: string, tz: number, seen: Map<string, Promise<any>> = new Map()): Promise<Problem[]> {
  const no = datasetRefusal(ALERTS[kind].dataset, who, who.modules);
  if (no) return fail(no);
  const once = <T>(key: string, f: () => Promise<T>): Promise<T> => { const k = `${key}|${today}|${tz}`; if (!seen.has(k)) seen.set(k, f()); return seen.get(k)!; };
  const month = today.slice(0, 7), from = `${month}-01`, limit = threshold ?? ALERTS[kind].limit?.start ?? 0;
  switch (kind) {
    case "late_job": return lateProblems((await once("late", () => lateForecast(who.orgId, today, tz))).jobs);
    case "rft_below": return rftProblems(await runReport(who, { dataset: "rft", view: "kpi", measures: ["judged", "right", "rft_pct"], from, to: today }, today, tz), limit, month);
    case "over_standard": return overProblems(await runReport(who, { dataset: "consumption", groupBy: ["item"], measures: ["variance_pct", "standard", "actual"], from, to: today, limit: 100, sort: { by: "variance_pct", dir: "desc" } }, today, tz), limit, month);
    case "runs_out": return outProblems(await once("out", () => shortBatches(who.orgId, today)));
  }
}

// ── the hourly run ──

export type MessageRun = { due: number; sent: number; failed: number };
type Send = (m: { to: string; subject: string; html: string }) => Promise<void>;
const whenOf = (r: typeof paxSavedReports.$inferSelect) => ({ days: r.sendDays, monthDay: r.sendMonthDay, hour: r.sendHour!, lastSentOn: r.lastSentOn });
const awake = (hour: number) => hour >= ALERT_FROM && hour < ALERT_TO;

const dueReport = (r: typeof paxSavedReports.$inferSelect, now: Date) => { const at = clockIn(r.sendTimeZone ?? "UTC", now); return !!at && isSendTime(whenOf(r), at); };
const dueAlert = (tz: string, now: Date) => { const at = clockIn(tz, now); return !!at && awake(at.hour); };
/** The people of one organisation with something to do this hour. Each is a step of their own, so one that is cut off does not take the others with it. */
export async function messagePeople(orgId: string, now = new Date()): Promise<string[]> {
  const [reports, alerts] = await Promise.all([db.select().from(paxSavedReports).where(and(eq(paxSavedReports.orgId, orgId), isNotNull(paxSavedReports.sendHour))), db.select({ userId: paxAlerts.userId, tz: paxAlerts.timeZone }).from(paxAlerts).where(eq(paxAlerts.orgId, orgId))]);
  return [...new Set([...reports.filter(r => dueReport(r, now)).map(r => r.ownerUserId), ...alerts.filter(a => dueAlert(a.tz, now)).map(a => a.userId)])];
}
/** The organisations with something to do this hour. Each is then done by itself, so a slow one holds nobody up. */
export async function messageOrgs(now = new Date()): Promise<string[]> {
  const [reports, alerts] = await Promise.all([db.select().from(paxSavedReports).where(isNotNull(paxSavedReports.sendHour)), db.select({ orgId: paxAlerts.orgId, tz: paxAlerts.timeZone }).from(paxAlerts)]);
  return [...new Set([
    ...reports.filter(r => dueReport(r, now)).map(r => r.orgId),
    ...alerts.filter(a => dueAlert(a.tz, now)).map(a => a.orgId),
  ])];
}

export async function runMessages(orgId: string, now = new Date(), send: Send = sendSystemEmail, only?: string): Promise<{ reports: MessageRun; alerts: MessageRun }> {
  const known = new Map<string, Promise<Live | null>>(), blocked = await isOrgBlocked(orgId), who = (userId: string) => { if (!known.has(userId)) known.set(userId, blocked ? Promise.resolve(null) : liveCaller(orgId, userId)); return known.get(userId)!; };
  return { reports: await sendReports(orgId, now, send, who, only), alerts: await sendAlerts(orgId, now, send, who, only) };
}

async function sendReports(orgId: string, now: Date, send: Send, who: (id: string) => Promise<Live | null>, only?: string): Promise<MessageRun> {
  const out: MessageRun = { due: 0, sent: 0, failed: 0 };
  for (const r of await db.select().from(paxSavedReports).where(and(eq(paxSavedReports.orgId, orgId), isNotNull(paxSavedReports.sendHour), ...(only ? [eq(paxSavedReports.ownerUserId, only)] : [])))) {
    const at = clockIn(r.sendTimeZone ?? "UTC", now), row = eq(paxSavedReports.id, r.id);
    if (!at || !isSendTime(whenOf(r), at)) continue;
    out.due++;
    // Worked out first and claimed right before it is sent, so a run that is cut off while working it out leaves it for the next one.
    const free = and(row, eq(paxSavedReports.sendHour, r.sendHour!), or(isNull(paxSavedReports.lastSentOn), lt(paxSavedReports.lastSentOn, at.day)));
    const not = (why: string) => db.update(paxSavedReports).set({ lastSentOn: at.day, sendNote: why.slice(0, 255) }).where(free);
    let claimed = false;
    try {
      const me = await who(r.ownerUserId);
      if (!me) { await not("Not sent: your access to PAX Intelligence has changed."); continue; }
      const def = parseStoredDefinition(r.definition);
      if (def.ok === false) { await not(`Not sent: ${def.error}`); continue; }
      let model;
      try {
        if (def.value.v === 2) { const report = await runReport(me, resolveReport(def.value, at.day), at.day, at.tz); model = exportOf(report, r.title, me.org, `${at.day} ${String(at.hour).padStart(2, "0")}:00`); }
        else {
          const got = await runAnalyzeQuery({ orgId, role: me.role, repId: me.repId, custom: me.custom }, resolveBody(def.value, at.day));
          if (got.ok === false) { await not(`Not sent: ${String((await got.error.json().catch(() => null))?.error ?? "it could not be worked out")}`); continue; }
          model = booksModel(got.data, r.title, me.org, at.day);
        }
      } catch (e) { if (e instanceof LedgerValidationError) { await not(`Not sent: ${e.message}`); continue; } throw e; }
      const mail = reportEmail(model, r.title, me.org, whenOf(r), getAppUrl());
      claimed = (await db.update(paxSavedReports).set({ lastSentOn: at.day }).where(free).returning({ id: paxSavedReports.id })).length > 0;
      if (!claimed) continue;
      await send({ to: me.email, ...mail });
      out.sent++;
      await logEvent({ orgId, eventType: "pax_message_sent", actorId: r.ownerUserId, meta: { reportId: r.id } }).catch(() => {});
      await db.update(paxSavedReports).set({ sendNote: null, lastRunAt: new Date() }).where(row).catch(() => {});
    } catch (e: any) {
      out.failed++;
      console.error("[pax-messages] report failed", { orgId, id: r.id, e: String(e?.message ?? e) });
      await db.update(paxSavedReports).set({ ...(claimed ? { lastSentOn: r.lastSentOn } : {}), sendNote: "The last one could not be sent. It is tried again within the next hours." }).where(claimed ? and(row, eq(paxSavedReports.lastSentOn, at.day)) : free).catch(x => console.error("[pax-messages] could not put back", { id: r.id, x }));
    }
  }
  return out;
}

async function sendAlerts(orgId: string, now: Date, send: Send, who: (id: string) => Promise<Live | null>, only?: string): Promise<MessageRun> {
  const out: MessageRun = { due: 0, sent: 0, failed: 0 }, seen = new Map<string, Promise<any>>(), all = await db.select().from(paxAlerts).where(and(eq(paxAlerts.orgId, orgId), ...(only ? [eq(paxAlerts.userId, only)] : [])));
  for (const userId of new Set(all.map(a => a.userId))) {
    const found: { a: (typeof all)[number]; news: Problem[]; next: Told }[] = [], claimed: typeof found = [];
    let to: Live | null = null;
    for (const a of all.filter(x => x.userId === userId).sort((x, y) => ALERT_KINDS.indexOf(x.kind as AlertKind) - ALERT_KINDS.indexOf(y.kind as AlertKind))) {
      const at = clockIn(a.timeZone, now), kind = a.kind as AlertKind, row = and(eq(paxAlerts.id, a.id), eq(paxAlerts.rev, a.rev));
      if (!at || !awake(at.hour) || !ALERTS[kind]) continue;
      out.due++;
      try {
        const me = await who(userId), problems = me ? await problemsOf(kind, me, a.threshold == null ? null : Number(a.threshold), at.day, at.tz, seen) : fail("your access to PAX Intelligence has changed.");
        to = me;
        const { news, next } = whatIsNew(a.told as Told, problems, now.getTime());
        if (!news.length && !a.note && JSON.stringify(next) === JSON.stringify(a.told)) continue;
        if (news.length) found.push({ a, news, next }); else await db.update(paxAlerts).set({ told: next, note: null, rev: a.rev + 1 }).where(row);
      } catch (e: any) {
        if (e instanceof LedgerValidationError) { const note = `Not checked: ${e.message}`.slice(0, 255); if (a.note !== note) await db.update(paxAlerts).set({ note }).where(row); continue; }
        out.failed++;
        console.error("[pax-messages] alert failed", { orgId, id: a.id, e: String(e?.message ?? e) });
      }
    }
    if (!found.length || !to) continue;
    try {
      // Everything is worked out by now: claimed and sent straight after each other, so a run that is cut off before this loses nothing.
      for (const f of found) if ((await db.update(paxAlerts).set({ told: f.next, note: null, rev: f.a.rev + 1 }).where(and(eq(paxAlerts.id, f.a.id), eq(paxAlerts.rev, f.a.rev))).returning({ id: paxAlerts.id })).length) claimed.push(f);
      if (!claimed.length) continue;
      await send({ to: to.email, ...alertEmail(claimed.map(c => ({ kind: c.a.kind as AlertKind, news: c.news })), to.org, getAppUrl()) });
      out.sent++;
      await logEvent({ orgId, eventType: "pax_message_sent", actorId: userId, meta: { alerts: claimed.map(c => ({ kind: c.a.kind, n: c.news.length })) } }).catch(() => {});
      await db.update(paxAlerts).set({ lastSentAt: now }).where(inArray(paxAlerts.id, claimed.map(c => c.a.id))).catch(() => {});
    } catch (e: any) {
      out.failed++;
      console.error("[pax-messages] alert email failed", { orgId, userId, e: String(e?.message ?? e) });
      // Not told after all, so it is news again next hour.
      for (const { a } of claimed) await db.update(paxAlerts).set({ told: a.told as any, rev: a.rev + 2 }).where(and(eq(paxAlerts.id, a.id), eq(paxAlerts.rev, a.rev + 1))).catch(x => console.error("[pax-messages] could not put back", { id: a.id, x }));
    }
  }
  return out;
}
