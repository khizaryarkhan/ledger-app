/**
 * Management analysis built from the native GL: AR/AP aging and sales-tax
 * liability. All derived from journal_lines + the transaction-links graph so
 * they need no QBO/Xero sync and always tie to the ledger.
 */

import { db } from "@/db";
import { accounts, apDimensions, invoices, journalEntries, journalLines, parties, projects, regions, taxAgencies, transactionLinks } from "@/db/schema";
import { and, eq, inArray, lte, gte, lt, sql } from "drizzle-orm";
import { classificationForType } from "@/lib/accounting/account-types";

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v: any) => Number(v ?? 0);
const today = () => new Date().toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);

export type AgingRow = {
  id: string; docNumber: string; party: string; date: string; dueDate: string | null;
  total: number; open: number; bucket: "current" | "1-30" | "31-60" | "61-90" | "90+";
  partyId: string | null; class: string; location: string; costCentre: string; project: string; region: string;
};
/** Narrowing for the aged report (the QuickBooks "Customise > Filters"). Each is one id; blank = no filter. */
export type AgingFilters = {
  partyId?: string; classId?: string; locationId?: string; costCentreId?: string; projectId?: string; regionId?: string;
};
export type Aging = { rows: AgingRow[]; buckets: Record<string, number>; total: number; asOf: string };

