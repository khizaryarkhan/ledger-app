/**
 * Service rates: the db half of lib/dyeing/rates.ts. Rules for what a customer is charged for the work done on goods they own.
 * Reads items and customers and writes service_rates only. It never touches the ledger (the invoice itself is made in
 * lib/accounting/delivery-invoice.ts). Every query is scoped to the organisation.
 */

import { db } from "@/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import { apItems, parties, serviceRates } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { itemCanBeSold, kindOf } from "@/lib/inventory/item-kinds";
import { rateError, workError, type RateRule } from "@/lib/dyeing/rates";

const num = (v: unknown) => Number(v ?? 0);
const fail = (m: string): never => { throw new LedgerValidationError(m); };
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && uuidRe.test(v);
const isDup = (e: any) => String(e?.code ?? e?.cause?.code ?? "") === "23505" || /duplicate key/i.test(String(e?.message ?? ""));

export type RateInput = { partyId?: unknown; goodsItemId?: unknown; colour?: unknown; depth?: unknown; process?: unknown; serviceItemId?: unknown; basis?: unknown; rate?: unknown; minCharge?: unknown; note?: unknown; status?: unknown };

export async function listRates(orgId: string) {
  const rows = await db.select().from(serviceRates).where(eq(serviceRates.orgId, orgId)).orderBy(asc(serviceRates.createdAt));
  const ids = [...new Set(rows.flatMap(r => [r.partyId, r.goodsItemId, r.serviceItemId]).filter((x): x is string => !!x))];
  const names = new Map<string, string>();
  if (ids.length) {
    for (const i of await db.select({ id: apItems.id, name: apItems.name }).from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, ids)))) names.set(i.id, i.name);
    for (const p of await db.select({ id: parties.id, name: parties.name }).from(parties).where(and(eq(parties.orgId, orgId), inArray(parties.id, ids)))) names.set(p.id, p.name);
  }
  return rows.map(r => ({
    id: r.id, partyId: r.partyId, partyName: r.partyId ? names.get(r.partyId) ?? null : null,
    goodsItemId: r.goodsItemId, goodsName: r.goodsItemId ? names.get(r.goodsItemId) ?? null : null,
    colour: r.colour, depth: r.depth, process: r.process, serviceItemId: r.serviceItemId, serviceName: names.get(r.serviceItemId) ?? null,
    basis: r.basis, rate: num(r.rate), minCharge: r.minCharge == null ? null : num(r.minCharge), status: r.status, note: r.note,
  }));
}

/** The active rules as the pure planner wants them. */
export async function activeRules(orgId: string): Promise<RateRule[]> {
  const rows = await db.select().from(serviceRates).where(and(eq(serviceRates.orgId, orgId), eq(serviceRates.status, "Active")));
  return rows.map(r => ({ id: r.id, partyId: r.partyId, goodsItemId: r.goodsItemId, colour: r.colour, depth: r.depth, process: r.process, serviceItemId: r.serviceItemId, basis: r.basis as RateRule["basis"], rate: num(r.rate), minCharge: r.minCharge == null ? null : num(r.minCharge) }));
}

/** A service item must exist here, must NOT be a stocked item (billing it must never move stock), must be sellable and have an income account. */
async function checkServiceItem(orgId: string, id: unknown): Promise<string> {
  if (!isUuid(id)) return fail("Choose the service to bill.");
  const [it] = await db.select().from(apItems).where(and(eq(apItems.id, String(id)), eq(apItems.orgId, orgId))).limit(1);
  if (!it) return fail("That service item was not found.");
  if (kindOf(it.productType).tracked) fail(`${it.name} is a stocked item. Bill a service or other non-stock item, so invoicing never moves stock.`);
  if (!itemCanBeSold(it)) fail(`${it.name} cannot be sold.`);
  if (!it.incomeAccountId) fail(`${it.name} has no income account. Set one on the item first.`);
  return it.id;
}

async function checkScope(orgId: string, partyId: unknown, goodsItemId: unknown) {
  let party: string | null = null, goods: string | null = null;
  if (partyId) {
    if (!isUuid(partyId)) fail("That customer is not valid.");
    const [p] = await db.select({ id: parties.id }).from(parties).where(and(eq(parties.id, String(partyId)), eq(parties.orgId, orgId), eq(parties.partyType, "customer"))).limit(1);
    if (!p) fail("That customer was not found.");
    party = String(partyId);
  }
  if (goodsItemId) {
    if (!isUuid(goodsItemId)) fail("Those goods are not valid.");
    const [g] = await db.select({ id: apItems.id }).from(apItems).where(and(eq(apItems.id, String(goodsItemId)), eq(apItems.orgId, orgId))).limit(1);
    if (!g) fail("Those goods were not found.");
    goods = String(goodsItemId);
  }
  return { party, goods };
}

