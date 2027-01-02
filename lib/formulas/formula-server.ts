/**
 * Formulas, trials and putting a formula on a machine load: the db half of lib/formulas/formula.ts.
 *
 * neon-http has no transactions, so each write validates everything first, then writes; a replace of a formula's lines
 * puts the old lines back if the new ones fail. Every query is scoped to the organisation.
 */

import { db } from "@/db";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { apItems, formulaLines, formulaTrials, formulas, inventoryLots, parties, processBatchLots, processBatches, workCentres } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { nextDocNumber } from "@/lib/accounting/numbering";
import { kindOf } from "@/lib/inventory/item-kinds";
import { allocatedByLot } from "@/lib/inventory/valuation";
import { fefoOrder } from "@/lib/inventory/allocation";
import { roundQty } from "@/lib/inventory/round";
import {
  attachError, canEditFormula, isTrialDecision, lineErrors, nextVersion, scaleFormula, statusChangeError,
  type FormulaLineInput, type FormulaSnapshot,
} from "@/lib/formulas/formula";

const num = (v: unknown) => Number(v ?? 0);
const fail = (m: string): never => { throw new LedgerValidationError(m); };
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (v: unknown): v is string => typeof v === "string" && uuidRe.test(v);
const str = (v: unknown, n: number) => (v == null || String(v).trim() === "" ? null : String(v).trim().slice(0, n));
/** A real calendar day, read from its parts (never through Date, which would shift it by timezone). */
function isDay(v: unknown): v is string {
  const m = typeof v === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(v) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dim = [31, y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= dim;
}
const isDup = (e: any) => String(e?.code ?? e?.cause?.code ?? "") === "23505" || /duplicate key/i.test(String(e?.message ?? ""));

export type FormulaInput = {
  code?: string | null; name?: string; partyId?: string | null; itemId?: string | null; baseMaterial?: string | null;
  reference?: string | null; mediumRatio?: number | string | null; processNotes?: string | null; lines?: FormulaLineInput[];
};

function cleanLines(raw: unknown): FormulaLineInput[] {
  if (!Array.isArray(raw)) return fail("Add at least one ingredient.");
  if (raw.length > 200) fail("That is too many ingredients.");
  return raw.map((l: any, i) => ({
    itemId: String(l?.itemId ?? ""), basis: String(l?.basis ?? ""), amount: Number(l?.amount),
    unit: str(l?.unit, 16), step: str(l?.step, 64), sortOrder: Number.isInteger(l?.sortOrder) ? l.sortOrder : i, note: str(l?.note, 255),
  }));
}
function ratioOf(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  if (!(Number.isFinite(n) && n > 0 && n <= 100000)) fail("The liquor ratio must be more than zero.");
  return roundQty(n);
}

/** Items must exist in this organisation and be stocked (an ingredient is weighed out of stock). */
export async function checkItems(orgId: string, ids: string[]): Promise<Map<string, { name: string; baseUom: string | null }>> {
  const unique = [...new Set(ids)];
  if (unique.some(x => !isUuid(x))) fail("One of the ingredients is not valid.");
  const rows = unique.length ? await db.select({ id: apItems.id, name: apItems.name, baseUom: apItems.baseUom, productType: apItems.productType })
    .from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, unique))) : [];
  const by = new Map(rows.map(r => [r.id, r]));
  const facts = new Map<string, { name: string; baseUom: string | null }>();
  for (const id of unique) {
    const r = by.get(id);
    if (!r) return fail("One of the ingredients was not found.");
    if (!kindOf(r!.productType).tracked) fail(`${r!.name} is not a stocked item, so it cannot be weighed out. Choose a stocked item.`);
    facts.set(id, { name: r!.name, baseUom: r!.baseUom });
  }
  return facts;
}

async function checkParty(orgId: string, id: string | null | undefined) {
  if (!id) return null;
  if (!isUuid(id)) fail("That customer is not valid.");
  const [p] = await db.select({ id: parties.id }).from(parties).where(and(eq(parties.orgId, orgId), eq(parties.id, id))).limit(1);
  if (!p) fail("That customer was not found.");
  return id;
}
async function checkProduct(orgId: string, id: string | null | undefined) {
  if (!id) return null;
  if (!isUuid(id)) fail("That item is not valid.");
  const [p] = await db.select({ id: apItems.id }).from(apItems).where(and(eq(apItems.orgId, orgId), eq(apItems.id, id))).limit(1);
  if (!p) fail("That item was not found.");
  return id;
}

