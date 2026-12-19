/**
 * GET /api/accounting/journal-report?from=YYYY-MM-DD&to=YYYY-MM-DD
 *
 * The Journal report: every line of every posted entry in the period, in date / entry-number / line order, with
 * every column the screen can show already resolved to a name (account, class, location, customer, …). The page
 * groups the lines by transaction and picks the columns; the server only reads.
 *
 * Posted AND Reversed entries are both listed (a reversal flips the original to Reversed and adds an opposite
 * Posted entry, so the pair nets to zero — dropping the original would falsify every total). Like the General
 * Ledger this is a raw list, not a claim about complete books, so it needs no ledger-authority check.
 */

import { db } from "@/db";
import { accounts, apDimensions, customers, journalEntries, journalLines, organisations, projects } from "@/db/schema";
import { requireReadScope, ok, bad } from "@/lib/api";
import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import type { JournalLine } from "@/lib/accounting/journal-report";

export const runtime = "nodejs";
export const fetchCache = "force-no-store";
export const revalidate = 0;

/** A request returns at most this many lines, and never a part-listed transaction. */
const MAX_JOURNAL_LINES = 5000;

const isDate = (s: string | null): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
type NameRow = { id: string; name: string };
const num = (v: unknown): number => Number(v ?? 0);
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));

export async function GET(req: Request) {
  const { error, orgIds } = await requireReadScope();
  if (error) return error;

  const q = new URL(req.url).searchParams;
  const from = q.get("from");
  const to = q.get("to");
  if (!isDate(from) || !isDate(to)) return bad("from and to are required (YYYY-MM-DD)", 400);
  if (from > to) return bad("from must not be after to", 400);

  try {
    const rows = await db.select({
      entryId: journalEntries.id,
      date: journalEntries.entryDate,
      sourceType: journalEntries.sourceType,
      docNumber: journalEntries.docNumber,
      entryNumber: journalEntries.entryNumber,
      txnNo: journalEntries.txnNo,
      reference: journalEntries.reference,
      entryMemo: journalEntries.memo,
      status: journalEntries.status,
      lineNo: journalLines.lineNo,
      description: journalLines.description,
      nameLabel: journalLines.nameLabel,
      nameType: journalLines.nameType,
      accountCode: accounts.code,
      accountName: accounts.name,
      accountType: accounts.type,
      classId: journalLines.classId,
      locationId: journalLines.locationId,
      costCentreId: journalLines.costCentreId,
      customerId: journalLines.customerId,
      projectId: journalLines.projectId,
      currency: journalLines.currency,
      exchangeRate: journalLines.exchangeRate,
      fxDebit: journalLines.fxDebit,
      fxCredit: journalLines.fxCredit,
      debit: journalLines.debit,
      credit: journalLines.credit,
    }).from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
      .where(and(
        inArray(journalLines.orgId, orgIds),
        inArray(journalEntries.status, ["Posted", "Reversed"]),
        gte(journalEntries.entryDate, from),
        lte(journalEntries.entryDate, to),
      ))
      .orderBy(asc(journalEntries.entryDate), asc(journalEntries.entryNumber), asc(journalLines.lineNo))
      .limit(MAX_JOURNAL_LINES + 1);

    // Over the cap: drop the last (partly read) transaction so no transaction is shown half-listed.
    let truncated = false;
    let list = rows;
    if (rows.length > MAX_JOURNAL_LINES) {
      truncated = true;
      const lastEntry = rows[rows.length - 1].entryId;
      list = rows.filter((r) => r.entryId !== lastEntry);
    }

    // Names for the ids a line carries, looked up once for the whole result.
    const ids = (pick: (r: (typeof list)[number]) => string | null) => [...new Set(list.map(pick).filter((v): v is string => !!v))];
    const dimIds = [...new Set([...ids((r) => r.classId), ...ids((r) => r.locationId), ...ids((r) => r.costCentreId)])];
    const custIds = ids((r) => r.customerId);
    const projIds = ids((r) => r.projectId);

    const [dims, custs, projs, orgRows] = await Promise.all([
      dimIds.length ? db.select({ id: apDimensions.id, name: apDimensions.name }).from(apDimensions).where(and(inArray(apDimensions.orgId, orgIds), inArray(apDimensions.id, dimIds))) : [],
      custIds.length ? db.select({ id: customers.id, name: customers.name }).from(customers).where(and(inArray(customers.orgId, orgIds), inArray(customers.id, custIds))) : [],
      projIds.length ? db.select({ id: projects.id, name: projects.name }).from(projects).where(and(inArray(projects.orgId, orgIds), inArray(projects.id, projIds))) : [],
      db.select({ name: organisations.name, displayName: organisations.displayName, currency: organisations.currency }).from(organisations).where(inArray(organisations.id, orgIds)),
    ]);
    const dimName = new Map<string, string>((dims as NameRow[]).map((x) => [x.id, x.name] as [string, string]));
    const custName = new Map<string, string>((custs as NameRow[]).map((x) => [x.id, x.name] as [string, string]));
    const projName = new Map<string, string>((projs as NameRow[]).map((x) => [x.id, x.name] as [string, string]));

    const lines: JournalLine[] = list.map((r) => ({
      entryId: r.entryId,
      date: r.date,
      sourceType: r.sourceType,
      docNumber: r.docNumber ?? `JE-${r.entryNumber}`,
      txnNo: r.txnNo ?? null,
      reference: r.reference ?? null,
      entryMemo: r.entryMemo ?? null,
      status: r.status,
      lineNo: r.lineNo,
      description: r.description || r.entryMemo || null,
      name: r.nameLabel ?? null,
      nameType: r.nameType ?? null,
      accountCode: r.accountCode ?? null,
      accountName: r.accountName,
      accountType: r.accountType ?? null,
      className: r.classId ? dimName.get(r.classId) ?? null : null,
      locationName: r.locationId ? dimName.get(r.locationId) ?? null : null,
      costCentreName: r.costCentreId ? dimName.get(r.costCentreId) ?? null : null,
      customerName: r.customerId ? custName.get(r.customerId) ?? null : null,
      projectName: r.projectId ? projName.get(r.projectId) ?? null : null,
      currency: r.currency ?? null,
      exchangeRate: numOrNull(r.exchangeRate),
      fxDebit: numOrNull(r.fxDebit),
      fxCredit: numOrNull(r.fxCredit),
      debit: num(r.debit),
      credit: num(r.credit),
    }));

    const entity = orgIds.length > 1
      ? `Consolidated (${orgIds.length} entities)`
      : (orgRows[0]?.displayName || orgRows[0]?.name || "—");
    return ok({ lines, truncated, limit: MAX_JOURNAL_LINES, meta: { entity, currency: orgRows[0]?.currency || "PKR", from, to } });
  } catch (e: any) {
    console.error("[journal-report]", e);
    return bad(e?.message || "Failed to build the Journal report", 500);
  }
}
