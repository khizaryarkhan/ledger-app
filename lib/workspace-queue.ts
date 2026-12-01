/**
 * Workspace queue — the Collections Board arranged as "who do I deal with
 * today", one card per customer. Pure: it only re-reads what the Board already
 * knows, using the SAME next-action ladder (lib/next-action.ts), so the
 * Workspace can never disagree with the List view about what an invoice needs.
 *
 * Sections:
 *   now   — something needs a person today (best invoice rank >= NOW_RANK)
 *   done  — chased today; nothing more to do until the wake date
 *   wait  — waiting on the customer or an owner (has a wake date where known)
 *   idle  — nothing due yet
 *
 * COLLECTABLE vs BLOCKED. Overdue money is only worth chasing when a person can
 * act on it today. Money that is disputed, covered by a live commitment, held
 * for retention or with a colleague is BLOCKED: chasing it is noise at best and
 * a complaint at worst. The queue is ranked by what can be collected, not by
 * the raw balance.
 *
 * Money is never added across currencies: every total is a per-currency map.
 * (Only the ranking score adds them, as a unitless number, to put customers in
 * order; it is never shown.)
 *
 * Dates are YYYY-MM-DD strings compared as strings ("A date is a date").
 */
import { computeNextAction, NA_CADENCE_DAYS, type NextAction } from "@/lib/next-action";

export const WORKSPACE_NOW_RANK = 55;
const BROKEN_BAND_RANK = 88;      // "call" tier and above: broken commitment, reply, add email
const AGE_CAP_DAYS = 90;
const BROKEN_BOOST = 1.5;

export type Money = Record<string, number>;

export type WorkspaceInvoice = {
  id: string;
  custId: string;
  custName: string;
  projName: string | null;
  invoiceNumber: string;
  bal: number;
  currency: string;
  days: number;                    // days overdue (>0 = overdue)
  dueDate: string | null;          // YYYY-MM-DD
  email: string | null;
  stageLabel: string;
  promiseDate: string | null;      // stored field name; shown to people as a commitment date
  hasOpenDispute: boolean;
  escalatedToName: string | null;
  lastChaseDay: string | null;     // YYYY-MM-DD, viewer's local day of last outbound email/chase
  daysSinceChase: number | null;
  chaseCount: number;
  unreadReply: boolean;
};

export type WorkspaceSection = "now" | "done" | "wait" | "idle";

export type WorkspaceItem = { inv: WorkspaceInvoice; action: NextAction };

export type WakeInfo = {
  date: string | null;             // when it comes back, null when someone else drives it
  why: string;
  pct?: number;                    // progress through the wait, 4..100
};

export type InvoiceClass = "collect" | "disputed" | "committed" | "owner" | "held" | "notdue";

export type CollectInfo = {
  coll: Money;                     // overdue, and a person can act on it today
  disputed: Money;
  committed: Money;                // covered by a live commitment date
  withOwner: Money;                // escalated to a colleague
  held: Money;                     // retention: waiting for sign-off
  blocked: Money;                  // all four above, per currency
  collectIds: string[];            // invoice ids that are collectable
  oldest: number;                  // oldest collectable invoice, days overdue
  broken: boolean;                 // a collectable invoice whose commitment date has passed
  score: number;                   // ranking only, unitless
};

export type WorkspaceCustomer = {
  custId: string;
  name: string;
  section: WorkspaceSection;
  rank: number;
  band: number;                    // 2 = urgent, 1 = needs you, 0 = everything else
  items: WorkspaceItem[];          // most urgent first
  total: Money;                    // everything open, per currency
  ci: CollectInfo;
  top: NextAction;
  wake: WakeInfo | null;
};

export function addDaysYmd(ymd: string, n: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${String(t.getUTCFullYear()).padStart(4, "0")}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
}