const DUP = "An active rate for that customer, goods and kind of work already exists. Edit it, or make it inactive first.";
/** The kind of work on a rule, checked. A field left out keeps what is stored. */
function checkWork(i: RateInput, cur?: { colour: string | null; depth: string | null; process: string | null }) {
  const pick = (k: "colour" | "depth" | "process") => (i[k] === undefined ? cur?.[k] ?? null : i[k] ? String(i[k]) : null);
  const work = { colour: pick("colour"), depth: pick("depth"), process: pick("process") };
  const why = workError(work);
  if (why) fail(why);
  return work;
}

const parse = (i: RateInput) => ({
  basis: i.basis, rate: i.rate === "" || i.rate == null ? NaN : Number(i.rate),
  minCharge: i.minCharge === "" || i.minCharge == null ? null : Number(i.minCharge),
});

export async function createRate(orgId: string, input: RateInput) {
  // A new rule defaults to the quantity delivered, the same default the column has.
  const p = parse({ ...input, basis: input.basis == null || input.basis === "" ? "qty_out" : input.basis });
  const why = rateError(p);
  if (why) fail(why);
  const serviceItemId = await checkServiceItem(orgId, input.serviceItemId);
  const { party, goods } = await checkScope(orgId, input.partyId, input.goodsItemId);
  const work = checkWork(input);
  try {
    const [row] = await db.insert(serviceRates).values({
      orgId, partyId: party, goodsItemId: goods, ...work, serviceItemId, basis: String(p.basis), rate: String(p.rate), minCharge: p.minCharge == null ? null : p.minCharge.toFixed(2),
      note: input.note ? String(input.note).trim().slice(0, 255) : null,
    }).returning({ id: serviceRates.id });
    return { id: row.id };
  } catch (e) { if (isDup(e)) fail(DUP); throw e; }
}

export async function updateRate(orgId: string, id: string, input: RateInput) {
  if (!isUuid(id)) fail("Rate not found.");
  const [cur] = await db.select().from(serviceRates).where(and(eq(serviceRates.id, id), eq(serviceRates.orgId, orgId))).limit(1);
  if (!cur) return fail("Rate not found.");
  const p = parse({ basis: input.basis ?? cur.basis, rate: input.rate ?? cur.rate, minCharge: input.minCharge === undefined ? cur.minCharge : input.minCharge });
  const why = rateError(p);
  if (why) fail(why);
  const serviceItemId = input.serviceItemId === undefined ? cur.serviceItemId : await checkServiceItem(orgId, input.serviceItemId);
  const scope = await checkScope(orgId, input.partyId === undefined ? cur.partyId : input.partyId, input.goodsItemId === undefined ? cur.goodsItemId : input.goodsItemId);
  const work = checkWork(input, cur);
  const status = input.status === undefined ? cur.status : input.status;
  if (status !== "Active" && status !== "Inactive") fail("Status is Active or Inactive.");
  try {
    await db.update(serviceRates).set({
      partyId: scope.party, goodsItemId: scope.goods, ...work, serviceItemId, basis: String(p.basis), rate: String(p.rate), minCharge: p.minCharge == null ? null : p.minCharge.toFixed(2),
      status: String(status), note: input.note === undefined ? cur.note : (input.note ? String(input.note).trim().slice(0, 255) : null), updatedAt: new Date(),
    }).where(and(eq(serviceRates.id, id), eq(serviceRates.orgId, orgId)));
    return { id };
  } catch (e) { if (isDup(e)) fail(DUP); throw e; }
}

/** A rule is only a price list entry: invoices keep their own copy of what they charged, so deleting one changes no invoice. */
export async function deleteRate(orgId: string, id: string) {
  if (!isUuid(id)) fail("Rate not found.");
  const gone = await db.delete(serviceRates).where(and(eq(serviceRates.id, id), eq(serviceRates.orgId, orgId))).returning({ id: serviceRates.id });
  if (!gone.length) fail("Rate not found.");
  return { id };
}
