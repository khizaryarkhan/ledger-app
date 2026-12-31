/**
 * Late before it's late, database half (rules are pure, in late.ts). READ-ONLY, apart from each person's own morning message and the days
 * a dye house says it needs after dyeing. Jobs, goods and orders come from the Job Board's own loaders, so the two cannot disagree.
 */

import { db } from "@/db";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { morningMessages, organisations, processBatches, receivingSettings, userOrganisations, users, workCentres } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { forecast, paceOf, type LateJob, type LateMachine, type LatePart, type PartState } from "@/lib/dyeing/late";
import { MESSAGE_HOURS, clockIn, isDue, morningMessage, sayDay } from "@/lib/dyeing/morning";
import { holds } from "@/lib/dyeing/job-duties";
import { jobBoard, type Job } from "@/lib/dyeing/job-flow-server";
import { addDay, dayStart } from "@/lib/dyeing/schedule";
import { moveBatches, scheduleFacts, tzOf } from "@/lib/dyeing/schedule-server";
import { groupWaiting } from "@/lib/dyeing/waiting-groups";
import { hasModule } from "@/lib/modules";
import { roleAllows } from "@/lib/roles";
import { memberRole } from "@/lib/roles-server";
import { isOrgBlocked } from "@/lib/subscription-block";
import { getAppUrl, sendSystemEmail } from "@/lib/system-mailer";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && addDay(v, 0) === v;
const num = (v: unknown) => Number(v ?? 0);
const PACE_DAYS = 180, MAX_AFTER = 60;

/** How long past first-time batches of dye lots took: from the day they were started to finished, and on to their first delivery. */
async function paceFacts(orgId: string, today: string, tz: number) {
  const local = (c: string) => sql.raw(`((${c} - make_interval(mins => ${Math.round(tz)}))::date)`);
  const [[set], past] = await Promise.all([
    db.select({ days: receivingSettings.daysAfterDyeing }).from(receivingSettings).where(eq(receivingSettings.orgId, orgId)).limit(1),
    db.execute(sql`select ${local("b.ended_at")} - ${local("b.started_at")} as dyed,
        (select min(d.delivery_date) from customer_delivery_lines l join customer_deliveries d on d.id = l.delivery_id where l.batch_id = b.id and d.status = 'Posted') - ${local("b.ended_at")} as out
      from process_batches b where b.org_id = ${orgId} and b.status = 'Done' and b.dye_lot_id is not null and b.rerun_of_id is null and b.rework_line_id is null
        and b.started_at is not null and b.ended_at >= ${addDay(today, -PACE_DAYS)}::date order by b.ended_at desc limit 500`).then(r => r.rows as { dyed: number | null; out: number | null }[]),
  ]);
  return { set: set?.days ?? null, pace: paceOf(set?.days ?? null, past.filter(p => p.dyed != null).map(p => ({ dyeToDone: num(p.dyed), doneToOut: p.out == null ? null : num(p.out) }))) };
}

const STATE = (p: Job["parts"][number]): PartState | null => {
  if (p.status === "Planned") return "planned";
  // Not passed while still in the bath or in finishing: held, because a top-up may still put it right.
  if (p.status === "Running") return p.quality === "Hold" || p.quality === "Failed" ? "held" : p.drained ? "finishing" : "dyeing";
  if (p.left <= 0.01) return null;   // delivered, or taken by a re-dye
  if (p.quality === "Failed") return "failed";
  if (p.quality === "Hold") return "held";
  return p.quality === "Passed" && !p.reportMissing ? "ready" : "check";
};