async function insertLines(orgId: string, formulaId: string, lines: FormulaLineInput[]) {
  if (!lines.length) return;
  await db.insert(formulaLines).values(lines.map((l, i) => ({
    orgId, formulaId, itemId: l.itemId, basis: l.basis, amount: String(roundQty(l.amount)), unit: l.unit ?? null,
    step: l.step ?? null, sortOrder: l.sortOrder ?? i, note: l.note ?? null,
  })));
}

export async function listFormulas(orgId: string, f: { status?: string | null; partyId?: string | null; q?: string | null } = {}) {
  const conds = [eq(formulas.orgId, orgId)];
  if (f.status) conds.push(eq(formulas.status, f.status));
  if (f.partyId && isUuid(f.partyId)) conds.push(eq(formulas.partyId, f.partyId));
  if (f.q?.trim()) {
    const q = `%${f.q.trim().replace(/[%_]/g, m => `\\${m}`)}%`;
    conds.push(sql`(${formulas.code} ilike ${q} or ${formulas.name} ilike ${q} or ${formulas.reference} ilike ${q})`);
  }
  const rows = await db.select({
    id: formulas.id, code: formulas.code, version: formulas.version, name: formulas.name, status: formulas.status,
    partyId: formulas.partyId, partyName: parties.name, itemId: formulas.itemId, baseMaterial: formulas.baseMaterial, reference: formulas.reference,
    mediumRatio: formulas.mediumRatio, approvedAt: formulas.approvedAt, updatedAt: formulas.updatedAt,
    fromDip: sql<boolean>`exists(select 1 from lab_dips ld where ld.formula_id = ${formulas.id})`,
    lineCount: sql<number>`(select count(*)::int from formula_lines fl where fl.formula_id = ${formulas.id})`,
    trialCount: sql<number>`(select count(*)::int from formula_trials ft where ft.formula_id = ${formulas.id})`,
    latestTrial: sql<string | null>`(select ft.decision from formula_trials ft where ft.formula_id = ${formulas.id} order by ft.created_at desc limit 1)`,
    loadCount: sql<number>`(select count(*)::int from process_batches pb where pb.formula_id = ${formulas.id})`,
  }).from(formulas).leftJoin(parties, eq(parties.id, formulas.partyId))
    .where(and(...conds)).orderBy(asc(formulas.code), desc(formulas.version)).limit(1000);
  return rows.map(r => ({ ...r, mediumRatio: r.mediumRatio == null ? null : num(r.mediumRatio) }));
}

export async function getFormula(orgId: string, id: string) {
  if (!isUuid(id)) fail("Formula not found.");
  const [f] = await db.select().from(formulas).where(and(eq(formulas.id, id), eq(formulas.orgId, orgId))).limit(1);
  if (!f) return fail("Formula not found.");
  const [lines, trials, versions, partyRow] = await Promise.all([
    db.select({
      id: formulaLines.id, itemId: formulaLines.itemId, itemName: apItems.name, baseUom: apItems.baseUom, basis: formulaLines.basis,
      amount: formulaLines.amount, unit: formulaLines.unit, step: formulaLines.step, sortOrder: formulaLines.sortOrder, note: formulaLines.note,
    }).from(formulaLines).innerJoin(apItems, eq(apItems.id, formulaLines.itemId))
      .where(and(eq(formulaLines.formulaId, id), eq(formulaLines.orgId, orgId))).orderBy(asc(formulaLines.sortOrder)),
    db.select().from(formulaTrials).where(and(eq(formulaTrials.formulaId, id), eq(formulaTrials.orgId, orgId))).orderBy(asc(formulaTrials.createdAt)),
    db.select({ id: formulas.id, version: formulas.version, status: formulas.status }).from(formulas)
      .where(and(eq(formulas.orgId, orgId), sql`lower(${formulas.code}) = lower(${f!.code})`)).orderBy(desc(formulas.version)),
    f!.partyId ? db.select({ name: parties.name }).from(parties).where(eq(parties.id, f!.partyId)).limit(1) : Promise.resolve([]),
  ]);
  return {
    ...f!, mediumRatio: f!.mediumRatio == null ? null : num(f!.mediumRatio), partyName: partyRow[0]?.name ?? null,
    lines: lines.map(l => ({ ...l, amount: num(l.amount) })), trials, versions,
  };
}