export function diffDaysYmd(a: string, b: string): number {
  const p = (s: string) => { const [y, m, d] = s.split("-").map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((p(a) - p(b)) / 86_400_000);
}

function addTo(m: Money, ccy: string, v: number): void { m[ccy] = (m[ccy] ?? 0) + v; }
export function sumMoney(m: Money): number { return Object.values(m).reduce((s, v) => s + v, 0); }
export function mergeMoney(list: Money[]): Money {
  const out: Money = {};
  for (const m of list) for (const [c, v] of Object.entries(m)) addTo(out, c, v);
  return out;
}

export function actionFor(inv: WorkspaceInvoice, today: string): NextAction {
  return computeNextAction({
    days: inv.days,
    email: inv.email,
    promiseDate: inv.promiseDate,
    hasOpenDispute: inv.hasOpenDispute,
    stageLabel: inv.stageLabel,
    escalatedToName: inv.escalatedToName,
    daysSinceChase: inv.daysSinceChase,
    chaseCount: inv.chaseCount,
    unreadReply: inv.unreadReply,
    todayStr: today,
  });
}

/** Can a person do something useful about this invoice today? */
export function classifyInvoice(inv: WorkspaceInvoice, today: string): InvoiceClass {
  if (inv.days <= 0) return "notdue";
  if (inv.hasOpenDispute || inv.stageLabel === "Disputed") return "disputed";
  if (inv.promiseDate && inv.promiseDate >= today) return "committed";
  if (inv.stageLabel === "Escalated" && inv.escalatedToName) return "owner";
  if (inv.stageLabel === "Retention") return "held";
  return "collect";
}

export function collectInfo(invoices: WorkspaceInvoice[], today: string): CollectInfo {
  const o: CollectInfo = {
    coll: {}, disputed: {}, committed: {}, withOwner: {}, held: {}, blocked: {},
    collectIds: [], oldest: 0, broken: false, score: 0,
  };
  for (const inv of invoices) {
    const c = classifyInvoice(inv, today);
    if (c === "notdue") continue;
    if (c === "collect") {
      addTo(o.coll, inv.currency, inv.bal);
      o.collectIds.push(inv.id);
      o.oldest = Math.max(o.oldest, inv.days);
      if (inv.promiseDate && inv.promiseDate < today) o.broken = true;
      continue;
    }
    addTo(c === "disputed" ? o.disputed : c === "committed" ? o.committed : c === "owner" ? o.withOwner : o.held, inv.currency, inv.bal);
    addTo(o.blocked, inv.currency, inv.bal);
  }
  o.score = sumMoney(o.coll) * (1 + Math.min(o.oldest, AGE_CAP_DAYS) / AGE_CAP_DAYS) * (o.broken ? BROKEN_BOOST : 1);
  return o;
}

/** When a customer who needs nothing today comes back, and why. */
export function wakeFor(items: WorkspaceItem[], section: WorkspaceSection, today: string): WakeInfo | null {
  if (section === "now") return null;
  const lead = items[0];
  const committed = items.filter(i => i.inv.promiseDate && i.inv.promiseDate >= today);
  if (lead.action.type === "await" && lead.inv.promiseDate && lead.inv.promiseDate >= today) {
    const date = committed.map(i => i.inv.promiseDate as string).sort()[0];
    return { date: addDaysYmd(date, 1), why: "Check the money arrived" };
  }
  if (lead.inv.stageLabel === "Escalated" && lead.inv.escalatedToName) {
    return { date: null, why: `With ${lead.inv.escalatedToName}. They will update you` };
  }
  const chased = items.filter(i => i.inv.lastChaseDay).map(i => i.inv.lastChaseDay as string).sort().pop();
  if (chased && (lead.action.type === "await" || section === "done")) {
    const since = Math.max(0, diffDaysYmd(today, chased));
    return {
      date: addDaysYmd(chased, NA_CADENCE_DAYS),
      why: "Chase again if there is no reply",
      pct: Math.max(4, Math.min(100, (since / NA_CADENCE_DAYS) * 100)),
    };
  }
  if (section === "idle") {
    const due = items.map(i => i.inv.dueDate).filter((d): d is string => !!d && d >= today).sort()[0];
    if (due) return { date: due, why: "First invoice falls due" };
  }
  return null;
}

export function buildWorkspace(invoices: WorkspaceInvoice[], today: string): WorkspaceCustomer[] {
  const byCust = new Map<string, WorkspaceInvoice[]>();
  for (const inv of invoices) {
    const list = byCust.get(inv.custId);
    if (list) list.push(inv); else byCust.set(inv.custId, [inv]);
  }
  const out: WorkspaceCustomer[] = [];
  byCust.forEach((list, custId) => {
    const items = list
      .map(inv => ({ inv, action: actionFor(inv, today) }))
      .sort((a, b) => b.action.rank - a.action.rank || b.inv.bal - a.inv.bal);
    const top = items[0].action;
    const total: Money = {};
    for (const i of items) addTo(total, i.inv.currency, i.inv.bal);
    const chasedToday = items.some(i => i.inv.lastChaseDay === today);
    const section: WorkspaceSection =
      top.rank >= WORKSPACE_NOW_RANK ? "now"
      : chasedToday ? "done"
      : top.rank > 0 ? "wait"
      : "idle";
    out.push({
      custId, name: items[0].inv.custName, section, rank: top.rank,
      band: top.rank >= BROKEN_BAND_RANK ? 2 : top.rank >= WORKSPACE_NOW_RANK ? 1 : 0,
      items, total, top, ci: collectInfo(list, today), wake: wakeFor(items, section, today),
    });
  });
  const order: Record<WorkspaceSection, number> = { now: 0, done: 1, wait: 2, idle: 3 };
  return out.sort((a, b) =>
    order[a.section] - order[b.section] || b.band - a.band || b.ci.score - a.ci.score
    || b.rank - a.rank || sumMoney(b.total) - sumMoney(a.total) || a.name.localeCompare(b.name));
}

export type ComingKind = "commitment" | "chase" | "due";

export type ComingEvent = {
  date: string;
  custId: string;
  name: string;
  kind: ComingKind;
  amount: Money;
  count: number;
};

const COMING_ORDER: Record<ComingKind, number> = { commitment: 0, chase: 1, due: 2 };

export type ComingRow =
  | { type: "single"; event: ComingEvent }
  | { type: "chases"; date: string; events: ComingEvent[]; amount: Money };

/**
 * Collapses same-day "chase again" events into one row so a big book does not
 * bury commitments and due dates under dozens of identical lines. A day with a
 * single chase stays a plain row. Order of the input is kept.
 */
export function groupComingUp(events: ComingEvent[]): ComingRow[] {
  const chasesByDate = new Map<string, ComingEvent[]>();
  for (const e of events) {
    if (e.kind === "chase") chasesByDate.set(e.date, [...(chasesByDate.get(e.date) ?? []), e]);
  }
  const rows: ComingRow[] = [];
  const emitted = new Set<string>();
  for (const e of events) {
    const same = e.kind === "chase" ? chasesByDate.get(e.date) ?? [] : [];
    if (e.kind !== "chase" || same.length < 2) { rows.push({ type: "single", event: e }); continue; }
    if (emitted.has(e.date)) continue;
    emitted.add(e.date);
    rows.push({ type: "chases", date: e.date, events: same, amount: mergeMoney(same.map(x => x.amount)) });
  }
  return rows;
}

/**
 * The next days as real events a person can open: a commitment date to check,
 * a chase that comes due again, an invoice about to fall due. Disputed invoices
 * schedule nothing. Today is included, so nothing due today is missed.
 */
export function comingUp(customers: WorkspaceCustomer[], today: string, days = 7): ComingEvent[] {
  const end = addDaysYmd(today, days);
  const events: ComingEvent[] = [];
  for (const c of customers) {
    const commit = new Map<string, { amount: Money; count: number }>();
    const due = new Map<string, { amount: Money; count: number }>();
    const bump = (m: Map<string, { amount: Money; count: number }>, date: string, inv: WorkspaceInvoice) => {
      const e = m.get(date) ?? { amount: {}, count: 0 };
      addTo(e.amount, inv.currency, inv.bal); e.count++; m.set(date, e);
    };
    for (const { inv } of c.items) {
      if (inv.hasOpenDispute || inv.stageLabel === "Disputed") continue;
      if (inv.promiseDate && inv.promiseDate >= today && inv.promiseDate <= end) bump(commit, inv.promiseDate, inv);
      else if (inv.days <= 0 && inv.dueDate && inv.dueDate >= today && inv.dueDate <= end) bump(due, inv.dueDate, inv);
    }
    commit.forEach((e, date) => events.push({ date, custId: c.custId, name: c.name, kind: "commitment", amount: e.amount, count: e.count }));
    due.forEach((e, date) => events.push({ date, custId: c.custId, name: c.name, kind: "due", amount: e.amount, count: e.count }));
    if (c.wake?.pct !== undefined && c.wake.date && c.wake.date >= today && c.wake.date <= end) {
      const amount = sumMoney(c.ci.coll) > 0 ? c.ci.coll : c.total;
      events.push({ date: c.wake.date, custId: c.custId, name: c.name, kind: "chase", amount, count: c.items.length });
    }
  }
  return events.sort((a, b) => a.date.localeCompare(b.date) || COMING_ORDER[a.kind] - COMING_ORDER[b.kind] || a.name.localeCompare(b.name));
}

/**
 * Customers who only need a plain reminder: their top action is an email and
 * they have collectable invoices with an address. Sending them together is one
 * confirmed step instead of one trip per customer.
 */
export function batchCandidates(customers: WorkspaceCustomer[]): { custIds: string[]; invoiceIds: string[]; amount: Money } {
  const custIds: string[] = [];
  const invoiceIds: string[] = [];
  const amounts: Money[] = [];
  for (const c of customers) {
    if (c.section !== "now" || c.top.type !== "email") continue;
    const ids = c.items.filter(i => c.ci.collectIds.includes(i.inv.id) && i.inv.email).map(i => i.inv);
    if (ids.length === 0) continue;
    custIds.push(c.custId);
    const m: Money = {};
    for (const inv of ids) { invoiceIds.push(inv.id); addTo(m, inv.currency, inv.bal); }
    amounts.push(m);
  }
  return { custIds, invoiceIds, amount: mergeMoney(amounts) };
}
