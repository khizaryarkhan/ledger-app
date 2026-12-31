// The work behind PAX Console's `analyze`: receivables grouped by stage / customer / bucket,
// payments in a range, open supplier bills and bank balances.
//
// Moved out of the route (Stage 1 of saved reports) so that the chat tool and a saved report's
// Refresh run ONE implementation. It is a move, not a rewrite: tests/pax-analyze-route.test.ts
// pins the route's output, refusals and rep scoping from before the move.
//
// Read-only. It runs as the CALLER: `who` is the signed-in user's own organisation, role and rep
// link, never the owner of a saved report. That is what keeps a shared report from widening
// anyone's access. It reuses the AR aging engine (the same numbers as the AR Aging report) and
// applies the same rep scope the invoice list does.

import type { NextResponse } from "next/server";
import { and, eq, gte, isNull, lte } from "drizzle-orm";
import { db } from "@/db";
import { apBills, apSuppliers, customers, invoices, payments, projects } from "@/db/schema";
import { bankAccounts } from "@/lib/accounting/reconciliation";
import { requireModule } from "@/lib/modules-server";
import { PAYABLE_GROUPS, summariseBank, summarisePayables, toApRows, type PayableGroup } from "@/lib/pax/analysis-ap";
import { crosstabReceivables } from "@/lib/pax/analysis-grid";
import { bad } from "@/lib/api";
import { computeArAging } from "@/lib/ar-aging";
import { today } from "@/lib/format";
import { roleAllows, type OrgRole } from "@/lib/roles";
import { getRepScope } from "@/lib/rep-scope";
import {
  MAX_RANGE_DAYS, PAYMENT_GROUPS, RECEIVABLE_GROUPS, daysBetween, filterReceivables,
  summarisePayments, summariseReceivables, type ArRow, type PaymentRow,
} from "@/lib/pax/analysis";
import type { AnalyzeBody } from "@/lib/pax/analyze-schema";

/** Who is asking: the signed-in user, as `requireOrg()` returned them. */
export interface AnalyzeCaller {
  orgId: string;
  role: string | null;
  repId: string | null;
  /** Their custom role, if any: these totals come from several modules, so requireOrg cannot judge them by the route. */
  custom: Pick<OrgRole, "modules"> | null;
}
const MODULE_OF = { receivables: "receivables", payments: "receivables", payables: "payables", bank: "accounting" } as const;
const WHAT_OF = { receivables: "Receivables", payments: "Payments received", payables: "Supplier bills", bank: "Bank balances" } as const;

export type AnalyzeOutcome =
  | { ok: true; data: Record<string, unknown> }
  | { ok: false; error: NextResponse };

const refuse = (error: NextResponse): AnalyzeOutcome => ({ ok: false, error });
const answer = (data: Record<string, unknown>): AnalyzeOutcome => ({ ok: true, data });