/** Create version 1 of a new formula; later versions are made with newVersion(). */
export async function createFormula(orgId: string, input: FormulaInput, actorId: string | null) {
  const name = str(input.name, 128);
  if (!name) fail("Give the formula a name.");
  const mediumRatio = ratioOf(input.mediumRatio);
  const lines = cleanLines(input.lines);
  const errs = lineErrors(lines, { mediumRatio });
  if (errs.length) fail(errs[0]);
  await checkItems(orgId, lines.map(l => l.itemId));
  const partyId = await checkParty(orgId, input.partyId);
  const itemId = await checkProduct(orgId, input.itemId);

  let code = str(input.code, 32);
  if (code) {
    const [dup] = await db.select({ id: formulas.id }).from(formulas).where(and(eq(formulas.orgId, orgId), sql`lower(${formulas.code}) = lower(${code})`)).limit(1);
    if (dup) fail(`A formula coded ${code} already exists. Open it and make a new version instead.`);
  } else code = await nextDocNumber(orgId, "Formula");

  let row;
  try {
    [row] = await db.insert(formulas).values({
      orgId, code: code!, version: 1, name: name!, partyId, itemId, baseMaterial: str(input.baseMaterial, 128), reference: str(input.reference, 64),
      mediumRatio: mediumRatio == null ? null : String(mediumRatio), processNotes: str(input.processNotes, 4000), createdBy: actorId,
    }).returning();
  } catch (e) { if (isDup(e)) fail(`A formula coded ${code} already exists.`); throw e; }
  try { await insertLines(orgId, row.id, lines); }
  catch (e) {
    await db.delete(formulas).where(eq(formulas.id, row.id)).catch(() => {});
    console.error("[formulas] lines failed, formula removed:", e);
    throw e;
  }
  return { id: row.id, code: row.code, version: row.version };
}

/** Replace a draft or trial formula's header and ingredients. An approved or retired formula is never edited. */
export async function updateFormula(orgId: string, id: string, input: FormulaInput) {
  const cur = await getFormula(orgId, id);
  if (!canEditFormula(cur.status)) fail(`A ${cur.status.toLowerCase()} formula cannot be changed. Make a new version instead.`);
  const name = input.name === undefined ? cur.name : str(input.name, 128);
  if (!name) fail("Give the formula a name.");
  const mediumRatio = input.mediumRatio === undefined ? cur.mediumRatio : ratioOf(input.mediumRatio);
  const patch: Record<string, unknown> = { name, mediumRatio: mediumRatio == null ? null : String(mediumRatio), updatedAt: new Date() };
  if (input.partyId !== undefined) patch.partyId = await checkParty(orgId, input.partyId);
  if (input.itemId !== undefined) patch.itemId = await checkProduct(orgId, input.itemId);
  if (input.baseMaterial !== undefined) patch.baseMaterial = str(input.baseMaterial, 128);
  if (input.reference !== undefined) patch.reference = str(input.reference, 64);
  if (input.processNotes !== undefined) patch.processNotes = str(input.processNotes, 4000);

  const lines = input.lines === undefined ? null : cleanLines(input.lines);
  const asInput = (l: typeof cur.lines[number]): FormulaLineInput => ({ itemId: l.itemId, basis: l.basis, amount: l.amount, unit: l.unit, step: l.step, sortOrder: l.sortOrder, note: l.note });
  const errs = lineErrors(lines ?? cur.lines.map(asInput), { mediumRatio });
  if (errs.length) fail(errs[0]);
  if (lines) await checkItems(orgId, lines.map(l => l.itemId));

  // Claim the edit: only while it is still editable, so an approval racing this save wins cleanly.
  const claimed = await db.update(formulas).set(patch as any)
    .where(and(eq(formulas.id, id), eq(formulas.orgId, orgId), inArray(formulas.status, ["Draft", "Trial"]))).returning({ id: formulas.id });
  if (!claimed.length) fail("That formula was approved or retired while you were editing it. Reload it.");
  if (lines) {
    const old = cur.lines.map(asInput);
    await db.delete(formulaLines).where(and(eq(formulaLines.formulaId, id), eq(formulaLines.orgId, orgId)));
    try { await insertLines(orgId, id, lines); }
    catch (e) {
      await insertLines(orgId, id, old).catch(err => console.error("[formulas] could not restore the old lines:", err));
      throw e;
    }
  }
  return { id };
}