/** Aged open receivables (side=receivable) or payables (side=payable). */
export async function aging(orgId: string, side: "receivable" | "payable", asOf = today(), filters: AgingFilters = {}): Promise<Aging> {
  const isAR = side === "receivable";
  const srcType = isAR ? "Invoice" : "Bill";
  const acctType = isAR ? "Accounts Receivable" : "Accounts Payable";
  const amtCol = isAR ? journalLines.debit : journalLines.credit;

  const rawRows = await db.select({
    id: journalEntries.id, docNumber: journalEntries.docNumber, entryNumber: journalEntries.entryNumber,
    date: journalEntries.entryDate, dueDate: journalEntries.dueDate, total: amtCol, party: journalLines.nameLabel,
    nameId: journalLines.nameId, lineCustomerId: journalLines.customerId, projectId: journalLines.projectId,
    classId: journalLines.classId, locationId: journalLines.locationId, costCentreId: journalLines.costCentreId,
  }).from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(
      eq(journalLines.orgId, orgId), eq(journalEntries.sourceType, srcType),
      inArray(journalEntries.status, ["Posted", "Reversed"]), eq(accounts.type, acctType),
      lte(journalEntries.entryDate, asOf),
    ));

  // Who is it for? The A/R line's own name is blank on entries that arrive without one (bridged or imported
  // invoices), so fall back to the party id on the line, then the customer on the invoice register row that
  // mirrors this entry. Otherwise those rows read "—" and cannot be filtered or grouped by customer.
  const entryIds = rawRows.map(r => r.id);
  const regRows = isAR && entryIds.length
    ? await db.select({ entryId: invoices.journalEntryId, customerId: invoices.customerId, projectId: invoices.projectId }).from(invoices)
        .where(and(eq(invoices.orgId, orgId), inArray(invoices.journalEntryId, entryIds)))
    : [];
  const regByEntry = new Map(regRows.map(x => [x.entryId as string, x]));
  const partyIdOf = (r: (typeof rawRows)[number]) => r.nameId ?? r.lineCustomerId ?? regByEntry.get(r.id)?.customerId ?? null;
  const projectIdOf = (r: (typeof rawRows)[number]) => r.projectId ?? regByEntry.get(r.id)?.projectId ?? null;

  const partyRows = await db.select({ id: parties.id, name: parties.name, regionId: parties.regionId }).from(parties).where(eq(parties.orgId, orgId));
  const partyById = new Map(partyRows.map(x => [x.id, x]));
  const dimRows = await db.select({ id: apDimensions.id, name: apDimensions.name }).from(apDimensions).where(eq(apDimensions.orgId, orgId));
  const dimName = new Map(dimRows.map(x => [x.id, x.name]));
  const projRows = await db.select({ id: projects.id, name: projects.name, regionId: projects.regionId }).from(projects).where(eq(projects.orgId, orgId));
  const projById = new Map(projRows.map(x => [x.id, x]));
  const regionRows = await db.select({ id: regions.id, name: regions.name }).from(regions).where(eq(regions.orgId, orgId));
  const regionName = new Map(regionRows.map(x => [x.id, x.name]));
  // A project's own region wins over its customer's (the same rule the Board groups by).
  const regionIdOf = (r: (typeof rawRows)[number]) => {
    const pj = projectIdOf(r);
    const pid = partyIdOf(r);
    return (pj ? projById.get(pj)?.regionId : null) ?? (pid ? partyById.get(pid)?.regionId : null) ?? null;
  };
  const rows = rawRows.filter(r =>
    (!filters.partyId || partyIdOf(r) === filters.partyId) &&
    (!filters.classId || r.classId === filters.classId) &&
    (!filters.locationId || r.locationId === filters.locationId) &&
    (!filters.costCentreId || r.costCentreId === filters.costCentreId) &&
    (!filters.projectId || projectIdOf(r) === filters.projectId) &&
    (!filters.regionId || regionIdOf(r) === filters.regionId));

  const ids = rows.map(r => r.id);
  const applied = ids.length
    ? await db.select({ toId: transactionLinks.toId, amt: sql<string>`sum(${transactionLinks.amount})` }).from(transactionLinks)
        .where(and(eq(transactionLinks.orgId, orgId), inArray(transactionLinks.toId, ids), inArray(transactionLinks.relation, ["payment", "credit"]))).groupBy(transactionLinks.toId)
    : [];
  const paidById = new Map(applied.map(a => [a.toId, num(a.amt)]));

  const buckets: Record<string, number> = { current: 0, "1-30": 0, "31-60": 0, "61-90": 0, "90+": 0 };
  const out: AgingRow[] = [];
  for (const r of rows) {
    const total = r2(num(r.total));
    const open = r2(total - (paidById.get(r.id) ?? 0));
    if (open <= 0.005) continue;
    // A document with no due date and no terms is due on its own date, the same rule the invoice register uses
    // (bridgeNativeInvoice: due = invoice date). Reading it as "not due" made this report say Current while the
    // Board and Executive Overview called the same invoice overdue.
    const overdue = daysBetween(asOf, r.dueDate ?? r.date);
    const bucket: AgingRow["bucket"] = overdue <= 0 ? "current" : overdue <= 30 ? "1-30" : overdue <= 60 ? "31-60" : overdue <= 90 ? "61-90" : "90+";
    buckets[bucket] = r2(buckets[bucket] + open);
    const pid = partyIdOf(r);
    const pj = projectIdOf(r);
    out.push({
      id: r.id, docNumber: r.docNumber ?? `JE-${r.entryNumber}`, party: r.party || (pid ? partyById.get(pid)?.name : "") || "—",
      date: r.date, dueDate: r.dueDate ?? r.date, total, open, bucket, partyId: pid,
      class: (r.classId && dimName.get(r.classId)) || "", location: (r.locationId && dimName.get(r.locationId)) || "",
      costCentre: (r.costCentreId && dimName.get(r.costCentreId)) || "", project: (pj && projById.get(pj)?.name) || "",
      region: regionName.get(regionIdOf(r) ?? "") || "",
    });
  }
  out.sort((a, b) => (a.dueDate || a.date || "").localeCompare(b.dueDate || b.date || ""));
  return { rows: out, buckets, total: r2(out.reduce((s, r) => s + r.open, 0)), asOf };
}

export type TaxLiability = {
  from: string; to: string; outputTax: number; inputTax: number; adjustments: number;
  netLiability: number; openingBalance: number; closingBalance: number;
};

