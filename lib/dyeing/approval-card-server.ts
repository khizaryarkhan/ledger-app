/** Current colour approvals as receiving needs them, and the card that names one. Reads only, except giving a card a new code. */

import { randomUUID } from "crypto";
import { db } from "@/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { apItems, colourApprovalFabrics, colourApprovals, fabricTests, labDips, parties, receivingSettings, shades } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { readCard, ruleOf } from "@/lib/dyeing/approval-gate";
import { colourRef } from "@/lib/dyeing/shades";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** Every fabric this customer has approved in a shade. `gsm` is the lab's figure for the main fabric's sample. */
export async function approvedFabrics(orgId: string, partyId: string) {
  const rows = await db.select({ approvalId: colourApprovals.id, approvalNo: colourApprovals.approvalNo, shadeId: colourApprovalFabrics.shadeId, itemId: colourApprovalFabrics.itemId, mainId: colourApprovals.itemId, sampleId: labDips.sampleId })
    .from(colourApprovalFabrics).innerJoin(colourApprovals, eq(colourApprovals.id, colourApprovalFabrics.approvalId)).leftJoin(labDips, eq(labDips.id, colourApprovals.dipId))
    .where(and(eq(colourApprovalFabrics.orgId, orgId), eq(colourApprovals.partyId, partyId), isNull(colourApprovals.withdrawnOn)));
  const samples = [...new Set(rows.map(r => r.sampleId).filter(Boolean))] as string[];
  const tests = samples.length ? await db.select({ sampleId: fabricTests.sampleId, figures: fabricTests.figures }).from(fabricTests)
    .where(and(eq(fabricTests.orgId, orgId), inArray(fabricTests.sampleId, samples))).orderBy(fabricTests.revision) : [];
  const gsm = new Map(tests.flatMap(t => { const g = Number((t.figures as { gsm?: unknown } | null)?.gsm); return g ? [[t.sampleId, g] as const] : []; }));   // the last one weighed wins: a later test may be of something else
  return rows.map(r => ({ approvalId: r.approvalId, approvalNo: r.approvalNo, shadeId: r.shadeId, itemId: r.itemId, gsm: r.itemId === r.mainId ? gsm.get(r.sampleId) ?? null : null }));
}
export type ApprovedFabric = Awaited<ReturnType<typeof approvedFabrics>>[number];

/** "shade|fabric" of every pair a current approval covers. */
export async function approvedPairs(orgId: string, shadeIds: string[]) {
  const ids = [...new Set(shadeIds)];
  const rows = ids.length ? await db.select({ shadeId: colourApprovalFabrics.shadeId, itemId: colourApprovalFabrics.itemId, no: colourApprovals.approvalNo }).from(colourApprovalFabrics)
    .innerJoin(colourApprovals, eq(colourApprovals.id, colourApprovalFabrics.approvalId))
    .where(and(eq(colourApprovalFabrics.orgId, orgId), inArray(colourApprovalFabrics.shadeId, ids), isNull(colourApprovals.withdrawnOn))) : [];
  return new Map(rows.map(r => [`${r.shadeId}|${r.itemId}`, r.no]));
}

/** How firmly fabric with no approved shade waits, and the processes that need a lab dip (null = every dyeing process). */
export async function gateSettings(orgId: string) {
  const [r] = await db.select({ rule: receivingSettings.approvalRule, listed: receivingSettings.labDipProcesses }).from(receivingSettings).where(eq(receivingSettings.orgId, orgId)).limit(1);
  return { rule: ruleOf(r?.rule), listed: r?.listed ?? null };
}

/** Lots the lab has tested. */
export async function testedLots(orgId: string, lotIds: string[]) {
  const rows = lotIds.length ? await db.selectDistinct({ lotId: fabricTests.lotId }).from(fabricTests).where(and(eq(fabricTests.orgId, orgId), inArray(fabricTests.lotId, lotIds))) : [];
  return new Set(rows.map(r => r.lotId));
}

const cardFields = { a: colourApprovals, partyName: parties.name, shade: shades, fabric: apItems.name };
const cards = () => db.select(cardFields).from(colourApprovals).innerJoin(parties, eq(parties.id, colourApprovals.partyId))
  .innerJoin(shades, eq(shades.id, colourApprovals.shadeId)).innerJoin(apItems, eq(apItems.id, colourApprovals.itemId));

/** The approval a scanned or typed card names, inside this organisation only: a card of another dye house is simply not found. */
export async function findCard(orgId: string, raw: unknown) {
  const card = readCard(raw);
  if (!card) return fail("Scan the card, or type the approval number on it.");
  const [r] = await cards().where(and(eq(colourApprovals.orgId, orgId), "code" in card ? eq(colourApprovals.cardCode, card.code) : sql`lower(${colourApprovals.approvalNo}) = lower(${card.no})`)).limit(1);
  if (!r) return fail("code" in card ? "This card was not found. It may have been replaced by a newer card." : `There is no approval ${card.no}.`);
  if (r.a.withdrawnOn) fail(`${r.a.approvalNo} for ${r.shade.name} was withdrawn: ${r.a.withdrawnReason}. Receive the goods without it.`);
  return { approvalId: r.a.id, approvalNo: r.a.approvalNo, partyId: r.a.partyId, partyName: r.partyName, shadeId: r.a.shadeId, shade: r.shade.name, itemId: r.a.itemId, fabric: r.fabric };
}
export type FoundCard = Awaited<ReturnType<typeof findCard>>;

/** What is printed on the card. Never the formula. */
export async function cardToPrint(orgId: string, id: string) {
  const [r] = isUuid(id) ? await cards().where(and(eq(colourApprovals.orgId, orgId), eq(colourApprovals.id, id))).limit(1) : [];
  if (!r) return fail("Colour approval not found.");
  if (r.a.withdrawnOn) fail(`${r.a.approvalNo} was withdrawn, so it has no card.`);
  const covers = await db.select({ name: apItems.name }).from(colourApprovalFabrics).innerJoin(apItems, eq(apItems.id, colourApprovalFabrics.itemId))
    .where(and(eq(colourApprovalFabrics.orgId, orgId), eq(colourApprovalFabrics.approvalId, id), sql`${colourApprovalFabrics.itemId} <> ${r.a.itemId}`));
  return { approvalNo: r.a.approvalNo, partyName: r.partyName, shade: r.shade.name, colourRef: colourRef(r.shade), fabric: r.fabric, covers: covers.map(c => c.name), approvedOn: r.a.approvedOn, code: r.a.cardCode };
}
export type PrintCard = Awaited<ReturnType<typeof cardToPrint>>;

/** A lost card: the approval gets a new code, and every card printed before stops working. */
export async function newCardCode(orgId: string, id: string) {
  const [r] = isUuid(id) ? await db.update(colourApprovals).set({ cardCode: randomUUID().replace(/-/g, "") })
    .where(and(eq(colourApprovals.orgId, orgId), eq(colourApprovals.id, id), isNull(colourApprovals.withdrawnOn))).returning({ approvalNo: colourApprovals.approvalNo }) : [];
  return r ?? fail("Colour approval not found, or it was withdrawn.");
}