export async function lateForecast(orgId: string, today: unknown, tzRaw: unknown) {
  if (!isDay(today)) return fail("Choose a date.");
  const tz = tzOf(tzRaw), dayOf = (d: Date | null) => (d ? new Date(d.getTime() - tz * 60_000).toISOString().slice(0, 10) : null);
  const [facts, board, wcs, { set, pace }, forms] = await Promise.all([
    scheduleFacts(orgId, tz), jobBoard(orgId, false), db.select().from(workCentres).where(eq(workCentres.orgId, orgId)), paceFacts(orgId, today, tz),
    db.execute(sql`select dl.dye_lot_id, case when count(distinct r.grey_width_form) = 1 then min(r.grey_width_form) end as form from dye_lot_lines dl join lot_receiving r on r.lot_id = dl.lot_id
      where dl.org_id = ${orgId} group by 1`).then(r => new Map((r.rows as { dye_lot_id: string; form: string | null }[]).map(x => [x.dye_lot_id, x.form]))),
  ]);
  const wc = new Map(wcs.map(w => [w.id, w]));
  // A stoppage nobody has ended is not over: it is counted until the end of the next day, and no work is sent there.
  const now = Date.now(), stops = facts.stops.map(s => (s.open ? { ...s, end: Math.max(s.end, dayStart(addDay(s.start > now ? dayOf(new Date(s.start))! : today, 2), tz)) } : s));
  const down = new Set(facts.stops.filter(s => s.open && s.start <= now).map(s => s.workCentreId));
  // Once the bath is drained the machine is free, whatever is still being finished.
  const batches = facts.batches.map(b => (b.status === "Running" && b.drained ? { ...b, status: "Done" } : b));
  const machines: LateMachine[] = facts.machines.map(m => {
    const w = wc.get(m.id)!;
    return {
      id: m.id, name: m.name, hoursPerDay: m.hoursPerDay, units: m.units, cycleHours: m.cycleHours, maxLoad: m.maxLoad, minLoad: w.minLoad == null ? null : num(w.minLoad), depths: w.shadeDepths, form: w.fabricForm,
      down: down.has(m.id), changeoverMinutes: w.changeoverMinutes, dyes: (!w.steps?.length || w.steps.includes("dye")) && (!w.loadUom || w.loadUom.toLowerCase() === "kg"),
    };
  });
  const planned = new Map(facts.batches.map(b => [b.id, b]));
  const lots = board.jobs.filter(j => !j.isSample).flatMap((j): LateJob[] => {
    // Goods that came back have their own agreement; the date on the lot was for the first time.
    const first = j.parts.filter(p => !p.fromReturn && p.status !== "Cancelled"), made = first.filter(p => !p.rerun).reduce((s, p) => s + p.qty, 0);
    const parts = first.flatMap((p): LatePart[] => {
      const state = STATE(p), b = planned.get(p.id);
      return state ? [{ id: p.id, no: p.no, label: p.label, workCentreId: p.workCentreId, state, qty: p.status === "Done" ? p.left : p.qty, plannedDay: p.plannedStart, dyeDay: dayOf(p.startedAt), doneDay: dayOf(p.endedAt), hasFormula: p.hasFormula, short: b?.short ?? [], reportMissing: p.reportMissing }] : [];
    });
    const undyedKg = Math.max(0, Math.round((j.kg - made) * 100) / 100);
    if (!parts.length && undyedKg <= 0.01) return [];
    return [{
      key: `lot:${j.id}`, kind: "lot", href: `/supply-chain/dye-lots/${j.id}`, name: j.dyeLotNo, customer: j.partyName, shade: j.shade, colour: j.colour, depth: j.depth, form: forms.get(j.id) ?? null,
      kg: j.kg, due: j.expectedDate, labDipPending: j.labDipPending && parts.every(p => p.state === "planned"), undyedKg, parts,
    }];
  });
  const goods = groupWaiting(board.waiting).map((g): LateJob => ({
    key: `goods:${g.key}`, kind: "goods", href: "/supply-chain/my-work?role=planner", name: g.orders[0] ? `Order ${g.orders[0]}` : g.gatePasses[0] ? `Gate pass ${g.gatePasses[0]}` : "Received goods", customer: g.partyName, shade: g.shade ?? "No colour given",
    colour: g.colour, depth: g.depth, form: null, kg: g.kg, due: g.expectedDate, labDipPending: g.lines.some(l => l.order?.labDip === "pending" || (!!l.labNeed && l.approvalRule === "hold")), undyedKg: g.kg, parts: [],
  }));
  const orders = board.ordered.map((o): LateJob => ({
    key: `order:${o.id}`, kind: "order", href: `/supply-chain/customer-orders/${o.orderId}`, name: `Order ${o.customerRef ?? o.orderNo}`, customer: o.partyName, shade: o.shade, colour: o.colour, depth: o.depth, form: null,
    kg: o.toCome, due: o.expectedDate, labDipPending: o.labDip === "pending", undyedKg: o.toCome, parts: [],
  }));
  const out = forecast({ machines, batches, stops, jobs: [...lots, ...goods, ...orders], pace, today, tz, say: sayDay });
  return { ...out, today, pace, daysAfterDyeing: set };
}
export type LateForecast = Awaited<ReturnType<typeof lateForecast>>;