/**
 * Sales-tax (VAT/GST) liability for a period: output tax collected on sales
 * (credits to the Sales Tax Payable control) minus input tax reclaimed on
 * purchases (debits), plus opening/closing balance of the control account.
 */
export async function taxLiability(orgId: string, from: string, to: string): Promise<TaxLiability> {
  const taxAccts = await db.select({ id: accounts.id }).from(accounts)
    .where(and(eq(accounts.orgId, orgId), sql`lower(${accounts.subtype}) = 'salestaxpayable'`));
  // A tax code may post to its agency's own liability account instead of the general sales tax one.
  const agencyAccts = await db.select({ id: taxAgencies.liabilityAccountId }).from(taxAgencies).where(eq(taxAgencies.orgId, orgId));
  const ids = [...new Set([...taxAccts, ...agencyAccts].map(a => a.id).filter(Boolean))] as string[];
  if (!ids.length) return { from, to, outputTax: 0, inputTax: 0, adjustments: 0, netLiability: 0, openingBalance: 0, closingBalance: 0 };

  // Opening balance (liability = credit − debit) strictly before `from`.
  const [open] = await db.select({ d: sql<string>`coalesce(sum(${journalLines.debit}),0)`, c: sql<string>`coalesce(sum(${journalLines.credit}),0)` })
    .from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalLines.orgId, orgId), inArray(journalLines.accountId, ids), inArray(journalEntries.status, ["Posted", "Reversed"]), sql`${journalEntries.entryDate} < ${from}`));
  const openingBalance = r2(num(open?.c) - num(open?.d));

  // Period activity, split by whether the entry is a sale or a purchase.
  const periodLines = await db.select({ src: journalEntries.sourceType, debit: journalLines.debit, credit: journalLines.credit })
    .from(journalLines).innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalLines.orgId, orgId), inArray(journalLines.accountId, ids), inArray(journalEntries.status, ["Posted", "Reversed"]),
      gte(journalEntries.entryDate, from), lte(journalEntries.entryDate, to)));
  const SALES = new Set(["Invoice", "SalesReceipt", "CreditNote", "RefundReceipt"]);
  const PURCH = new Set(["Bill", "Expense", "VendorCredit"]);
  let outputTax = 0, inputTax = 0, adjustments = 0;
  for (const l of periodLines) {
    const net = num(l.credit) - num(l.debit); // + = increases liability
    if (SALES.has(l.src ?? "")) outputTax = r2(outputTax + net);
    else if (PURCH.has(l.src ?? "")) inputTax = r2(inputTax - net); // debits on purchases reclaim tax
    else adjustments = r2(adjustments + net); // manual journals / payments to authority
  }
  const netLiability = r2(outputTax - inputTax + adjustments);
  return { from, to, outputTax, inputTax, adjustments, netLiability, openingBalance, closingBalance: r2(openingBalance + netLiability) };
}

export type CashFlowLine = { name: string; amount: number };
export type CashFlow = {
  from: string; to: string; netIncome: number;
  operating: CashFlowLine[]; investing: CashFlowLine[]; financing: CashFlowLine[];
  operatingTotal: number; investingTotal: number; financingTotal: number;
  netChange: number; openingCash: number; closingCash: number; reconciles: boolean;
};

/** Balance (debit − credit, positive = debit) per account with meta, up to a date. */
async function balancesUpTo(orgId: string, dateCond: any) {
  const rows = await db.select({
    accountId: journalLines.accountId, name: accounts.name, classification: accounts.classification, type: accounts.type, subtype: accounts.subtype,
    bal: sql<string>`coalesce(sum(${journalLines.debit} - ${journalLines.credit}),0)`,
  }).from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalLines.orgId, orgId), inArray(journalEntries.status, ["Posted", "Reversed"]), dateCond))
    .groupBy(journalLines.accountId, accounts.name, accounts.classification, accounts.type, accounts.subtype);
  return rows;
}