export async function setFormulaStatus(orgId: string, id: string, to: string, actorId: string | null) {
  const cur = await getFormula(orgId, id);
  const err = statusChangeError(cur.status, to, cur.trials);
  if (err) fail(err);
  if (to === "Approved" || to === "Trial") {
    const errs = lineErrors(cur.lines.map(l => ({ itemId: l.itemId, basis: l.basis, amount: l.amount, unit: l.unit, step: l.step })), { mediumRatio: cur.mediumRatio });
    if (errs.length) fail(`It cannot be ${to === "Approved" ? "approved" : "sent for trial"} yet: ${errs[0]}`);
  }
  const set: Record<string, unknown> = { status: to, updatedAt: new Date() };
  if (to === "Approved") { set.approvedBy = actorId; set.approvedAt = new Date(); }
  const done = await db.update(formulas).set(set as any)
    .where(and(eq(formulas.id, id), eq(formulas.orgId, orgId), eq(formulas.status, cur.status))).returning({ id: formulas.id });
  if (!done.length) fail("That formula was changed by someone else. Reload it.");
  return { id, status: to };
}

/** A copy of any version as a new Draft with the next version number. */
export async function newVersion(orgId: string, id: string, actorId: string | null) {
  const cur = await getFormula(orgId, id);
  const version = nextVersion(cur.versions.map(v => v.version));
  let row;
  try {
    [row] = await db.insert(formulas).values({
      orgId, code: cur.code, version, name: cur.name, partyId: cur.partyId, itemId: cur.itemId, baseMaterial: cur.baseMaterial, reference: cur.reference,
      mediumRatio: cur.mediumRatio == null ? null : String(cur.mediumRatio), processNotes: cur.processNotes, parentId: cur.id, createdBy: actorId,
    }).returning();
  } catch (e) { if (isDup(e)) fail("Someone just made a new version of this formula. Reload it."); throw e; }
  try { await insertLines(orgId, row.id, cur.lines.map(l => ({ itemId: l.itemId, basis: l.basis, amount: l.amount, unit: l.unit, step: l.step, sortOrder: l.sortOrder, note: l.note }))); }
  catch (e) { await db.delete(formulas).where(eq(formulas.id, row.id)).catch(() => {}); throw e; }
  return { id: row.id, code: row.code, version };
}

/** Only a draft that no trial or load ever touched can be deleted. */
export async function deleteFormula(orgId: string, id: string) {
  const cur = await getFormula(orgId, id);
  if (cur.status !== "Draft") fail("Only a draft can be deleted. Retire a formula that has been used.");
  if (cur.trials.length) fail("This formula has trials recorded; retire it instead of deleting it.");
  const [used] = await db.select({ id: processBatches.id }).from(processBatches).where(and(eq(processBatches.orgId, orgId), eq(processBatches.formulaId, id))).limit(1);
  if (used) fail("A batch uses this formula; retire it instead of deleting it.");
  await db.delete(formulas).where(and(eq(formulas.id, id), eq(formulas.orgId, orgId), eq(formulas.status, "Draft")));
  return { id };
}

export async function addTrial(orgId: string, formulaId: string, input: { sampleRef?: string | null; sentDate?: string | null; notes?: string | null }, actorId: string | null) {
  const f = await getFormula(orgId, formulaId);
  if (f.status === "Retired" || f.status === "Approved") fail(`A ${f.status.toLowerCase()} formula takes no more trials. Make a new version.`);
  if (input.sentDate != null && input.sentDate !== "" && !isDay(input.sentDate)) fail("Give the sent date as a real day.");
  const [row] = await db.insert(formulaTrials).values({
    orgId, formulaId, sampleRef: str(input.sampleRef, 64), sentDate: input.sentDate || null, notes: str(input.notes, 4000), createdBy: actorId,
  }).returning();
  // Sending a sample out means the formula is now on trial.
  if (f.status === "Draft") await db.update(formulas).set({ status: "Trial", updatedAt: new Date() }).where(and(eq(formulas.id, formulaId), eq(formulas.status, "Draft")));
  return row;
}

