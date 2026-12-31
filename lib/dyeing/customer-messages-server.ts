/**
 * Messages with a dyeing customer, database half. The customer's side is reached only through `windowByToken` (customer-window-server.ts), so the
 * organisation and the customer always come from the window. Every field that goes out is listed by hand.
 */

import { db } from "@/db";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { customerMessages, dyeOrders, parties } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { requireExporter } from "@/lib/dyeing/shades-server";
import { windowState, type WindowKey } from "@/lib/dyeing/customer-window-server";
import { NAME_MAX, readAuthor, readMessage, type ChatMessage, type OpenThread } from "@/lib/dyeing/customer-messages";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const KEEP = 300;

async function messagesOf(orgId: string, partyId: string): Promise<ChatMessage[]> {
  const rows = await db.select({
    id: customerMessages.id, orderId: customerMessages.orderId, fromCustomer: customerMessages.fromCustomer, author: customerMessages.author,
    aboutColour: customerMessages.aboutColour, body: customerMessages.body, at: customerMessages.createdAt,
  }).from(customerMessages).where(and(eq(customerMessages.orgId, orgId), eq(customerMessages.partyId, partyId))).orderBy(desc(customerMessages.createdAt), desc(customerMessages.id)).limit(KEEP);
  return rows.reverse().map(r => ({ ...r, at: r.at.toISOString() }));
}

type Written = { orgId: string; partyId: string; orderId: string | null; fromCustomer: boolean; author: string; userId: string | null; aboutColour: boolean; body: string };
/** One statement checks that the order is this customer's own and writes. */
const insert = (w: Written) => db.execute(sql`insert into customer_messages (org_id, party_id, order_id, from_customer, author, user_id, about_colour, body)
  select ${w.orgId}::uuid, ${w.partyId}::uuid, ${w.orderId}::uuid, ${w.fromCustomer}, ${w.author}, ${w.userId}::uuid, ${w.aboutColour}, ${w.body}
  where ${w.orderId}::uuid is null or exists (select 1 from dye_orders o where o.id = ${w.orderId}::uuid and o.org_id = ${w.orgId}::uuid and o.party_id = ${w.partyId}::uuid)
  returning id`);

// ── the customer's side ──

export const windowMessages = (key: WindowKey) => messagesOf(key.orgId, key.partyId);

export async function messageFromWindow(key: WindowKey, raw: unknown) {
  const got = readMessage(raw), who = readAuthor(raw);
  if ("error" in got) return fail(got.error);
  if ("error" in who) return fail(who.error);
  const done = await insert({ orgId: key.orgId, partyId: key.partyId, ...got.message, fromCustomer: true, author: who.author, userId: null });
  if (!done.rows.length) return fail("That order is not on your page any more. Reload it.");
  return { author: who.author, orderId: got.message.orderId };
}

// ── our side ──

const orderRef = sql<string | null>`coalesce(${dyeOrders.customerRef}, ${dyeOrders.orderNo})`;

export async function conversation(orgId: string, rawParty: unknown) {
  const partyId = await requireExporter(orgId, rawParty);
  const [state, messages, orders, open] = await Promise.all([
    windowState(orgId, partyId), messagesOf(orgId, partyId),
    db.select({ id: dyeOrders.id, ref: orderRef, orderNo: dyeOrders.orderNo, status: dyeOrders.status }).from(dyeOrders).where(and(eq(dyeOrders.orgId, orgId), eq(dyeOrders.partyId, partyId))).orderBy(desc(dyeOrders.orderDate), desc(dyeOrders.createdAt)).limit(100),
    db.select({ id: customerMessages.id }).from(customerMessages).where(and(eq(customerMessages.orgId, orgId), eq(customerMessages.partyId, partyId), eq(customerMessages.fromCustomer, true), isNull(customerMessages.answeredAt))),
  ]);
  return { partyId, partyName: state.partyName, live: !!state.window?.live, messages, waiting: open.map(o => o.id), orders: orders.map(o => ({ id: o.id, ref: o.ref ?? o.orderNo, live: o.status !== "Cancelled" })) };
}
export type Conversation = Awaited<ReturnType<typeof conversation>>;

/** Customer messages dealt with, up to the last one the person had on their screen: one that came in while they typed still waits. */
async function settle(orgId: string, partyId: string, orderId: string | null, upTo: unknown, userId: string | null) {
  if (!isUuid(upTo)) return;
  await db.execute(sql`update customer_messages m set answered_at = now(), answered_by = ${userId}::uuid from customer_messages seen
    where seen.id = ${upTo}::uuid and seen.org_id = ${orgId}::uuid and seen.party_id = ${partyId}::uuid
      and m.org_id = seen.org_id and m.party_id = seen.party_id and m.order_id is not distinct from ${orderId}::uuid
      and m.from_customer and m.answered_at is null and m.created_at <= seen.created_at`);
}

export async function replyToCustomer(orgId: string, rawParty: unknown, raw: any, by: { id: string | null; name: string | null }) {
  const partyId = await requireExporter(orgId, rawParty), got = readMessage(raw);
  if ("error" in got) return fail(got.error);
  const done = await insert({ orgId, partyId, ...got.message, aboutColour: false, fromCustomer: false, author: (by.name?.trim() || "The dye house").slice(0, NAME_MAX), userId: by.id });
  if (!done.rows.length) return fail("That order does not belong to this customer.");
  await settle(orgId, partyId, got.message.orderId, raw?.upTo, by.id);
  return { partyId, orderId: got.message.orderId, body: got.message.body };
}

/** Read, and nothing to say back. */
export async function noReplyNeeded(orgId: string, rawParty: unknown, raw: any, userId: string | null) {
  const partyId = await requireExporter(orgId, rawParty), orderId = raw?.orderId ?? null;
  if ((orderId !== null && !isUuid(orderId)) || !isUuid(raw?.upTo)) return fail("Reload the conversation and try again.");
  await settle(orgId, partyId, orderId, raw.upTo, userId);
  return { done: true };
}

/** For My Work: every conversation where a customer waits for an answer. */
export async function openThreads(orgId: string): Promise<OpenThread[]> {
  const rows = await db.select({
    partyId: customerMessages.partyId, partyName: parties.name, orderId: customerMessages.orderId, orderRef,
    count: sql<number>`count(*)::int`, colour: sql<boolean>`bool_or(${customerMessages.aboutColour})`, other: sql<boolean>`bool_or(not ${customerMessages.aboutColour})`,
    hours: sql<number>`floor(extract(epoch from now() - min(${customerMessages.createdAt})) / 3600)::int`,
    last: sql<string>`(array_agg(${customerMessages.body} order by ${customerMessages.createdAt} desc))[1]`,
  }).from(customerMessages).innerJoin(parties, and(eq(parties.id, customerMessages.partyId), eq(parties.orgId, customerMessages.orgId))).leftJoin(dyeOrders, eq(dyeOrders.id, customerMessages.orderId))
    .where(and(eq(customerMessages.orgId, orgId), eq(customerMessages.fromCustomer, true), isNull(customerMessages.answeredAt)))
    .groupBy(customerMessages.partyId, parties.name, customerMessages.orderId, dyeOrders.customerRef, dyeOrders.orderNo);
  return rows;
}