/**
 * Cash Flow statement (indirect method) from the GL. Starts from net income and
 * adjusts for the period's change in every non-cash balance-sheet account,
 * classified Operating / Investing / Financing. The total ties to the movement
 * in Bank accounts.
 */
export async function cashFlow(orgId: string, from: string, to: string): Promise<CashFlow> {
  const [openRows, closeRows] = await Promise.all([
    balancesUpTo(orgId, lt(journalEntries.entryDate, from)),
    balancesUpTo(orgId, lte(journalEntries.entryDate, to)),
  ]);
  const openBy = new Map(openRows.map(r => [r.accountId, r]));
  const meta = new Map<string, any>();
  for (const r of [...openRows, ...closeRows]) meta.set(r.accountId, r);
  const closeBy = new Map(closeRows.map(r => [r.accountId, r]));
  const allIds = new Set<string>([...openBy.keys(), ...closeBy.keys()]);

  const isCash = (m: any) => m.type === "Bank";
  const isOperating = (m: any) => ["Accounts Receivable", "Accounts Payable", "Other Current Asset", "Other Current Liability", "Credit Card"].includes(m.type);
  const isInvesting = (m: any) => ["Fixed Asset", "Other Asset"].includes(m.type);
  // Long Term Liability + Equity. Named explicitly, like the other two, so an
  // account whose type matches NONE of the three (an unrecognized provider
  // type — see the Xero PAYGLIABILITY/SUPERANNUATIONLIABILITY bug in
  // CLAUDE.md's "Chart of Accounts wiring" note) is distinguishable from one
  // that genuinely belongs in Financing, instead of both landing there via
  // the same silent `else`.
  const isFinancing = (m: any) => ["Long Term Liability", "Equity"].includes(m.type);

  const operating: CashFlowLine[] = [], investing: CashFlowLine[] = [], financing: CashFlowLine[] = [];
  let openingCash = 0, closingCash = 0, netIncome = 0;

  for (const id of allIds) {
    const m = meta.get(id); if (!m) continue;
    const open = num(openBy.get(id)?.bal), close = num(closeBy.get(id)?.bal);
    const delta = close - open; // debit-positive
    // Resolve classification the same way place() does — TYPE first, the
    // stored classification column only as a fallback. An account can have a
    // correct type with a null/stale classification column (a real case
    // found via production verification: a Xero-synced "Income" account with
    // classification=null), and checking the raw column alone silently
    // dropped its balance out of net income into a Financing cash-flow line.
    const cls = classificationForType(m.type) ?? m.classification;
    if (cls === "Revenue" || cls === "Expense") { netIncome += -delta; continue; } // credit-normal income adds to NI
    if (isCash(m)) { openingCash += open; closingCash += close; continue; }
    // Cash effect: asset up (debit delta) uses cash → negative; liability/equity up (credit delta) provides cash → positive.
    const cashEffect = r2(-delta);
    if (Math.abs(cashEffect) < 0.005) continue;
    const line = { name: m.name, amount: cashEffect };
    if (isOperating(m)) operating.push(line);
    else if (isInvesting(m)) investing.push(line);
    else if (isFinancing(m)) financing.push(line);
    else {
      console.error(`[cashFlow] account "${m.name}" has unrecognized type="${m.type}" classification="${m.classification}" — defaulting to Financing. Check the provider sync's type-translation map.`);
      financing.push(line);
    }
  }
  netIncome = r2(netIncome);
  const sum = (a: CashFlowLine[]) => r2(a.reduce((s, l) => s + l.amount, 0));
  const operatingTotal = r2(netIncome + sum(operating));
  const investingTotal = sum(investing), financingTotal = sum(financing);
  const netChange = r2(operatingTotal + investingTotal + financingTotal);
  const actualChange = r2(closingCash - openingCash);
  return {
    from, to, netIncome, operating, investing, financing,
    operatingTotal, investingTotal, financingTotal, netChange,
    openingCash: r2(openingCash), closingCash: r2(closingCash), reconciles: Math.abs(netChange - actualChange) < 0.01,
  };
}