/**
 * Make one suggested change. It is worked out again first: a plan somebody else changed in the meantime may no longer be saved by it. Two
 * batches that change places both move or neither does.
 */
export async function applyFix(orgId: string, raw: { key?: unknown; moves?: unknown; today?: unknown; tz?: unknown }) {
  const moves = Array.isArray(raw?.moves) ? raw.moves as { id?: unknown; day?: unknown; workCentreId?: unknown }[] : [], sign = (ms: typeof moves) => ms.map(m => `${m?.id}|${m?.day}|${m?.workCentreId}`).sort().join();
  const found = (await lateForecast(orgId, raw?.today, raw?.tz)).jobs.find(j => j.key === raw?.key)?.fixes.find(x => x.moves.length && sign(x.moves) === sign(moves));
  if (!found) return fail("The plan has changed since this page was loaded, so this would no longer help. The dates below are up to date.");
  const ids = found.moves.map(m => m.id);
  const was = await db.select({ id: processBatches.id, day: processBatches.plannedStart, workCentreId: processBatches.workCentreId }).from(processBatches).where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, ids)));
  const { skipped } = await moveBatches(orgId, found.moves);
  if (!skipped) return { moved: ids.length };
  // One was started at that very moment. Put back whatever did move.
  for (const w of was) await db.update(processBatches).set({ plannedStart: w.day, workCentreId: w.workCentreId, updatedAt: new Date() }).where(and(eq(processBatches.orgId, orgId), eq(processBatches.id, w.id), eq(processBatches.status, "Planned")));
  return fail("One of the batches has just been started, so nothing was moved.");
}

/** Days needed after dyeing, as the dye house says it. Empty goes back to measuring. */
export async function saveDaysAfter(orgId: string, raw: unknown) {
  const days = raw === null || raw === "" || raw === undefined ? null : Number(raw);
  if (days !== null && !(Number.isInteger(days) && days >= 0 && days <= MAX_AFTER)) fail(`Give whole days, from 0 to ${MAX_AFTER}.`);
  await db.insert(receivingSettings).values({ orgId, daysAfterDyeing: days }).onConflictDoUpdate({ target: receivingSettings.orgId, set: { daysAfterDyeing: days } });
  return { daysAfterDyeing: days };
}

// ── the morning message ──

export async function myMessage(orgId: string, userId: string) {
  const [m] = await db.select({ hour: morningMessages.hour, timeZone: morningMessages.timeZone, lastSentOn: morningMessages.lastSentOn }).from(morningMessages).where(and(eq(morningMessages.orgId, orgId), eq(morningMessages.userId, userId))).limit(1);
  return m ?? null;
}
export async function setMyMessage(orgId: string, userId: string, raw: { hour?: unknown; timeZone?: unknown }) {
  const hour = Number(raw?.hour), timeZone = String(raw?.timeZone ?? "").slice(0, 64);
  if (!(MESSAGE_HOURS as readonly number[]).includes(hour)) fail("Choose the hour.");
  const at = clockIn(timeZone, new Date());
  if (!at) return fail("Your time zone was not understood.");
  // Switched on after today's hour: the first one comes tomorrow, not at once. And one already sent today is never sent again for a new hour.
  const lastSentOn = at.hour >= hour ? at.day : (await myMessage(orgId, userId))?.lastSentOn ?? null;
  await db.insert(morningMessages).values({ orgId, userId, hour, timeZone, lastSentOn }).onConflictDoUpdate({ target: [morningMessages.orgId, morningMessages.userId], set: { hour, timeZone, lastSentOn } });
  return myMessage(orgId, userId);
}
export async function stopMyMessage(orgId: string, userId: string) {
  await db.delete(morningMessages).where(and(eq(morningMessages.orgId, orgId), eq(morningMessages.userId, userId)));
  return null;
}