export async function decideTrial(orgId: string, trialId: string, input: { decision?: string; decidedDate?: string | null; notes?: string | null }) {
  if (!isUuid(trialId)) fail("Trial not found.");
  if (!isTrialDecision(input.decision)) fail("Choose Pending, Approved, Adjust or Rejected.");
  if (input.decidedDate != null && input.decidedDate !== "" && !isDay(input.decidedDate)) fail("Give the decision date as a real day.");
  const [t] = await db.select().from(formulaTrials).where(and(eq(formulaTrials.id, trialId), eq(formulaTrials.orgId, orgId))).limit(1);
  if (!t) return fail("Trial not found.");
  const [f] = await db.select({ status: formulas.status }).from(formulas).where(eq(formulas.id, t!.formulaId)).limit(1);
  if (f && f.status !== "Draft" && f.status !== "Trial") fail(`The formula is ${f.status.toLowerCase()}; its trials can no longer change.`);
  const set: Record<string, unknown> = { decision: input.decision, decidedDate: input.decision === "Pending" ? null : (input.decidedDate || null) };
  if (input.notes !== undefined) set.notes = str(input.notes, 4000);
  await db.update(formulaTrials).set(set as any).where(and(eq(formulaTrials.id, trialId), eq(formulaTrials.orgId, orgId)));
  return { id: trialId, decision: input.decision };
}

export async function deleteTrial(orgId: string, trialId: string) {
  if (!isUuid(trialId)) fail("Trial not found.");
  const [t] = await db.select().from(formulaTrials).where(and(eq(formulaTrials.id, trialId), eq(formulaTrials.orgId, orgId))).limit(1);
  if (!t) return fail("Trial not found.");
  const [f] = await db.select({ status: formulas.status }).from(formulas).where(eq(formulas.id, t!.formulaId)).limit(1);
  if (f && f.status !== "Draft" && f.status !== "Trial") fail("The formula is already decided; its trial record is kept.");
  await db.delete(formulaTrials).where(and(eq(formulaTrials.id, trialId), eq(formulaTrials.orgId, orgId)));
  return { id: trialId };
}

/** What the load's quantity unit is: the machine's own, else the unit of the stock it is made from. */
async function loadUomOf(wcUom: string | null, batchId: string, orgId: string): Promise<string | null> {
  if (wcUom) return wcUom;
  const [r] = await db.select({ uom: apItems.baseUom }).from(processBatchLots)
    .innerJoin(inventoryLots, eq(inventoryLots.id, processBatchLots.lotId)).innerJoin(apItems, eq(apItems.id, inventoryLots.itemId))
    .where(and(eq(processBatchLots.batchId, batchId), eq(processBatchLots.orgId, orgId))).limit(1);
  return r?.uom ?? null;
}

/** Put an approved formula on a planned load, freezing the quantities for that load's size. Replaces an earlier choice. */
export async function attachFormula(orgId: string, batchId: string, formulaId: string) {
  if (!isUuid(batchId)) fail("Batch not found.");
  if (!isUuid(formulaId)) fail("Formula not found.");
  const [b] = await db.select({ b: processBatches, uom: workCentres.loadUom }).from(processBatches)
    .innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId))
    .where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId))).limit(1);
  if (!b) return fail("Batch not found.");
  const f = await getFormula(orgId, formulaId);
  const err = attachError(f, { status: b!.b.status, ownerPartyId: b!.b.ownerPartyId });
  if (err) fail(err);
  const loadQty = num(b!.b.plannedQty);
  // A batch's own liquor ratio (0176) sets its bath; otherwise the formula's.
  const mediumRatio = b!.b.liquorRatio == null ? f.mediumRatio : num(b!.b.liquorRatio);
  const loadUom = await loadUomOf(b!.uom, batchId, orgId);
  const items = new Map(f.lines.map(l => [l.itemId, { name: l.itemName, baseUom: l.baseUom }]));
  const scaled = scaleFormula(f.lines.map(l => ({ itemId: l.itemId, basis: l.basis, amount: l.amount, unit: l.unit, step: l.step, sortOrder: l.sortOrder, note: l.note })),
    { loadQty, loadUom, mediumRatio }, items);
  if ("error" in scaled) return fail(scaled.error);
  const snapshot: FormulaSnapshot = {
    formulaId: f.id, code: f.code, version: f.version, name: f.name, loadQty, loadUom, mediumRatio,
    mediumLitres: scaled.mediumLitres, takenAt: new Date().toISOString(), lines: scaled.lines,
  };
  // Claim: the load must still be planned, so a start racing this cannot be given a changed snapshot.
  const done = await db.update(processBatches).set({ formulaId: f.id, formulaSnapshot: snapshot as any, updatedAt: new Date() })
    .where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId), eq(processBatches.status, "Planned"))).returning({ id: processBatches.id });
  if (!done.length) fail("That batch started or changed while you were choosing. Reload it.");
  return { id: batchId, snapshot };
}