export async function runAnalyzeQuery(who: AnalyzeCaller, b: AnalyzeBody): Promise<AnalyzeOutcome> {
  const { orgId, role, repId } = who;
  // Refused before any data is read: the age-band grid is a receivables lookup.
  if ((b.across || b.bands) && b.dataset !== "receivables") return refuse(bad("across and bands (the age-band grid) are available for receivables only."));
  if (!roleAllows(who.custom, MODULE_OF[b.dataset], "GET")) return refuse(bad(`${WHAT_OF[b.dataset]} are not part of your role. An admin can change that in Settings, under Roles.`, 403));
  const scope = await getRepScope(orgId, role, repId);

  if (b.dataset === "payables" || b.dataset === "bank") {
    // Supplier bills and bank balances are not a collector's book: a rep is refused rather than shown the company's.
    if (role === "rep") return refuse(bad("Supplier bills and bank balances are not available to collectors.", 403));
    const gate = await requireModule(orgId, b.dataset === "payables" ? "payables" : "accounting");
    if (gate.error) return refuse(gate.error);
    if (b.dataset === "bank") {
      const accts = await bankAccounts(orgId);
      return answer({
        dataset: "bank",
        ...summariseBank(accts.map((a) => ({ name: a.name, code: a.code ?? null, type: a.type, balance: Number(a.balance) }))),
        note: "Balances are the ledger's own (posted entries), in the organisation's home currency, as at today: what the books say, not the bank statement. A credit card shows what is owed as a negative.",
      });
    }
    if (b.groupBy && !(PAYABLE_GROUPS as readonly string[]).includes(b.groupBy)) {
      return refuse(bad(`For payables, groupBy is one of: ${PAYABLE_GROUPS.join(", ")}.`));
    }
    const asOf = b.asOf ?? today();
    const raw = await db.select({
      supplier: apSuppliers.name, billNumber: apBills.billNumber, reference: apBills.reference, billDate: apBills.billDate, dueDate: apBills.dueDate,
      currency: apBills.currency, total: apBills.total, balance: apBills.balance, approval: apBills.approvalStatus,
    }).from(apBills).leftJoin(apSuppliers, eq(apSuppliers.id, apBills.supplierId)).where(eq(apBills.orgId, orgId));
    const s = summarisePayables(toApRows(raw, asOf), {
      groupBy: b.groupBy as PayableGroup | undefined, limit: b.limit, supplier: b.filters?.supplier, overdueOnly: b.filters?.overdueOnly,
    });
    return answer({
      dataset: "payables", asOf, groupBy: b.groupBy ?? null, ...s,
      note: "Open supplier bills (a balance still owed), aged from their due date as at asOf. Totals are per currency and never added across currencies. Bills a supplier has not sent yet are not here.",
    });
  }

  if (b.dataset === "receivables") {
    if (b.groupBy && !(RECEIVABLE_GROUPS as readonly string[]).includes(b.groupBy)) {
      return refuse(bad(`For receivables, groupBy is one of: ${RECEIVABLE_GROUPS.join(", ")}.`));
    }
    const asOf = b.asOf ?? today();
    const [aging, invRows, custRows, projRows] = await Promise.all([
      computeArAging(orgId, asOf),
      db.select({
        id: invoices.id, stage: invoices.collectionStage, escalatedTo: invoices.escalatedToName, escalationType: invoices.escalationType,
        dispute: invoices.disputeReason, promise: invoices.promiseDate, entryId: invoices.journalEntryId,
      }).from(invoices).where(and(eq(invoices.orgId, orgId), isNull(invoices.deletedAt))),
      db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.orgId, orgId)),
      db.select({ id: projects.id, name: projects.name }).from(projects).where(eq(projects.orgId, orgId)),
    ]);
    const inv = new Map(invRows.map((r) => [r.id, r]));
    const cust = new Map(custRows.map((r) => [r.id, r.name]));
    const proj = new Map(projRows.map((r) => [r.id, r.name]));

    const rows: ArRow[] = aging.detail
      .filter((d) => d.openBalance !== 0)
      .filter((d) => !scope || (d.txnType === "Invoice" ? scope.invoiceIds.has(d.txnId) : scope.customerIds.has(d.customerId)))
      .map((d) => {
        const meta = d.txnType === "Invoice" ? inv.get(d.txnId) : undefined;
        return {
          txnId: d.txnId,
          entryId: meta?.entryId ?? null,
          customerId: d.customerId,
          customer: cust.get(d.customerId) ?? "",
          project: d.projectId ? proj.get(d.projectId) ?? null : null,
          txnType: d.txnType,
          txnNumber: d.txnNumber,
          txnDate: d.txnDate,
          dueDate: d.dueDate,
          currency: d.currency,
          openBalance: d.openBalance,
          daysPastDue: d.daysPastDue,
          bucket: d.bucket,
          stage: meta?.stage || (d.txnType === "Invoice" ? "No stage" : d.txnType),
          escalatedTo: meta?.escalatedTo ?? null,
          escalationType: meta?.escalationType ?? null,
          disputed: !!meta?.dispute,
          promiseDate: meta?.promise ?? null,
        };
      });

    const filtered = filterReceivables(rows, b.filters ?? {});
    // The grid: customers (or any group) down, age bands across, a Total column and row. One lookup, so the
    // answer and a saved report are the same thing.
    if (b.across || b.bands) {
      const grid = crosstabReceivables(filtered, { groupBy: b.groupBy as never, bands: b.bands, limit: b.limit });
      return answer({
        dataset: "receivables", asOf, groupBy: b.groupBy ?? null, across: "age", filters: b.filters ?? {}, matched: filtered.length,
        totals: grid.totals.map((t) => ({ currency: t.currency, count: t.count, amount: t.total })), grid,
        note: "Open balances by age band (days past the due date as at asOf; not yet due is Current), from the AR aging engine, the same figures as the AR Aging report. Each row and the total row add up across; currencies are never added together. Credits are negative. Unapplied customer payments are not included.",
      });
    }
    const s = summariseReceivables(filtered, { groupBy: b.groupBy as never, limit: b.limit, withRows: b.withRows });
    return answer({
      dataset: "receivables", asOf, groupBy: b.groupBy ?? null, filters: b.filters ?? {}, matched: filtered.length,
      totals: s.totals, groups: s.groups, moreGroups: s.moreGroups, rows: s.rows, moreRows: s.moreRows,
      note: "Open balances come from the AR aging engine (synced invoices, credit memos and journals; credits are negative), the same figures as the AR Aging report. Totals are per currency and are never added across currencies. Unapplied customer payments are not included.",
    });
  }

  // payments
  if (b.groupBy && !(PAYMENT_GROUPS as readonly string[]).includes(b.groupBy)) {
    return refuse(bad(`For payments, groupBy is one of: ${PAYMENT_GROUPS.join(", ")}.`));
  }
  const to = b.to ?? b.from ?? today();
  const from = b.from ?? to;
  if (from > to) return refuse(bad("from must not be after to."));
  if (daysBetween(from, to) > MAX_RANGE_DAYS) return refuse(bad(`Ask for at most ${MAX_RANGE_DAYS} days at a time.`));

  const [payRows, custRows] = await Promise.all([
    db.select({
      id: payments.id, customerId: payments.customerId, txnDate: payments.txnDate, total: payments.totalAmount, unapplied: payments.unappliedAmount,
      currency: payments.currency, method: payments.paymentMethod, ref: payments.paymentRef, deposit: payments.depositAccountName,
    }).from(payments).where(and(eq(payments.orgId, orgId), gte(payments.txnDate, from), lte(payments.txnDate, to))),
    db.select({ id: customers.id, name: customers.name }).from(customers).where(eq(customers.orgId, orgId)),
  ]);
  const cust = new Map(custRows.map((r) => [r.id, r.name]));
  const rows: PaymentRow[] = payRows
    .filter((p) => !scope || (p.customerId !== null && scope.customerIds.has(p.customerId)))
    .map((p) => ({
      id: p.id, customerId: p.customerId, customer: p.customerId ? cust.get(p.customerId) ?? "" : "", txnDate: p.txnDate,
      totalAmount: p.total, unappliedAmount: p.unapplied, currency: p.currency, method: p.method, ref: p.ref, depositAccount: p.deposit,
    }));
  const s = summarisePayments(rows, { groupBy: b.groupBy as never, limit: b.limit });
  return answer({
    dataset: "payments", from, to, groupBy: b.groupBy ?? null, matched: rows.length,
    totals: s.totals, groups: s.groups, moreGroups: s.moreGroups, payments: s.rows, morePayments: s.moreRows,
    note: "Payments synced from QuickBooks or Xero. A payment entered very recently may not have synced yet; an admin can check QuickBooks live with qbo_api.",
  });
}