/** A view-only role may read the page, but not ask for the message: it could never switch it off again. */
export const mayChange = (custom: Awaited<ReturnType<typeof memberRole>>) => !custom || (roleAllows(custom, "manufacturing", "POST") && roleAllows(custom, "customer_stock", "POST"));

/** Access is checked again at sending: a person may have left, or been given another job, since they asked. */
async function mayStillRead(orgId: string, userId: string): Promise<string | null> {
  const [row] = await db.select({ email: users.email, status: users.status, role: userOrganisations.role, modules: organisations.enabledModules }).from(userOrganisations)
    .innerJoin(users, eq(users.id, userOrganisations.userId)).innerJoin(organisations, eq(organisations.id, userOrganisations.orgId))
    .where(and(eq(userOrganisations.orgId, orgId), eq(userOrganisations.userId, userId))).limit(1);
  if (!row?.email || row.status !== "Active" || !["company_admin", "super_admin", "company_user"].includes(row.role)) return null;
  if (!hasModule(row.modules, "customer_stock") || !hasModule(row.modules, "manufacturing")) return null;
  const custom = await memberRole(orgId, userId);
  if (custom && (!holds(custom.job, "plan") || !mayChange(custom))) return null;
  return row.email;
}

export type MorningRun = { due: number; sent: number; failed: number };
type Send = (m: { to: string; subject: string; html: string }) => Promise<void>;

/** The organisations where it is somebody's morning. Each is then done by itself, so a slow one holds nobody up. */
export async function morningOrgs(now = new Date()): Promise<string[]> {
  const all = await db.select().from(morningMessages);
  return [...new Set(all.filter(m => { const at = clockIn(m.timeZone, now); return at && isDue(m, at); }).map(m => m.orgId))];
}

/** Every hour: whoever's morning it is gets their message. Claimed before it is sent, so two runs at once send one; a failed one is tried again next hour. */
export async function runMorningMessages(now = new Date(), send: Send = sendSystemEmail, onlyOrg?: string): Promise<MorningRun> {
  const all = await db.select({ m: morningMessages, org: organisations.name, shown: organisations.displayName }).from(morningMessages).innerJoin(organisations, eq(organisations.id, morningMessages.orgId)).where(onlyOrg ? eq(morningMessages.orgId, onlyOrg) : undefined);
  const out: MorningRun = { due: 0, sent: 0, failed: 0 }, seen = new Map<string, Promise<LateForecast>>();
  for (const { m, org, shown } of all) {
    const at = clockIn(m.timeZone, now);
    if (!at || !isDue(m, at)) continue;
    out.due++;
    const [mine] = await db.update(morningMessages).set({ lastSentOn: at.day }).where(and(eq(morningMessages.id, m.id), or(isNull(morningMessages.lastSentOn), lt(morningMessages.lastSentOn, at.day)))).returning({ id: morningMessages.id });
    if (!mine) continue;
    try {
      const to = (await isOrgBlocked(m.orgId)) ? null : await mayStillRead(m.orgId, m.userId);
      if (!to) continue;
      const key = `${m.orgId}|${at.day}|${at.tz}`;
      if (!seen.has(key)) seen.set(key, lateForecast(m.orgId, at.day, at.tz) as Promise<LateForecast>);
      const message = morningMessage(await seen.get(key)!, shown || org, `${getAppUrl()}/supply-chain/late`);
      if (!message) continue;
      await send({ to, ...message });
      out.sent++;
    } catch (e: any) {
      out.failed++;
      console.error("[morning-message] failed", { orgId: m.orgId, id: m.id, e: String(e?.message ?? e) });
      await db.update(morningMessages).set({ lastSentOn: m.lastSentOn }).where(and(eq(morningMessages.id, m.id), eq(morningMessages.lastSentOn, at.day))).catch(x => console.error("[morning-message] could not put back", { id: m.id, x }));
    }
  }
  return out;
}