export async function detachFormula(orgId: string, batchId: string) {
  if (!isUuid(batchId)) fail("Batch not found.");
  const done = await db.update(processBatches).set({ formulaId: null, formulaSnapshot: null, updatedAt: new Date() })
    .where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId), eq(processBatches.status, "Planned"))).returning({ id: processBatches.id });
  if (!done.length) fail("Only a batch that has not started can have its formula removed.");
  return { id: batchId };
}

/** The dispensing list of a load: the frozen quantities, with what own stock can cover and the lots to take first. */
export async function weighOutSheet(orgId: string, batchId: string) {
  if (!isUuid(batchId)) fail("Batch not found.");
  const [b] = await db.select({
    id: processBatches.id, batchNo: processBatches.batchNo, status: processBatches.status, plannedQty: processBatches.plannedQty,
    snapshot: processBatches.formulaSnapshot, machine: workCentres.name, ownerName: parties.name, plannedStart: processBatches.plannedStart,
  }).from(processBatches).innerJoin(workCentres, eq(workCentres.id, processBatches.workCentreId)).leftJoin(parties, eq(parties.id, processBatches.ownerPartyId))
    .where(and(eq(processBatches.id, batchId), eq(processBatches.orgId, orgId))).limit(1);
  if (!b) return fail("Batch not found.");
  const snap = b!.snapshot as FormulaSnapshot | null;
  if (!snap) return fail("This batch has no formula yet. Choose an approved formula for it first.");
  const itemIds = [...new Set(snap!.lines.map(l => l.itemId))];
  // Our own open stock only: a customer's lots are never an ingredient source.
  const lots = itemIds.length ? await db.select({
    id: inventoryLots.id, itemId: inventoryLots.itemId, lotNo: inventoryLots.lotNo, remaining: inventoryLots.remainingQty,
    expiryDate: inventoryLots.expiryDate, receivedDate: inventoryLots.receivedDate,
  }).from(inventoryLots).where(and(eq(inventoryLots.orgId, orgId), inArray(inventoryLots.itemId, itemIds), eq(inventoryLots.status, "Open"), sql`${inventoryLots.ownerPartyId} is null`)) : [];
  const held = await allocatedByLot(orgId, lots.map(l => l.id));
  const free = lots.map(l => ({ ...l, free: roundQty(Math.max(0, num(l.remaining) - (held.get(l.id) ?? 0))) })).filter(l => l.free > 0);
  const lines = snap!.lines.map(l => {
    const mine = fefoOrder(free.filter(x => x.itemId === l.itemId));
    let need = l.qty;
    const take: { lotId: string; lotNo: string | null; expiryDate: string | null; qty: number }[] = [];
    for (const lot of mine) {
      if (need <= 1e-9) break;
      const q = roundQty(Math.min(lot.free, need));
      take.push({ lotId: lot.id, lotNo: lot.lotNo, expiryDate: lot.expiryDate, qty: q });
      need = roundQty(need - q);
    }
    return { ...l, available: roundQty(mine.reduce((s, x) => s + x.free, 0)), short: Math.max(0, need), suggested: take };
  });
  return {
    load: { id: b!.id, batchNo: b!.batchNo, status: b!.status, machine: b!.machine, customer: b!.ownerName, plannedQty: num(b!.plannedQty), plannedStart: b!.plannedStart },
    formula: { code: snap!.code, version: snap!.version, name: snap!.name, loadQty: snap!.loadQty, loadUom: snap!.loadUom, mediumLitres: snap!.mediumLitres, takenAt: snap!.takenAt },
    lines,
  };
}
