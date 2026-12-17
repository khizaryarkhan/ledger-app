/**
 * Native transaction documents → General Ledger.
 *
 * Every business document (Invoice, Bill, Payment, …) is posted as a balanced
 * journal entry through lib/ledger.postJournalEntry. This module is the single
 * place the double-entry rules live — the accountant's posting logic — so every
 * form behaves consistently and the GL is always the source of truth.
 *
 * Control accounts (A/R, A/P, Sales Tax) are resolved by the system, never
 * chosen on the form. Tax is computed here from the tax-rate master, never
 * trusted from the client. All amounts are home currency for now.
 *
 * Posting rules (Dr = debit, Cr = credit):
 *   Invoice        Dr A/R (customer)         Cr Income (lines)   Cr Sales Tax
 *   Sales receipt  Dr Bank                   Cr Income (lines)   Cr Sales Tax
 *   Credit note    Dr Income  Dr Sales Tax   Cr A/R (customer)
 *   Refund receipt Dr Income  Dr Sales Tax   Cr Bank
 *   Bill           Dr Expense Dr Sales Tax   Cr A/P (vendor)
 *   Expense        Dr Expense Dr Sales Tax   Cr Bank
 *   Supplier credit Dr A/P (vendor)          Cr Expense (lines)  Cr Sales Tax
 *   Receive payment Dr Bank                  Cr A/R (customer)
 *   Pay bills      Dr A/P (vendor)           Cr Bank
 *   Bank deposit   Dr Bank                   Cr (source accounts, lines)
 *   Transfer       Dr Bank (to)              Cr Bank (from)
 */

import { db } from "@/db";
import { accounts, apTaxRates, organisations, journalEntries, journalLines, transactionLinks, invoices, customers, apSuppliers, apBills, apBillLines, inventoryLots, tradeDocuments, tradeDocumentLines, goodsReceipts, goodsReceiptLines, shipmentLines, salesShipments } from "@/db/schema";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { postJournalEntry, validateEntry, assertNoControlAccounts, LedgerValidationError, type PostLine } from "@/lib/ledger";
import { logEvent } from "@/lib/audit";
import type { DocType } from "@/lib/accounting/numbering";
import { ensureSystemAccounts } from "@/lib/accounting/system-accounts";
import { createLink, deleteLinksByContext } from "@/lib/accounting/links";
import { openDocsForParty, availableCreditsForParty } from "@/lib/accounting/payments";
import { loadItemCostInfo, planIssue, commitReceipt, commitIssue, commitLotIncrease, planCustomerReturn, revalueLot, reverseInventoryByEntry, type ItemCostInfo, type IssuePlan } from "@/lib/inventory/valuation";
import { resolveLocationId } from "@/lib/inventory/locations";
import { resolveTaxCodes } from "@/lib/accounting/tax-engine-server";
import { calcLineTax, aggregateDocumentTax, type TaxComponentAmount } from "@/lib/accounting/tax-engine";
import { settleFlatTax } from "@/lib/accounting/flat-tax";
import { baseQtyOfLine } from "@/lib/inventory/order-options";
import { roundQty } from "@/lib/inventory/round";
import { checkReason, checkReceivedDate } from "@/lib/accounting/entry-reasons";

export type DocLineInput = {
  accountId?: string;
  itemId?: string | null;          // inventory item (drives asset/COGS routing & lots)
  // The goods on this line were already issued and costed when they SHIPPED
  // (Dr cost of sales / Cr inventory at the shipment), so an invoice for them
  // posts revenue only. The item is still named, so its income account resolves
  // and the sales document stays item-driven; this flag only stops the invoice
  // from issuing the stock and booking cost of sales a second time.
  costedAtShipment?: boolean | null;
  // Deliberately post this line somewhere other than the item's configured
  // account. Ignored for tracked purchases, where asset routing is mandatory.
  accountOverride?: boolean | null;
  description?: string | null;
  qty?: number | null;
  rate?: number | null;
  amount: number;                 // net line amount (before tax)
  taxRateId?: string | null;
  // Native tax engine (Phase 3, lib/accounting/tax-engine.ts) — opt-in and
  // mutually exclusive with taxRateId: if set, this line's tax resolves
  // through tax_codes instead of apTaxRates. No UI sends this yet (Phase 3c);
  // every existing document and every org keeps using taxRateId exactly as
  // before until that UI exists. See withTax() in this file for why this
  // can't just be "native orgs use tax_codes" — apTaxRates already holds
  // source='native' rows that native orgs' existing documents depend on.
  taxCodeId?: string | null;
  classId?: string | null;
  /** Per-line project (a purchase line charged to a project). Falls back to the
   *  document's own projectId when blank, so every existing document is unchanged. */
  projectId?: string | null;
  locationId?: string | null;
  lotNo?: string | null;           // purchase receipts: supplier lot/batch no.
  expiryDate?: string | null;      // purchase receipts: lot expiry
  // Pack-level entry (PO / Bill): qty and rate are per ORDER unit, and
  // unitsPerOrderUnit converts to the item's base unit — stock is always
  // counted in base units (baseQtyOfLine). Absent = already base.
  orderUom?: string | null; packLevel?: string | null; unitsPerOrderUnit?: number | null; supplierSkuId?: string | null;
  // The price as the buyer entered it, per a possibly different unit, kept
  // so a reopened document shows what was typed. rate is derived from it.
  priceLevel?: string | null; priceUom?: string | null; unitsPerPriceUnit?: number | null; priceInput?: number | null;
  // Bill only — set when this line was staged from an open Purchase Order's
  // "Add" suggestion (components/new-document-form.tsx). Never read by the
  // posting logic above; closePoLinesOnBill reads it afterward to advance
  // that PO line's billed progress and status. See its own doc comment.
  poLineId?: string | null;
  /** The Estimate / Purchase Order line this document line was converted from (set by convertTradeDoc). */
  tradeLineId?: string | null;
};

export type PostDocInput = {
  /**
   * Credit note / refund receipt / vendor credit: did GOODS come back (or go
   * back)? A credit can equally be a price allowance with nothing returned, so
   * stock moves only when this says so. Customer returns go back into the lots
   * they were sold from; supplier returns leave from that supplier's lots.
   */
  goodsReturned?: boolean;
  type: DocType;
  date: string;                   // YYYY-MM-DD
  docNumber?: string | null;
  memo?: string | null;
  paymentMethod?: string | null;  // Payment / BillPayment method (structured)
  reasonCode?: string | null;     // 0116: credit reason (CreditNote / RefundReceipt / VendorCredit)
  receivedDate?: string | null;   // 0116: when the supplier's bill arrived (Bill / Expense / VendorCredit)
  partyType?: "Customer" | "Vendor" | null;
  partyId?: string | null;
  partyLabel?: string | null;
  bankAccountId?: string | null;   // deposit-to / paid-from / transfer source
  toBankAccountId?: string | null; // transfer destination
  amount?: number | null;          // payment / bill payment / transfer amount
  currency?: string | null;        // transaction currency (defaults to home)
  exchangeRate?: number | null;    // 1 {currency} = {rate} {home}; required when foreign
  allocations?: { targetId: string; amount: number }[]; // payment/bill-payment → invoices/bills
  creditApplications?: { sourceType?: string; sourceId: string; amount: number }[]; // draw down unapplied credits
  dueDate?: string | null;         // Invoice/Bill: when payable (aging basis)
  termsDays?: number | null;       // if dueDate omitted, due = date + termsDays
  reference?: string | null;       // supplier bill no. / customer PO / free ref
  // Whether each line's `amount` already includes tax (Phase 3d). Absent or
  // "exclusive" (the default) is byte-identical to every document posted
  // before this existed — only an explicit "inclusive" changes the maths.
  pricing?: "exclusive" | "inclusive" | null;
  projectId?: string | null;       // header-level project (matches the form's single picker — never per-line)
  /**
   * Physical stock location for any inventory-tracked line on this document.
   * Header-level, matching projectId's precedent — a single document posts to
   * one place. Omitted resolves to the org default.
   */
  locationId?: string | null;
  /**
   * Class/Location for the document's CONTROL account line(s) — A/R, A/P, or
   * the bank/asset account — as opposed to `DocLineInput.classId`/`locationId`,
   * which only ever reach the revenue/expense/item lines (see "double-entry
   * impact" discussion, CLAUDE.md). Deliberately named `control*`, not
   * `classId`/`locationId`, to avoid colliding with the unrelated physical
   * stock `locationId` field above. Header-level like `projectId` — a
   * document's AR/AP/Bank posting is ONE line, so it can only ever carry one
   * class and one location, never a per-revenue-line breakdown.
   */
  controlClassId?: string | null;
  controlLocationId?: string | null;
  lines?: DocLineInput[];
  sweptPaymentIds?: string[];      // Deposit: native Payment entry ids being swept into this deposit
};

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const err = (m: string): never => { throw new LedgerValidationError(m); };
/**
 * Reason + received date for a document, validated (0116). "Today" is one day
 * ahead of the server's UTC date so a user west of Greenwich entering their own
 * today is never refused.
 */
function entryFacts(type: string, date: string, input: PostDocInput, opts: { requireReason?: boolean } = {}) {
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  try {
    return {
      reasonCode: checkReason(type, input.reasonCode, { required: opts.requireReason }),
      receivedDate: checkReceivedDate(type, input.receivedDate, date, tomorrow),
    };
  } catch (e: any) { return err(e.message); }
}

/** Add days to a YYYY-MM-DD date (UTC-safe). */
function addDays(dateStr: string, days: number): string {
  const d = new Date(dateStr + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** Resolve the due date: explicit wins, else date + terms, else null. */
function resolveDueDate(date: string, input: PostDocInput): string | null {
  if (input.dueDate) return input.dueDate;
  if (input.termsDays != null && Number.isFinite(input.termsDays)) return addDays(date, Math.max(0, Math.trunc(input.termsDays)));
  return null;
}
const DATED_TYPES = new Set<DocType>(["Invoice", "Bill"]);

/** Resolve the org's control accounts (A/R, A/P, Sales Tax Payable). */
async function controlAccounts(orgId: string) {
  await ensureSystemAccounts(orgId);
  const rows = await db.select({ id: accounts.id, type: accounts.type, subtype: accounts.subtype, name: accounts.name })
    .from(accounts).where(eq(accounts.orgId, orgId));
  const bySub = (s: string) => rows.find(r => (r.subtype ?? "").toLowerCase() === s.toLowerCase());
  const byType = (t: string) => rows.find(r => (r.type ?? "") === t);
  const ar = bySub("AccountsReceivable") ?? byType("Accounts Receivable");
  const ap = bySub("AccountsPayable") ?? byType("Accounts Payable");
  const tax = bySub("SalesTaxPayable");
  const fx = bySub("ExchangeGainOrLoss");
  // No inventory or COGS account here any more: those are ROLES, resolved per
  // item through its posting group (loadItemCostInfo). Guessing one by subtype
  // picked whichever account happened to match first — COGS could land on
  // Inventory Adjustments, which shares its type.
  return { arId: ar?.id ?? null, apId: ap?.id ?? null, taxId: tax?.id ?? null, fxId: fx?.id ?? null };
}

/**
 * Compute per-line tax. `taxRateId` (every existing document, every org,
 * native or synced) resolves through `apTaxRates` exactly as before this
 * phase — flat `net * pct / 100`, no change. `taxCodeId` is the NEW native
 * engine (Phase 3, lib/accounting/tax-engine.ts): opt-in per line, resolved
 * for the document's OWN date (`asOf`), never "today", so a later rate change
 * never restates a backdated document.
 *
 * This is deliberately NOT keyed on isSyncedOrg(): `apTaxRates` already holds
 * `source: 'native'` rows a native org's EXISTING documents depend on today
 * (confirmed — it's the one shared tax-rate table for every org, synced or
 * not). Switching native orgs over by chart-sync-status alone would silently
 * zero every one of their documents' tax the moment this shipped, since none
 * of their real tax rates exist in the brand-new (empty) tax_codes table.
 * `taxCodeId` only ever gets set once a future UI (Phase 3c) starts sending
 * it — until then this function's behaviour is unchanged for everyone.
 *
 * Every line also carries `taxComponents` (empty unless taxCodeId resolved to
 * a code with components) so the caller can post one journal line per
 * resolved tax account instead of one flat total — see pushTax() below.
 *
 * `pricing` (Phase 3d): "exclusive" (the default — every document before this
 * existed) treats `amount` as the net, tax added on top. "inclusive" treats
 * `amount` as already including tax, backing the net out of it — same math
 * for both the native (taxCodeId) and legacy flat (taxRateId) paths, so a
 * document can mix tax codes and flat rates under one pricing mode without
 * the two disagreeing on what "inclusive" means.
 */
async function withTax(orgId: string, lines: DocLineInput[], opts: { isSale: boolean; asOf: string; pricing: "exclusive" | "inclusive" }) {
  const codeIds = [...new Set(lines.map(l => l.taxCodeId).filter(Boolean) as string[])];
  const codes = codeIds.length ? await resolveTaxCodes(orgId, codeIds, opts.asOf) : new Map();

  const rateIds = [...new Set(lines.filter(l => !l.taxCodeId).map(l => l.taxRateId).filter(Boolean) as string[])];
  const rates = rateIds.length
    ? await db.select({ id: apTaxRates.id, rate: apTaxRates.rate }).from(apTaxRates)
        .where(and(eq(apTaxRates.orgId, orgId), inArray(apTaxRates.id, rateIds)))
    : [];
  const rateById = new Map(rates.map(r => [r.id, Number(r.rate) || 0]));

  // Flat-rate lines are settled together, once per rate on the document total (see flat-tax.ts).
  const flatIdx = lines.map((l, i) => (l.taxCodeId ? -1 : i)).filter(i => i >= 0);
  const flat = settleFlatTax(
    flatIdx.map(i => ({ amount: lines[i].amount, pct: lines[i].taxRateId ? (rateById.get(lines[i].taxRateId!) ?? 0) : 0 })),
    opts.pricing,
  );
  const flatAt = new Map(flatIdx.map((i, k) => [i, flat[k]]));

  return lines.map((l, i) => {
    if (l.taxCodeId) {
      const code = codes.get(l.taxCodeId) ?? null;
      const r = calcLineTax(l.amount, opts.pricing, code, opts.isSale);
      return { ...l, net: r.net, tax: r.taxTotal, taxComponents: r.componentAmounts };
    }
    const f = flatAt.get(i)!;
    return { ...l, net: f.net, tax: f.tax, taxComponents: [] as TaxComponentAmount[] };
  });
}

const seriesFor = (t: DocType): DocType => t;

/** Line-item document types that can be edited in place. */
export const EDITABLE_TYPES = new Set<DocType>(["Invoice", "SalesReceipt", "CreditNote", "RefundReceipt", "Bill", "Expense", "VendorCredit"]);
/** Payments can also be edited — reallocated / amount corrected. */
export const PAYMENT_TYPES = new Set<DocType>(["Payment", "BillPayment"]);
/** Types whose form input we persist so they can be reopened for editing. */
export const EDIT_PAYLOAD_TYPES = new Set<DocType>([...EDITABLE_TYPES, ...PAYMENT_TYPES]);

/**
 * Build the double-entry lines for a sales/purchase document from its form
 * input. Shared by create (postDocument) and edit (updateDocument) so both
 * apply identical accounting rules. Returns transaction-currency lines.
 */
async function buildSalesPurchaseLines(orgId: string, type: DocType, input: PostDocInput, arId: string | null, apId: string | null, taxId: string | null, itemMap?: Map<string, ItemCostInfo>): Promise<PostLine[]> {
  const lines: PostLine[] = [];
  const name = (extra: Partial<PostLine>): Partial<PostLine> =>
    input.partyType && (input.partyId || input.partyLabel)
      ? { nameType: input.partyType, nameId: input.partyId ?? null, nameLabel: input.partyLabel ?? null, ...extra }
      : extra;
  // ── The account a line posts to is DERIVED FROM ITS ITEM, not from the
  // client ────────────────────────────────────────────────────────────────
  // An item carries the accounts it is defined to post through (revenue on
  // sale, expense or inventory asset on purchase). When a line names an item,
  // those accounts ARE the answer — a caller must not be able to redirect an
  // item's postings to an arbitrary account, whether by editing a dropdown or
  // by POSTing a hand-built payload. Letting that through silently corrupts
  // per-item revenue/COGS reporting and, for tracked items, breaks the
  // inventory subledger ↔ GL tie-out (stock moves one way, money another).
  //
  // Only when the item has no account configured for this direction do we fall
  // back to the account the caller supplied, so items that predate this rule
  // (or that were never fully set up) still post rather than hard-failing.
  // An override IS allowed, but only deliberately (`accountOverride`), never by
  // silently sending a different account — a real chart sometimes needs one
  // item posted somewhere else for a single document.
  //
  // EXCEPT on the four ITEM_ONLY_SALES_TYPES below (sales-document refactor,
  // Phase 2, 2026-10-21): there, the fallback and the override are both closed
  // entirely — the client no longer exposes a Chart-of-Accounts line or an
  // override control for these types (new-document-form.tsx's showAccountCol),
  // so a line that still reaches here with no item, or an item with no
  // resolved account, is refused rather than silently posted or dropped.
  // Estimate is the fifth item-only type in the spec but is non-posting — its
  // own equivalent check lives in trade-documents.ts's createTradeDoc.
  // SalesOrder/PurchaseOrder/Bill/Expense/VendorCredit are untouched: the first
  // two are non-posting trade documents, the rest keep their items/accounts
  // SPLIT_TYPES tab.
  const ITEM_ONLY_SALES_TYPES = new Set<DocType>(["Invoice", "SalesReceipt", "CreditNote", "RefundReceipt"]);
  const isItemOnlySale = ITEM_ONLY_SALES_TYPES.has(type);
  const isSale = type === "Invoice" || type === "SalesReceipt" || type === "CreditNote" || type === "RefundReceipt";
  const isReturn = type === "CreditNote" || type === "RefundReceipt";
  const accountFor = (l: DocLineInput): string | undefined => {
    const it = l.itemId && itemMap ? itemMap.get(l.itemId) : undefined;
    if (!it) {
      if (isItemOnlySale && round2(l.amount) !== 0) err("Every line needs a product or service — this document can no longer post to a Chart of Accounts line directly.");
      return l.accountId;                                 // no item → caller's account stands
    }
    // NOT overridable: buying a stock-tracked item capitalises to its inventory
    // asset because a FIFO lot is created against that account. Sending the
    // debit elsewhere would raise stock in the subledger with no matching
    // movement in the GL — a break that never self-corrects.
    if (!isSale && it.tracked) {
      // A vendor credit on a stocked item with NO goods going back is a price
      // credit: it changes what the stock cost, not how much there is, so it
      // can't sit against the inventory account with no lot to carry it.
      if (type === "VendorCredit" && !input.goodsReturned) return it.accounts?.roles.PURCHASE_PRICE_VARIANCE ?? it.assetAccountId!;
      return it.assetAccountId!;                                    // resolved by role — never null once loaded
    }
    if (l.accountOverride && l.accountId && !isItemOnlySale) return l.accountId;
    // A customer return of a stocked item is contra-revenue in its own
    // account (SALES_RETURNS), not a debit buried in the sales line.
    if (isReturn && it.tracked) return it.accounts?.roles.SALES_RETURNS ?? it.incomeAccountId ?? l.accountId;
    const resolved = isSale ? it.incomeAccountId : it.expenseAccountId;
    if (!resolved && isItemOnlySale) {
      err(`"${it.name}" has no ${isSale ? "income" : "expense"} account set — add one in Products & Services before using it on this document.`);
    }
    return resolved ?? l.accountId;
  };
  // Resolve first, THEN drop empty lines — so a line that names an item but no
  // account still posts (it previously vanished from the entry in silence).
  const raw = (input.lines ?? [])
    .map(l => ({ ...l, accountId: accountFor(l) }))
    .filter(l => l.accountId && round2(l.amount) !== 0);
  if (raw.length === 0) err("Add at least one line with an account and amount.");
  // An ACCOUNT line (no stocked item behind it) may not post to an inventory
  // control account: "Raw materials inventory, 500" on a bill's Accounts
  // section would raise stock in the GL with no lot, no quantity and nothing
  // that could ever relieve it. Stock enters the books only with an item.
  await assertNoControlAccounts(orgId, raw.filter(l => !(l.itemId && itemMap?.get(l.itemId)?.tracked)).map(l => ({ accountId: l.accountId! })));
  const priced = await withTax(orgId, raw, { isSale, asOf: input.date, pricing: input.pricing === "inclusive" ? "inclusive" : "exclusive" });
  const netTotal = round2(priced.reduce((s, l) => s + l.net, 0));
  const taxTotal = round2(priced.reduce((s, l) => s + l.tax, 0));
  const grand = round2(netTotal + taxTotal);
  // A line using the new taxCodeId gets one journal line per resolved tax
  // component's account (Phase 3b). Every line still using taxRateId (which
  // is every document today — see withTax()) has an empty taxComponents, so
  // this is empty and posting falls through to the old single-control-account
  // behaviour below — byte-identical to before this phase.
  const taxBreakdown = aggregateDocumentTax(priced.map(l => ({
    net: l.net, gross: round2(l.net + l.tax), taxTotal: l.tax,
    componentAmounts: l.taxComponents, notionalComponentAmounts: [], notionalTotal: 0,
  })), "perLine"); // company-configurable rounding mode is Phase 3c/3d
  /** Post the tax for this document: one line per resolved component when
   *  there is a breakdown (native orgs), else the old flat single line
   *  against the one control account (synced orgs, or a native org whose
   *  code had no components — e.g. "no tax"). */
  const pushTax = (direction: "debit" | "credit", label: string) => {
    if (taxBreakdown.components.length) {
      for (const c of taxBreakdown.components) {
        if (!c.amount) continue;
        const acctId = c.accountId ?? taxId;
        if (!acctId) err(`No account is set up for "${c.name}" — set a sales/purchase account on the tax component, or a liability account on its agency.`);
        lines.push(direction === "debit" ? { accountId: acctId!, debit: c.amount, description: c.name } : { accountId: acctId!, credit: c.amount, description: c.name });
      }
    } else if (taxTotal) {
      if (!taxId) err("No Sales Tax Payable account is set up.");
      lines.push(direction === "debit" ? { accountId: taxId!, debit: taxTotal, description: label } : { accountId: taxId!, credit: taxTotal, description: label });
    }
  };
  // projectId is header-level (the form has one project picker per document,
  // not per line) — applied to every revenue/expense line, never the AR/AP
  // control line itself, matching how class/location already behave and how
  // QBO never puts Customer:Job on the control line either.
  const lineCommon = (l: typeof priced[number]) => ({ description: l.description ?? null, classId: l.classId ?? null, locationId: l.locationId ?? null, projectId: l.projectId ?? input.projectId ?? null });
  // The document's OWN control-account line (A/R, A/P or Bank) posts ONE line
  // for the whole total, so it can only ever carry ONE class/location — set
  // explicitly via the header picker (controlClassId/controlLocationId),
  // never derived from the revenue/expense lines above it.
  const controlDim = { classId: input.controlClassId ?? null, locationId: input.controlLocationId ?? null };

  if (type === "Invoice" || type === "SalesReceipt") {
    for (const l of priced) lines.push({ accountId: l.accountId!, credit: l.net, ...lineCommon(l) });
    pushTax("credit", "Sales tax");
    if (type === "Invoice") {
      if (!arId) err("No Accounts Receivable account is set up.");
      // An invoice needs a REAL customer, not just a typed name. QBO mandates
      // CustomerRef on an Invoice for the same reason: a receivable you can't
      // attribute to a customer record can't be aged, chased or collected.
      // It also used to post to A/R while bridgeNativeInvoice silently skipped
      // it (that bridge returns early without a partyId), leaving the amount
      // in the ledger and invisible to collections — see the "posted-but-
      // unbridged" check in scripts/reconcile-foundation.ts.
      if (!input.partyId) err("Choose the customer from the list — an invoice must be linked to a customer record so it can be collected.");
      lines.push(name({ accountId: arId!, debit: grand, ...controlDim }) as PostLine);
    } else {
      if (!input.bankAccountId) err("Select the account to deposit to.");
      lines.push({ accountId: input.bankAccountId!, debit: grand, description: "Sales receipt", ...controlDim });
    }
  } else if (type === "CreditNote" || type === "RefundReceipt") {
    for (const l of priced) lines.push({ accountId: l.accountId!, debit: l.net, ...lineCommon(l) });
    pushTax("debit", "Sales tax");
    if (type === "CreditNote") {
      if (!arId) err("No Accounts Receivable account is set up.");
      if (!input.partyId && !input.partyLabel) err("Select a customer.");
      lines.push(name({ accountId: arId!, credit: grand, ...controlDim }) as PostLine);
    } else {
      if (!input.bankAccountId) err("Select the account to refund from.");
      lines.push({ accountId: input.bankAccountId!, credit: grand, description: "Refund", ...controlDim });
    }
  } else if (type === "Bill" || type === "Expense") {
    // A negative line (a supplier's discount, or an invoice price below the
    // receipt price) is a credit, not a negative debit the ledger would refuse.
    for (const l of priced) lines.push(l.net >= 0 ? { accountId: l.accountId!, debit: l.net, ...lineCommon(l) } : { accountId: l.accountId!, credit: -l.net, ...lineCommon(l) });
    pushTax("debit", "Input tax");
    if (type === "Bill") {
      if (!apId) err("No Accounts Payable account is set up.");
      if (!input.partyId && !input.partyLabel) err("Select a supplier.");
      lines.push(name({ accountId: apId!, credit: grand, ...controlDim }) as PostLine);
    } else {
      if (!input.bankAccountId) err("Select the account it was paid from.");
      lines.push({ accountId: input.bankAccountId!, credit: grand, description: "Expense", ...controlDim });
    }
  } else { // VendorCredit
    if (!apId) err("No Accounts Payable account is set up.");
    if (!input.partyId && !input.partyLabel) err("Select a supplier.");
    lines.push(name({ accountId: apId!, debit: grand, ...controlDim }) as PostLine);
    for (const l of priced) lines.push({ accountId: l.accountId!, credit: l.net, ...lineCommon(l) });
    pushTax("credit", "Input tax");
  }
  return lines;
}

// ── Perpetual inventory (FIFO) for sales & purchases ──────────────────────────
// Sales relieve stock to COGS at exact lot cost (extra home-currency GL lines);
// purchases create receipt lots (the Dr Inventory is already in the base lines).

const SALES_STOCK = new Set<DocType>(["Invoice", "SalesReceipt"]);
const PURCH_STOCK = new Set<DocType>(["Bill", "Expense"]);

type InvPlan = {
  extraHomeLines: PostLine[];
  issues: { line: DocLineInput; item: ItemCostInfo; plan: IssuePlan; movementType?: "issue_sale" | "return_purchase" }[];
  receipts: { line: DocLineInput; item: ItemCostInfo; unitCost: number }[];
  /** Customer returns: quantities going back into the lots they were sold from. */
  returnsIn: { item: ItemCostInfo; picks: { lotId: string; qty: number; unitCost: number }[] }[];
  /**
   * Resolved during PLANNING, so a bad or foreign location id fails before the
   * journal entry is posted — not afterwards, with a balanced entry already in
   * the ledger and only the stock side left to fail.
   */
  locationId: string | null;
};

/** Build item map for a document's lines (costing metadata). */
async function itemMapForInput(orgId: string, input: PostDocInput): Promise<Map<string, ItemCostInfo>> {
  return loadItemCostInfo(orgId, (input.lines ?? []).map(l => l.itemId ?? "").filter(Boolean) as string[]);
}

/**
 * Plan the inventory side of a sales/purchase document (read-only). For sales,
 * returns the COGS/Inventory GL lines to append (home currency) plus the lot
 * issues to commit. For purchases, returns the receipt lots to create.
 */
async function planDocumentInventory(orgId: string, type: DocType, input: PostDocInput, itemMap: Map<string, ItemCostInfo>, rate: number): Promise<InvPlan> {
  const plan: InvPlan = { extraHomeLines: [], issues: [], receipts: [], returnsIn: [], locationId: null };
  const stockLines = (input.lines ?? []).filter(l => l.itemId && !l.costedAtShipment && itemMap.get(l.itemId)?.tracked && Math.abs(Number(l.qty) || 0) > 0);
  if (!stockLines.length) return plan;
  const RETURN_IN = type === "CreditNote" || type === "RefundReceipt";
  const RETURN_OUT = type === "VendorCredit";
  if ((RETURN_IN || RETURN_OUT) && !input.goodsReturned) return plan;   // a price credit moves no stock
  if ((RETURN_IN || RETURN_OUT) && !input.partyId) err(`Choose the ${RETURN_IN ? "customer" : "supplier"} from the list — returned goods go back into (or out of) the lots that party's transactions moved.`);

  // A sale issues stock, so a Quarantine location is refused here; a purchase
  // may legitimately receive INTO Quarantine pending inspection.
  plan.locationId = await resolveLocationId(orgId, input.locationId, {
    forIssue: SALES_STOCK.has(type) || RETURN_OUT,
    label: "Stock location",
  });

  if (SALES_STOCK.has(type)) {
    for (const l of stockLines) {
      const item = itemMap.get(l.itemId!)!;
      const issue = await planIssue(orgId, item, baseQtyOfLine(l), { locationId: plan.locationId });
      if (issue.totalCost <= 0) continue;
      // COGS_FG for finished / trading goods, COGS_SURPLUS for raw material and
      // WIP sold as surplus — both from the sold item's group.
      const cogsAcct = item.cogsAccountId!;
      const assetAcct = item.assetAccountId!;
      // Lot costs are already in home currency, so COGS/relief are home amounts.
      plan.extraHomeLines.push({ accountId: cogsAcct, debit: round2(issue.totalCost), description: `Cost of goods sold — ${item.name}` });
      plan.extraHomeLines.push({ accountId: assetAcct, credit: round2(issue.totalCost), description: `Inventory relief — ${item.name}` });
      plan.issues.push({ line: l, item, plan: issue });
    }
  } else if (RETURN_IN) {
    // P-14: back into the ORIGINAL lots, at their current cost. Revenue is
    // already Dr Sales returns / Cr A/R; this reverses the cost of sale.
    for (const l of stockLines) {
      const item = itemMap.get(l.itemId!)!;
      const picks = await planCustomerReturn(orgId, item, baseQtyOfLine(l), input.partyId!);
      const cost = round2(picks.reduce((sm, p) => sm + p.qty * p.unitCost, 0));
      if (cost > 0) {
        plan.extraHomeLines.push({ accountId: item.assetAccountId!, debit: cost, description: `Returned to stock — ${item.name}` });
        plan.extraHomeLines.push({ accountId: item.cogsAccountId!, credit: cost, description: `Cost of sale reversed — ${item.name}` });
      }
      plan.returnsIn.push({ item, picks });
    }
  } else if (RETURN_OUT) {
    // Goods back to the supplier: out of the lots THEY supplied, at lot cost.
    // The credit's own amount is what the supplier gives back; any gap between
    // that and what the stock cost is a purchase price variance — the stock
    // account moves by exactly the lot cost, or it stops tying to the lots.
    const supplierLots = await db.select({ id: inventoryLots.id, itemId: inventoryLots.itemId }).from(inventoryLots)
      .where(and(eq(inventoryLots.orgId, orgId), eq(inventoryLots.supplierId, input.partyId!), eq(inventoryLots.status, "Open")));
    for (const l of stockLines) {
      const item = itemMap.get(l.itemId!)!;
      const ids = supplierLots.filter(x => x.itemId === item.id).map(x => x.id);
      if (!ids.length) err(`${item.name}: there is no stock on hand from this supplier to return.`);
      const issue = await planIssue(orgId, item, baseQtyOfLine(l), { restrictLotIds: ids, locationId: plan.locationId });
      const cost = round2(issue.totalCost);
      const credited = round2(round2(l.amount) * rate);
      const diff = round2(credited - cost);
      if (Math.abs(diff) >= 0.005) {
        const ppv = item.accounts?.roles.PURCHASE_PRICE_VARIANCE;
        if (!ppv) err(`${item.name}: its posting group has no Purchase price variance account — map it under Accounting → Setup → Posting Groups.`);
        // The base line credited stock at the credit's amount; bring it to lot cost.
        if (diff > 0) { plan.extraHomeLines.push({ accountId: item.assetAccountId!, debit: diff, description: `Return at lot cost — ${item.name}` }); plan.extraHomeLines.push({ accountId: ppv!, credit: diff, description: `Purchase price variance — ${item.name}` }); }
        else { plan.extraHomeLines.push({ accountId: ppv!, debit: -diff, description: `Purchase price variance — ${item.name}` }); plan.extraHomeLines.push({ accountId: item.assetAccountId!, credit: -diff, description: `Return at lot cost — ${item.name}` }); }
      }
      plan.issues.push({ line: l, item, plan: issue, movementType: "return_purchase" });
    }
  } else if (PURCH_STOCK.has(type)) {
    for (const l of stockLines) {
      const item = itemMap.get(l.itemId!)!;
      // In BASE units: a line of 5 cartons is 3,000 m of stock, and the cost
      // per metre is the line amount over 3,000 — not over 5.
      const qty = baseQtyOfLine(l);
      // Store the lot cost in HOME currency to match the home-currency GL debit
      // (l.amount is transaction currency; rate converts to home).
      const unitCost = qty > 0 ? (round2(l.amount) * rate) / qty : 0;
      plan.receipts.push({ line: l, item, unitCost });
    }
  }
  return plan;
}

/** Commit the planned inventory movements once the journal entry exists. */
async function commitDocumentInventory(orgId: string, type: DocType, plan: InvPlan, entryId: string, refId: string, date: string, input: PostDocInput, actorId: string | null) {
  for (const r of plan.receipts) {
    await commitReceipt(orgId, {
      itemId: r.item.id, qty: baseQtyOfLine(r.line), unitCost: r.unitCost,
      productType: r.item.productType, lotNo: r.line.lotNo ?? null, expiryDate: r.line.expiryDate ?? null,
      supplierId: input.partyType === "Vendor" ? input.partyId ?? null : null, supplierSkuId: r.line.supplierSkuId ?? null,
      sourceType: "purchase", receivedDate: date, refType: type, refId, entryId, createdBy: actorId,
      locationId: plan.locationId,
      note: r.line.description ?? null,
    }).catch(e => console.error("[inventory receipt]", e));
  }
  for (const iss of plan.issues) {
    await commitIssue(orgId, {
      itemId: iss.item.id, plan: iss.plan, movementType: iss.movementType ?? "issue_sale",
      refType: type, refId, entryId, date, createdBy: actorId, note: iss.item.name,
    }).catch(e => console.error("[inventory issue]", e));
  }
  for (const r of plan.returnsIn) {
    await commitLotIncrease(orgId, {
      itemId: r.item.id, picks: r.picks, movementType: "return_sale",
      refType: type, refId, entryId, date, createdBy: actorId, note: `Returned — ${r.item.name}`, locationId: plan.locationId,
    });
  }
}


/**
 * A customer/supplier's currency is set once (from its first transaction) and
 * then permanent — matches the same rule already shown in party-drawer.tsx for
 * the party record itself. Returns null if the party has no currency yet (or
 * no party was given), in which case any currency is still allowed.
 *
 * customers.currency/apSuppliers.currency are NOT NULL columns (a pre-existing
 * default of "EUR" — see db/schema.ts), so "not yet set" is represented as ""
 * (an explicit empty string), not `null` — the party-creation routes
 * (app/api/parties/[type], app/api/customers, app/api/payables/suppliers)
 * all write "" rather than leaving the column to its own default whenever
 * multi-currency is on. `|| null` (not `??`) below treats both the same.
 */
async function resolvePartyCurrency(orgId: string, partyType: "Customer" | "Vendor" | null | undefined, partyId: string | null | undefined): Promise<string | null> {
  if (!partyType || !partyId) return null;
  if (partyType === "Customer") {
    const [row] = await db.select({ currency: customers.currency }).from(customers).where(and(eq(customers.id, partyId), eq(customers.orgId, orgId))).limit(1);
    return row?.currency || null;
  }
  const [row] = await db.select({ currency: apSuppliers.currency }).from(apSuppliers).where(and(eq(apSuppliers.id, partyId), eq(apSuppliers.orgId, orgId))).limit(1);
  return row?.currency || null;
}

/** The party's own payment terms in days, or null when there is no party or none is recorded. */
async function partyPaymentTerms(orgId: string, partyType: "Customer" | "Vendor" | null | undefined, partyId: string | null | undefined): Promise<number | null> {
  if (!partyType || !partyId) return null;
  if (partyType === "Customer") {
    const [row] = await db.select({ t: customers.paymentTerms }).from(customers).where(and(eq(customers.id, partyId), eq(customers.orgId, orgId))).limit(1);
    return row?.t ?? null;
  }
  const [row] = await db.select({ t: apSuppliers.paymentTerms }).from(apSuppliers).where(and(eq(apSuppliers.id, partyId), eq(apSuppliers.orgId, orgId))).limit(1);
  return row?.t ?? null;
}

/** First transaction in a foreign currency assigns the party's currency — never overwrites one already set. */
async function lockPartyCurrency(orgId: string, partyType: "Customer" | "Vendor" | null | undefined, partyId: string | null | undefined, currency: string): Promise<void> {
  if (!partyType || !partyId) return;
  if (partyType === "Customer") {
    await db.update(customers).set({ currency }).where(and(eq(customers.id, partyId), eq(customers.orgId, orgId), sql`(${customers.currency} is null or ${customers.currency} = '')`));
  } else {
    await db.update(apSuppliers).set({ currency }).where(and(eq(apSuppliers.id, partyId), eq(apSuppliers.orgId, orgId), sql`(${apSuppliers.currency} is null or ${apSuppliers.currency} = '')`));
  }
}

/**
 * Convert a set of lines (entered in `currency`) to the home currency the GL is
 * kept in. debit/credit become home amounts; the entered foreign amounts and
 * rate are preserved in fx_*. Per-line rounding can leave home debits ≠ credits
 * by a cent, so the largest line on the heavier side is nudged to re-balance.
 */
function toHome(lines: PostLine[], currency: string, rate: number, home: string): PostLine[] {
  if (currency === home || !(rate > 0) || rate === 1) return lines;
  const conv = lines.map(l => {
    const fd = l.debit ?? 0, fc = l.credit ?? 0;
    return {
      ...l,
      debit: fd ? round2(fd * rate) : 0,
      credit: fc ? round2(fc * rate) : 0,
      currency, exchangeRate: rate,
      fxDebit: fd || null, fxCredit: fc || null,
    } as PostLine;
  });
  const td = round2(conv.reduce((s, l) => s + (l.debit ?? 0), 0));
  const tc = round2(conv.reduce((s, l) => s + (l.credit ?? 0), 0));
  const diff = round2(td - tc);
  if (diff !== 0) {
    const side: "debit" | "credit" = diff > 0 ? "debit" : "credit";
    const target = conv.filter(l => (l[side] ?? 0) > 0).sort((a, b) => (b[side] ?? 0) - (a[side] ?? 0))[0];
    if (target) target[side] = round2((target[side] ?? 0) - Math.abs(diff));
  }
  return conv;
}

type PendingLink = { fromType?: string; fromId?: string; toType: string; toId: string; relation: string; amount: number };

/**
 * Validate and plan a payment / bill payment: check open balances and credits,
 * then distribute each settled document (credits first, then cash) into links,
 * and build the cash entry lines. Shared by create and edit. `excludeContext`
 * ignores links created BY a given transaction when reading open balances — so
 * editing a payment sees the documents it currently settles as available again.
 *
 * Realized FX gain/loss: when an allocation settles a foreign-currency
 * invoice/bill, the control account (AR/AP) must clear at exactly the
 * invoice's OWN original rate (`homeAtOrig`), not this payment's rate —
 * otherwise it never nets to zero. The difference between that and what the
 * payment's own rate implies (`homeAtPay`) is the realized gain/loss, netted
 * across all allocations into one line on `ExchangeGainOrLoss` (already a
 * seeded system account — see controlAccounts' `fxId`). Credit-note/
 * overpayment application against a foreign invoice is deliberately out of
 * scope for now (a credit carries its own independent rate — its own FX
 * event, not solved here) — guarded by rejecting the combination outright
 * rather than silently computing a wrong number.
 */
async function settlePayment(orgId: string, type: DocType, input: PostDocInput, currency: string, rate: number, arId: string | null, apId: string | null, fxId: string | null, excludeContext?: string):
  Promise<{ amt: number; cashLines: PostLine[]; pendingLinks: PendingLink[]; extraHomeLines: PostLine[] }> {
  const isCust = type === "Payment";
  const side = isCust ? "customer" : "vendor";
  const invoiceType = isCust ? "Invoice" : "Bill";
  const controlId = isCust ? arId : apId;
  const amt = round2(input.amount ?? 0); // in `currency` (the party's currency when locked, else home)
  if (!controlId) err(`No ${isCust ? "Accounts Receivable" : "Accounts Payable"} account is set up.`);
  if (!input.partyId && !input.partyLabel) err(isCust ? "Select a customer." : "Select a supplier.");
  if (amt > 0 && !input.bankAccountId) err(isCust ? "Select the account to deposit to." : "Select the account it was paid from.");

  const allocs = (input.allocations ?? []).filter(a => a.targetId && round2(a.amount) > 0);
  const creditApps = (input.creditApplications ?? []).filter(c => c.sourceId && round2(c.amount) > 0);

  let allocatedForeignSum = 0; // sum of allocs' entered amounts, in `currency`
  // Home-currency equivalent of each allocation (at ITS OWN invoice's original
  // rate) — kept in a side map rather than overwriting `a.amount`, since
  // `input` (allocations included) is stored verbatim as sourcePayload for
  // editing later; mutating it would show the wrong (home, not foreign)
  // amount if this payment is ever reopened for edit.
  const homeAllocById = new Map<string, number>();
  if (allocs.length) {
    if (!input.partyId) err("Pick the party from the list to apply to specific documents.");
    const openRows = await openDocsForParty(orgId, side, input.partyId, excludeContext);
    const openById = new Map(openRows.map(o => [o.id, o]));
    const anyForeign = allocs.some(a => openById.get(a.targetId)?.origCurrency);
    if (anyForeign && creditApps.length) err("Applying an existing credit alongside a foreign-currency settlement isn't supported yet — settle this one by cash only.");
    for (const a of allocs) {
      const o = openById.get(a.targetId);
      if (!o) err("An applied document was not found or is already settled.");
      if (o!.origCurrency && o!.origCurrency !== currency) err(`This ${invoiceType.toLowerCase()} was raised in ${o!.origCurrency} — settle it with a payment entered in ${o!.origCurrency}.`);
      const foreignAmt = round2(a.amount);
      if (foreignAmt > o!.openFx + 0.005) err(`Cannot apply more than the open balance (${o!.openFx.toFixed(2)}) of a document.`);
      allocatedForeignSum = round2(allocatedForeignSum + foreignAmt);
      homeAllocById.set(a.targetId, round2(foreignAmt * o!.origRate));
    }
  }
  if (creditApps.length) {
    if (!input.partyId) err("Pick the party from the list to apply credits.");
    const byId = new Map((await availableCreditsForParty(orgId, side, input.partyId, excludeContext)).map(c => [c.id, c]));
    for (const c of creditApps) {
      const src = byId.get(c.sourceId);
      if (!src) err("A selected credit is no longer available.");
      if (round2(c.amount) > src!.open + 0.005) err(`Cannot apply more than a credit's remaining amount (${src!.open.toFixed(2)}).`);
      c.sourceType = src!.sourceType;
    }
  }

  const totalAlloc = round2([...homeAllocById.values()].reduce((s, v) => s + v, 0)); // home currency
  const totalCredit = round2(creditApps.reduce((s, c) => s + round2(c.amount), 0)); // home currency, unchanged
  if (totalCredit > totalAlloc + 0.005) err("Credits applied exceed the amount being settled.");
  const cashNeeded = round2(totalAlloc - totalCredit); // home currency
  const amtHome = round2(amt * rate);
  if (amtHome + 0.005 < cashNeeded) err("Amount received is less than the amount being settled after credits.");
  if (amt <= 0 && creditApps.length === 0) err("Enter an amount received.");

  const pendingLinks: PendingLink[] = [];
  const queue = creditApps.map(c => ({ sourceType: c.sourceType!, sourceId: c.sourceId, left: round2(c.amount) }));
  for (const a of allocs) {
    let need = homeAllocById.get(a.targetId)!; // home currency
    for (const q of queue) {
      if (need <= 0.005) break;
      const take = round2(Math.min(need, q.left));
      if (take > 0) { pendingLinks.push({ fromType: q.sourceType, fromId: q.sourceId, toType: invoiceType, toId: a.targetId, relation: "credit", amount: take }); q.left = round2(q.left - take); need = round2(need - take); }
    }
    if (need > 0.005) pendingLinks.push({ toType: invoiceType, toId: a.targetId, relation: "payment", amount: need });
  }

  const nm = (extra: Partial<PostLine>): Partial<PostLine> =>
    input.partyType && (input.partyId || input.partyLabel)
      ? { nameType: input.partyType, nameId: input.partyId ?? null, nameLabel: input.partyLabel ?? null, ...extra } : extra;

  // Everything here is already home currency and bypasses toHome() entirely
  // (cashLines is always empty — see the note below on why the bank leg
  // can't go through toHome() either, once the control/FX legs live outside
  // of it): toHome()'s own rebalancer assumes it's converting a COMPLETE,
  // already-balanced set of lines, and "fixes" any imbalance by nudging the
  // largest line — feeding it just the bank leg on its own reads as a huge
  // imbalance and zeroes that line out. So the bank leg converts directly
  // here too, using the exact same round2(amt*rate) toHome() would have
  // produced (amtHome, already computed below).
  const cashLines: PostLine[] = [];
  const extraHomeLines: PostLine[] = [];
  // Same header-level control dimension as buildSalesPurchaseLines — a
  // Payment/BillPayment's bank and A/R-or-A/P legs are each ONE line apiece,
  // so they can only ever carry one class/location, set explicitly rather
  // than derived (a payment has no revenue/expense lines to derive from).
  const controlDim = { classId: input.controlClassId ?? null, locationId: input.controlLocationId ?? null };
  if (amt > 0) {
    if (isCust) extraHomeLines.push({ accountId: input.bankAccountId!, debit: amtHome, description: "Payment received", ...controlDim });
    else extraHomeLines.push({ accountId: input.bankAccountId!, credit: amtHome, description: "Bill payment", ...controlDim });
    // Cash beyond what's tied to a specific invoice (over-receipt/on-account)
    // has no "original rate" to honour — it converts at the payment's own rate.
    const unallocatedForeign = round2(amt - allocatedForeignSum);
    const unallocatedHome = round2(unallocatedForeign * rate);
    const controlHome = round2(totalAlloc + unallocatedHome);
    if (Math.abs(controlHome) > 0.005) {
      extraHomeLines.push(nm(isCust ? { accountId: controlId!, credit: controlHome, ...controlDim } : { accountId: controlId!, debit: controlHome, ...controlDim }) as PostLine);
    }
    // The FX line is whatever's left to balance the bank + control legs
    // already pushed above. This single "residue" *is* the realized gain/
    // loss (algebraically: bank + control nets to exactly the FX effect, for
    // both allocated-at-original-rate and unallocated cash) — and it also
    // absorbs any stray sub-cent rounding, the same nudge-the-plug-line
    // technique toHome() itself uses.
    if (fxId) {
      const currentSigned = extraHomeLines.reduce((s, l) => s + (l.debit ?? 0) - (l.credit ?? 0), 0);
      const residue = round2(-currentSigned);
      if (Math.abs(residue) > 0.005) {
        extraHomeLines.push(nm(residue > 0
          ? { accountId: fxId, debit: residue, description: "Realized exchange gain/loss" }
          : { accountId: fxId, credit: -residue, description: "Realized exchange gain/loss" }) as PostLine);
      }
    }
  }
  return { amt, cashLines, pendingLinks, extraHomeLines };
}

/**
 * Build lines + post. Returns the created journal entry (with entryNumber,
 * docNumber, txnNo). Throws LedgerValidationError with a clear message.
 */
/**
 * Internal lot revaluations a caller posts WITH a document (bill-from-receipt's
 * price difference on stock still in its lot). Never read from a request body:
 * they post to an inventory control account, which a user line may not.
 */
export type DocRevaluation = { lotId: string; amount: number; assetAccountId: string; ppvAccountId: string; itemName: string };

export async function postDocument(orgId: string, input: PostDocInput, actorId: string | null, opts?: { revaluations?: DocRevaluation[]; requireReason?: boolean }) {
  const { type, date } = input;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) err("A valid date is required.");
  // An Invoice or Bill that arrives with neither a due date nor terms takes the party's own payment terms. Callers
  // that never choose terms (estimate conversion, invoice from shipments, recurring, EDI) used to post with no due
  // date at all, so the ledger aged them as current while the register dated them due the day they were issued.
  if (DATED_TYPES.has(type) && !input.dueDate && input.termsDays == null) {
    const termsDays = await partyPaymentTerms(orgId, input.partyType, input.partyId);
    if (termsDays != null) input = { ...input, termsDays };
  }
  const facts = entryFacts(type, date, input, { requireReason: opts?.requireReason });

  const [org] = await db.select({ home: organisations.currency, mc: organisations.multicurrencyEnabled })
    .from(organisations).where(eq(organisations.id, orgId)).limit(1);
  const home = org?.home ?? "PKR";
  const currency = (input.currency?.trim() || home).toUpperCase();
  const rate = currency === home ? 1 : (Number(input.exchangeRate) || 0);
  const partyCcy = await resolvePartyCurrency(orgId, input.partyType, input.partyId);
  if (partyCcy && partyCcy !== currency) {
    err(`This ${input.partyType === "Vendor" ? "supplier's" : "customer's"} currency is ${partyCcy} — transactions for them must be entered in ${partyCcy}.`);
  }
  if (currency !== home) {
    if (!org?.mc) err("Enable multi-currency in Settings before entering a foreign-currency transaction.");
    if (!(rate > 0)) err("Enter a valid exchange rate.");
  }

  const lines: PostLine[] = [];
  // Links to create after posting. fromType/fromId default to the new entry
  // (cash payment); credit applications set them to the credit source instead.
  const pendingLinks: { fromType?: string; fromId?: string; toType: string; toId: string; relation: string; amount: number }[] = [];
  const { arId, apId, taxId, fxId } = await controlAccounts(orgId);
  const memo = input.memo?.trim() || null;
  let invPlan: InvPlan | null = null;
  let paymentExtraLines: PostLine[] = [];

  // ── Line-item documents (sales & purchase) ────────────────────────────────
  const SALES = new Set<DocType>(["Invoice", "SalesReceipt", "CreditNote", "RefundReceipt"]);
  const PURCH = new Set<DocType>(["Bill", "Expense", "VendorCredit"]);

  if (SALES.has(type) || PURCH.has(type)) {
    // Sourcing policy, before anything is built. A Bill or Expense carrying a
    // tracked item posts Dr Inventory and creates FIFO lots with no PO in
    // sight, so enforcing this only on Purchase Orders would leave the whole
    // rule bypassable by choosing a different document.
    if (PURCH.has(type)) {
      const msg = await sourcingErrorMessage(orgId, type, input.partyId, input.lines ?? []);
      if (msg) err(msg);
    }
    const itemMap = await itemMapForInput(orgId, input);
    // R-07: an item switched off for sale can't be sold. (Returns and credit
    // notes are exempt — taking back what was sold must always be possible.)
    if (type === "Invoice" || type === "SalesReceipt") {
      const bad = [...new Set((input.lines ?? []).map(l => l.itemId).filter(Boolean) as string[])].map(id => itemMap.get(id)).filter(i => i && !i.canBeSold);
      if (bad.length) err(`${bad.map(i => i!.name).slice(0, 3).join(", ")} ${bad.length === 1 ? "is" : "are"} set as not for sale. Turn on "Can be sold" on the item to sell it.`);
    }
    lines.push(...await buildSalesPurchaseLines(orgId, type, input, arId, apId, taxId, itemMap));
    invPlan = await planDocumentInventory(orgId, type, input, itemMap, rate);
  }

  // ── Money-movement documents ──────────────────────────────────────────────
  else if (type === "Payment" || type === "BillPayment") {
    const s = await settlePayment(orgId, type, input, currency, rate, arId, apId, fxId);
    lines.push(...s.cashLines);
    pendingLinks.push(...s.pendingLinks);
    paymentExtraLines = s.extraHomeLines;
  }
  else if (type === "Transfer") {
    const amt = round2(input.amount ?? 0);
    if (amt <= 0) err("Enter an amount to transfer.");
    if (!input.bankAccountId || !input.toBankAccountId) err("Select both the source and destination accounts.");
    if (input.bankAccountId === input.toBankAccountId) err("Source and destination must be different accounts.");
    // Same header control dimension as every other control-account line —
    // a transfer is two bank legs with no revenue/expense line to derive
    // one from, so the one class/location picked for the document applies
    // to both.
    const controlDim = { classId: input.controlClassId ?? null, locationId: input.controlLocationId ?? null };
    lines.push({ accountId: input.toBankAccountId!, debit: amt, description: "Transfer in", ...controlDim });
    lines.push({ accountId: input.bankAccountId!, credit: amt, description: "Transfer out", ...controlDim });
  }
  else if (type === "Deposit") {
    const raw = (input.lines ?? []).filter(l => l.accountId && round2(l.amount) !== 0);
    if (raw.length === 0) err("Add at least one line with an account and amount.");
    if (!input.bankAccountId) err("Select the account to deposit to.");
    const total = round2(raw.reduce((s, l) => s + round2(l.amount), 0));
    // Each source line keeps its OWN class/location (the form shows a picker
    // per line here, same as Invoice/Bill) — this was silently discarded
    // before (the UI collected it, nothing downstream read it). The single
    // aggregate Bank debit line below gets the header control dimension,
    // like every other control-account line.
    for (const l of raw) lines.push({ accountId: l.accountId!, credit: round2(l.amount), description: l.description ?? null, classId: l.classId ?? null, locationId: l.locationId ?? null });
    lines.push({ accountId: input.bankAccountId!, debit: total, description: "Bank deposit", classId: input.controlClassId ?? null, locationId: input.controlLocationId ?? null });

    // Sweeping a Payment into this deposit is a TRACEABILITY link only — it
    // does not alter either side's postings. Native Payments already post Dr
    // Bank/Cr A(R) directly (there is no Undeposited Funds clearing account in
    // the native model, unlike QBO), so this simply records "this deposit
    // physically bundled these already-posted payments" for audit/navigation,
    // the same way QBO's LinkedTxn lets you jump from a Deposit to the Payment
    // it swept. The swept amount is read from the payment's own posting, never
    // trusted from the client.
    for (const paymentId of new Set(input.sweptPaymentIds ?? [])) {
      const [payEntry] = await db.select().from(journalEntries)
        .where(and(eq(journalEntries.id, paymentId), eq(journalEntries.orgId, orgId), eq(journalEntries.sourceType, "Payment")))
        .limit(1);
      if (!payEntry) err("A selected payment to sweep was not found.");
      const [sum] = await db.select({ total: sql<string>`sum(${journalLines.debit})` })
        .from(journalLines).where(eq(journalLines.entryId, paymentId));
      const amount = round2(Number(sum?.total ?? 0));
      if (amount > 0) pendingLinks.push({ toType: "Payment", toId: paymentId, relation: "deposit_sweep", amount });
    }
  }
  else {
    err(`Unsupported document type: ${type}`);
  }

  // A pure credit application (payment with no cash) posts no journal entry —
  // it's a re-allocation of existing AR/AP credits, recorded via links only.
  // (Payment/BillPayment's cash+control+FX lines all live in
  // paymentExtraLines now, not `lines` — see settlePayment.)
  let entry: Awaited<ReturnType<typeof postJournalEntry>> | null = null;
  if (lines.length > 0 || paymentExtraLines.length > 0) {
    // Inventory cost lines (COGS/relief) are already home currency — append them
    // after FX conversion so the rate isn't applied to them a second time.
    const homeLines = toHome(lines, currency, rate, home);
    if (invPlan) homeLines.push(...invPlan.extraHomeLines);
    homeLines.push(...paymentExtraLines);
    // P-03: the share of a price difference that belongs to stock still in its
    // lot moves from purchase price variance into the lot's stock account.
    for (const r of opts?.revaluations ?? []) {
      const a = round2(r.amount);
      if (a > 0) { homeLines.push({ accountId: r.assetAccountId, debit: a, description: `Price difference into stock — ${r.itemName}` }); homeLines.push({ accountId: r.ppvAccountId, credit: a, description: `Price difference into stock — ${r.itemName}` }); }
      else if (a < 0) { homeLines.push({ accountId: r.ppvAccountId, debit: -a, description: `Price difference out of stock — ${r.itemName}` }); homeLines.push({ accountId: r.assetAccountId, credit: -a, description: `Price difference out of stock — ${r.itemName}` }); }
    }
    entry = await postJournalEntry({
      orgId,
      entryDate: date,
      memo,
      docNumber: input.docNumber ?? null,
      series: seriesFor(type),
      sourceType: type,
      createdBy: actorId,
      dueDate: DATED_TYPES.has(type) ? resolveDueDate(date, input) : null,
      reference: input.reference?.trim() || null,
      paymentMethod: PAYMENT_TYPES.has(type) ? (input.paymentMethod?.trim() || null) : null,
      reasonCode: facts.reasonCode,
      receivedDate: facts.receivedDate,
      sourcePayload: EDIT_PAYLOAD_TYPES.has(type) ? input : null,
      lines: homeLines,
    });
  }

  // Commit the FIFO lot movements now the entry id exists.
  if (invPlan && entry) await commitDocumentInventory(orgId, type, invPlan, entry.id, entry.id, date, input, actorId);
  if (entry) for (const r of opts?.revaluations ?? []) {
    if (Math.abs(round2(r.amount)) < 0.005) continue;
    await revalueLot(orgId, { lotId: r.lotId, deltaTotal: round2(r.amount), refType: type, refId: entry.id, entryId: entry.id, date, createdBy: actorId, note: `Invoice price difference — ${r.itemName}` });
  }

  // Create the settlement links (cash from the new entry, credits from their
  // source documents) — everything the open balances are derived from.
  for (const pl of pendingLinks) {
    const fromId = pl.fromId ?? entry?.id;
    if (!fromId) continue;
    await createLink(orgId, { fromType: pl.fromType ?? type, fromId, toType: pl.toType, toId: pl.toId, relation: pl.relation, amount: pl.amount, contextEntryId: entry?.id ?? fromId }, actorId)
      .catch(e => console.error("[documents] link creation failed:", e));
  }

  // First transaction for a party assigns its currency going forward.
  if (entry && org?.mc && !partyCcy) await lockPartyCurrency(orgId, input.partyType, input.partyId, currency).catch(e => console.error("[lock party currency]", e));

  // Mirror native invoices into the Receivable module and native bills into the
  // Payables module, and keep any invoices a payment just settled in sync.
  //
  // The Invoice bridge must NOT fail silently: a native Invoice that posts to
  // A/R but never reaches the `invoices` table is invisible to the Collections
  // Board, the Invoice list and AR Aging — exactly the "posted but missing
  // from its subledger" failure mode lib/accounting/reconcile.ts's
  // `ar_posted_unbridged` check exists to catch after the fact. A bare
  // `.catch(console.error)` here used to swallow ANY error from
  // bridgeNativeInvoice (a DB write failure, a bug, a transient neon-http
  // hiccup — not just the already-guarded missing-partyId case) into a
  // server log line nobody watches in real time, while the caller still got
  // back a success response. We can't roll back the journal entry itself
  // (neon-http has no transactions and inventory/links may already be
  // committed above), so the entry stands, but the caller must be told the
  // receivable did not make it into collections rather than being told it
  // succeeded.
  if (entry && type === "Invoice") {
    try {
      await bridgeNativeInvoice(orgId, entry.id, entry.docNumber, input, home);
    } catch (e) {
      console.error(`[bridge invoice] entry ${entry.id} (${entry.docNumber ?? "no doc #"}) posted to the ledger but failed to mirror into collections:`, e);
      err(`Invoice ${entry.docNumber ?? entry.id} was posted to the ledger, but could not be recorded in Receivables (${e instanceof Error ? e.message : "unknown error"}). The journal entry was NOT rolled back — re-open it and save again, or run the reconciliation check (ar_posted_unbridged) before assuming it is missing.`);
    }
  }
  if (entry && type === "Bill") {
    try {
      await bridgeNativeBill(orgId, entry.id, entry.docNumber, input, home);
    } catch (e) {
      console.error(`[bridge bill] entry ${entry.id} (${entry.docNumber ?? "no doc #"}) posted to the ledger but failed to mirror into Payables:`, e);
      err(`Bill ${entry.docNumber ?? entry.id} was posted to the ledger, but could not be recorded in Payables (${e instanceof Error ? e.message : "unknown error"}). The journal entry was NOT rolled back — re-open it and save again, or run the reconciliation check (ap_posted_unbridged) before assuming it is missing.`);
    }
  }
  if (entry && type === "Bill") {
    const poLines = (input.lines ?? [])
      .filter((l): l is DocLineInput & { poLineId: string } => !!l.poLineId)
      .map(l => ({ lineId: l.poLineId, amount: l.amount }));
    if (poLines.length) await closePoLinesOnBill(orgId, poLines, entry.id, actorId).catch(e => {
      console.error("[close po lines]", e);
      err(`Bill ${entry.docNumber ?? entry.id} was posted, but the purchase order it was raised from could not be updated (${e instanceof Error ? e.message : "unknown error"}). Open the bill and save it again to retry.`);
    });
  }
  if (entry && (type === "Payment" || type === "BillPayment")) {
    for (const id of [...new Set(pendingLinks.filter(pl => pl.toType === "Invoice").map(pl => pl.toId))]) await syncNativeInvoicePaid(orgId, id).catch(() => {});
    for (const id of [...new Set(pendingLinks.filter(pl => pl.toType === "Bill").map(pl => pl.toId))]) await syncNativeBillPaid(orgId, id).catch(e => console.error("[sync bill paid]", e));
  }
  if (entry) {
    logEvent({ orgId, eventType: "document_created", docType: "ledger", docId: entry.id, actorId, meta: { sourceType: type, docNumber: entry.docNumber } })
      .catch(e => console.error("[audit] document_created failed:", e));
  }
  return entry ?? ({ id: null, docNumber: null, txnNo: null } as any);
}

/**
 * Edit a posted line-item document IN PLACE (Invoice/Bill/Credit note/…). The
 * ledger stays consistent: we rebuild the double-entry from the new form input
 * and replace the entry's lines, keeping its identity (id, TXN no, entry no,
 * type). Guarded — a document that is reversed, in a closed period, or has
 * actually been settled (a payment or credit applied) can't be silently
 * edited; delete and recreate it instead.
 */
/**
 * Whether money has actually been SETTLED against this document — a payment
 * or credit applied to it, or (if this document itself is a credit) its own
 * unapplied balance drawn down elsewhere. A provenance link (a PO/GRN this
 * document was created from or converted into) is deliberately NOT this —
 * see deleteDocument's own inbound/outUsed checks, which this mirrors so
 * editing and deleting agree on exactly the same rule.
 */
export async function hasSettlementLink(orgId: string, entryId: string): Promise<boolean> {
  const [inbound] = await db.select({ id: transactionLinks.id }).from(transactionLinks)
    .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.toId, entryId), inArray(transactionLinks.relation, ["payment", "credit"]))).limit(1);
  if (inbound) return true;
  const [outUsed] = await db.select({ id: transactionLinks.id }).from(transactionLinks)
    .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.fromId, entryId), sql`${transactionLinks.contextEntryId} is distinct from ${entryId}`)).limit(1);
  return !!outUsed;
}

export async function updateDocument(orgId: string, entryId: string, input: PostDocInput, actorId: string | null, opts?: { revaluations?: DocRevaluation[] }) {
  const [entry] = await db.select().from(journalEntries)
    .where(and(eq(journalEntries.id, entryId), eq(journalEntries.orgId, orgId))).limit(1);
  if (!entry) err("Transaction not found.");
  const type = entry.sourceType as DocType;
  const isPayment = PAYMENT_TYPES.has(type);
  if (!EDITABLE_TYPES.has(type) && !isPayment) err("This transaction type can't be edited in place — delete it and re-enter instead.");
  if (entry.status === "Reversed") err("This transaction has been reversed and can't be edited.");

  const date = input.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) err("A valid date is required.");
  const [org] = await db.select({ home: organisations.currency, mc: organisations.multicurrencyEnabled, lock: organisations.bookCloseDate })
    .from(organisations).where(eq(organisations.id, orgId)).limit(1);
  const lock = org?.lock ?? null;
  if (lock && (entry.entryDate <= lock || date <= lock)) err(`The books are closed through ${lock}. Reopen the period to edit here.`);

  const home = org?.home ?? "PKR";
  const currency = (input.currency?.trim() || home).toUpperCase();
  const rate = currency === home ? 1 : (Number(input.exchangeRate) || 0);
  const partyCcy = await resolvePartyCurrency(orgId, input.partyType, input.partyId);
  if (partyCcy && partyCcy !== currency) {
    err(`This ${input.partyType === "Vendor" ? "supplier's" : "customer's"} currency is ${partyCcy} — transactions for them must be entered in ${partyCcy}.`);
  }
  if (currency !== home) {
    if (!org?.mc) err("Enable multi-currency before entering a foreign-currency transaction.");
    if (!(rate > 0)) err("Enter a valid exchange rate.");
  }
  const { arId, apId, taxId, fxId } = await controlAccounts(orgId);

  let built: PostLine[];
  let pendingLinks: PendingLink[] = [];
  let invPlan: InvPlan | null = null;

  if (isPayment) {
    // The payment's unapplied credit must not have been used elsewhere.
    const foreign = await db.select({ id: transactionLinks.id }).from(transactionLinks)
      .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.fromId, entryId), sql`${transactionLinks.contextEntryId} is distinct from ${entryId}`)).limit(1);
    if (foreign.length) err("This payment's credit has been applied to another transaction — undo that first before editing this payment.");
    // Plan the new settlement, ignoring this payment's own current links.
    const s = await settlePayment(orgId, type, input, currency, rate, arId, apId, fxId, entryId);
    if (s.amt <= 0) err("A payment needs an amount received — to remove it entirely, delete it instead.");
    built = toHome(s.cashLines, currency, rate, home);
    built.push(...s.extraHomeLines);
    pendingLinks = s.pendingLinks;
    await validateEntry(orgId, built); // payment: balance + account checks before we touch stored data
  } else {
    // Line-item document: block editing only when something has actually been
    // SETTLED against it (a payment or credit applied) — a provenance link
    // (a PO/GRN this document was created from, or that it later became a
    // Bill from) records history, not money moved, and is never a reason to
    // block a correction. Same rule deleteDocument below already enforces.
    if (await hasSettlementLink(orgId, entryId)) {
      err("This document has payments or credits applied to it — remove those first before editing.");
    }
    const itemMap = await itemMapForInput(orgId, input);
    built = toHome(await buildSalesPurchaseLines(orgId, type, input, arId, apId, taxId, itemMap), currency, rate, home);
    // Validate the base entry (balance + accounts) BEFORE mutating inventory —
    // a bad edit (missing customer, zero lines) must not strand the lots.
    await validateEntry(orgId, built);
    // Now safe to unwind this document's prior inventory (blocked if the stock
    // has since been consumed) and re-plan against the restored FIFO lots.
    try { await reverseInventoryByEntry(orgId, entryId); }
    catch (e: any) { err(e?.message || "Inventory from this document has already been used downstream — undo that first before editing."); }
    invPlan = await planDocumentInventory(orgId, type, input, itemMap, rate);
    if (invPlan) built.push(...invPlan.extraHomeLines); // balanced Dr/Cr pairs — entry stays balanced
    // Same price-difference-into-stock mechanic postDocument applies on create
    // (see its own comment) — editBillFromReceipts is the one caller today.
    for (const r of opts?.revaluations ?? []) {
      const a = round2(r.amount);
      if (a > 0) { built.push({ accountId: r.assetAccountId, debit: a, description: `Price difference into stock — ${r.itemName}` }); built.push({ accountId: r.ppvAccountId, credit: a, description: `Price difference into stock — ${r.itemName}` }); }
      else if (a < 0) { built.push({ accountId: r.ppvAccountId, debit: -a, description: `Price difference out of stock — ${r.itemName}` }); built.push({ accountId: r.assetAccountId, credit: -a, description: `Price difference out of stock — ${r.itemName}` }); }
    }
  }

  // A reason is not forced on edit: a credit raised before 0116 must stay
  // correctable. One that is given is still validated.
  const facts = entryFacts(type, date, input);
  await db.update(journalEntries).set({
    entryDate: date,
    memo: input.memo?.trim() || null,
    docNumber: input.docNumber?.trim() || entry.docNumber,
    dueDate: DATED_TYPES.has(type) ? resolveDueDate(date, input) : null,
    reference: input.reference?.trim() || null,
    ...(input.reasonCode !== undefined ? { reasonCode: facts.reasonCode } : {}),
    ...(input.receivedDate !== undefined ? { receivedDate: facts.receivedDate } : {}),
    updatedAt: new Date(), updatedBy: actorId,
    sourcePayload: input,
  }).where(eq(journalEntries.id, entryId));

  await db.delete(journalLines).where(and(eq(journalLines.orgId, orgId), eq(journalLines.entryId, entryId)));
  await db.insert(journalLines).values(built.map((l, i) => ({
    orgId, entryId, lineNo: i + 1, accountId: l.accountId,
    description: l.description ?? null,
    debit: round2(Number(l.debit ?? 0)).toFixed(2), credit: round2(Number(l.credit ?? 0)).toFixed(2),
    classId: l.classId ?? null, locationId: l.locationId ?? null,
    // Create writes these through postJournalEntry; the edit path re-inserts the
    // lines itself and used to drop them, wiping a posted document's project
    // from the ledger on any unrelated edit.
    costCentreId: l.costCentreId ?? null, projectId: l.projectId ?? null,
    customerId: l.customerId ?? (l.nameType === "Customer" ? l.nameId ?? null : null),
    nameType: l.nameType ?? null, nameId: l.nameId ?? null, nameLabel: l.nameLabel ?? null,
    currency: l.currency ?? null, exchangeRate: l.exchangeRate != null ? String(l.exchangeRate) : null,
    fxDebit: l.fxDebit != null ? round2(Number(l.fxDebit)).toFixed(2) : null,
    fxCredit: l.fxCredit != null ? round2(Number(l.fxCredit)).toFixed(2) : null,
  })));

  // For payments: replace the settlement links (cash + credit) with the new plan.
  if (isPayment) {
    // Invoices this payment used to touch (to re-sync after reallocation).
    const oldTargets = await db.select({ toId: transactionLinks.toId, toType: transactionLinks.toType }).from(transactionLinks)
      .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.contextEntryId, entryId)));
    await deleteLinksByContext(orgId, entryId);
    for (const pl of pendingLinks) {
      await createLink(orgId, { fromType: pl.fromType ?? type, fromId: pl.fromId ?? entryId, toType: pl.toType, toId: pl.toId, relation: pl.relation, amount: pl.amount, contextEntryId: entryId }, actorId)
        .catch(e => console.error("[documents] link (edit) failed:", e));
    }
    const affected = new Set<string>([
      ...oldTargets.filter(t => t.toType === "Invoice").map(t => t.toId),
      ...pendingLinks.filter(pl => pl.toType === "Invoice").map(pl => pl.toId),
    ]);
    for (const id of affected) await syncNativeInvoicePaid(orgId, id).catch(() => {});
    const affectedBills = new Set<string>([
      ...oldTargets.filter(t => t.toType === "Bill").map(t => t.toId),
      ...pendingLinks.filter(pl => pl.toType === "Bill").map(pl => pl.toId),
    ]);
    for (const id of affectedBills) await syncNativeBillPaid(orgId, id).catch(e => console.error("[sync bill paid]", e));
  } else if (type === "Invoice") {
    // Same "must not fail silently" reasoning as the create path above — an
    // edit that changes the GL entry but fails to re-sync the `invoices` row
    // would leave collections showing stale amounts with no indication
    // anything went wrong.
    try {
      await bridgeNativeInvoice(orgId, entryId, input.docNumber?.trim() || entry.docNumber, input, home);
    } catch (e) {
      console.error(`[bridge invoice edit] entry ${entryId} was updated but failed to mirror into collections:`, e);
      err(`This invoice's ledger entry was updated, but the change could not be saved to Receivables (${e instanceof Error ? e.message : "unknown error"}). Re-open it and save again, or run the reconciliation check before assuming the totals are wrong.`);
    }
  } else if (type === "Bill") {
    await bridgeNativeBill(orgId, entryId, input.docNumber?.trim() || entry.docNumber, input, home).catch(e => {
      console.error("[bridge bill edit]", e);
      err(`The bill was updated in the ledger, but Payables could not be updated (${e instanceof Error ? e.message : "unknown error"}). Save it again to retry.`);
    });
  }

  // Re-apply the inventory lot movements for the edited document.
  if (invPlan) await commitDocumentInventory(orgId, type, invPlan, entryId, entryId, date, input, actorId);
  for (const r of opts?.revaluations ?? []) {
    if (Math.abs(round2(r.amount)) < 0.005) continue;
    await revalueLot(orgId, { lotId: r.lotId, deltaTotal: round2(r.amount), refType: type, refId: entryId, entryId, date, createdBy: actorId, note: `Invoice price difference — ${r.itemName}` });
  }

  logEvent({ orgId, eventType: "document_edited", docType: "ledger", docId: entryId, actorId, meta: { sourceType: type, docNumber: input.docNumber?.trim() || entry.docNumber } })
    .catch(e => console.error("[audit] document_edited failed:", e));

  return { id: entryId, docNumber: input.docNumber?.trim() || entry.docNumber, txnNo: entry.txnNo, edited: true };
}

// ── Receivable bridge ─────────────────────────────────────────────────────────
// A native Invoice is a receivable, so it must also appear in the Receivable /
// collections module (the `invoices` table). We upsert a linked row keyed by the
// GL entry id, and keep its paid status in sync from the links graph.

/** Create or update the collections `invoices` row for a native Invoice entry. */
async function bridgeNativeInvoice(orgId: string, entryId: string, docNumber: string | null, input: PostDocInput, home: string) {
  // Invoice posting now requires a picked customer (see buildLines), so this
  // can only be reached with one. Kept as a loud guard rather than a silent
  // return: skipping quietly is what left an 800k invoice in the A/R control
  // account with no receivable row and no way to notice.
  if (!input.partyId) {
    console.error(`[bridge invoice] entry ${entryId} has no partyId — receivable NOT mirrored into collections`);
    return;
  }
  // Count the same lines the GL entry posted. A line carrying an item but no
  // explicit account still posts (its account is derived from the item), so
  // filtering on accountId alone would understate the receivable against the
  // journal entry it mirrors.
  const priced = await withTax(orgId, (input.lines ?? []).filter(l => (l.accountId || l.itemId) && round2(l.amount) !== 0), { isSale: true, asOf: input.date, pricing: input.pricing === "inclusive" ? "inclusive" : "exclusive" });
  const net = round2(priced.reduce((s, l) => s + l.net, 0));
  const tax = round2(priced.reduce((s, l) => s + l.tax, 0));
  const total = round2(net + tax);
  const dueDate = resolveDueDate(input.date, input) ?? input.date;
  const [existing] = await db.select({ id: invoices.id, paid: invoices.paid }).from(invoices)
    .where(and(eq(invoices.orgId, orgId), eq(invoices.journalEntryId, entryId))).limit(1);
  const common = {
    customerId: input.partyId, projectId: input.projectId ?? null, invoiceNumber: docNumber ?? "", invoiceDate: input.date, dueDate,
    currency: (input.currency?.trim() || home) as any, amount: net, taxAmount: tax, total,
    poNumber: input.reference?.trim() || null, txnType: "Invoice", source: "native", updatedAt: new Date(),
  };
  if (existing) {
    const paid = Number(existing.paid) || 0;
    await db.update(invoices).set({ ...common, paymentStatus: paid <= 0.005 ? "Unpaid" : paid >= total - 0.005 ? "Paid" : "Partially Paid" }).where(eq(invoices.id, existing.id));
  } else {
    await db.insert(invoices).values({ orgId, journalEntryId: entryId, paid: 0, paymentStatus: "Unpaid", ...common } as any);
  }
}

// ── Payable bridge ────────────────────────────────────────────────────────────
// The mirror of the receivable bridge above. A native Bill is a payable, so it
// must also appear in the Payables workflow module (`ap_bills`) — otherwise a
// bill posted through the accounting form is invisible to approvals, payment
// runs and the AP dashboard, which was the case until this bridge existed.
//
// Only source='native' bills are bridged this way. A bill mirrored from
// QBO/Xero/Sage already has its own `ap_bills` row written by the sync, and
// its ledger lives in the provider — posting or re-bridging those here would
// double-count the liability.

/** Create or update the Payables `ap_bills` row (+ lines) for a native Bill entry. */
async function bridgeNativeBill(orgId: string, entryId: string, docNumber: string | null, input: PostDocInput, home: string) {
  // Same line filter the GL entry used — a line carrying an item but no
  // explicit account still posts (its account comes from the item), so
  // filtering on accountId alone would understate the payable.
  const priced = await withTax(orgId, (input.lines ?? []).filter(l => (l.accountId || l.itemId) && round2(l.amount) !== 0), { isSale: false, asOf: input.date, pricing: input.pricing === "inclusive" ? "inclusive" : "exclusive" });
  const net = round2(priced.reduce((s, l) => s + l.net, 0));
  const tax = round2(priced.reduce((s, l) => s + l.tax, 0));
  const total = round2(net + tax);
  const dueDate = resolveDueDate(input.date, input) ?? input.date;

  const [existing] = await db.select({ id: apBills.id, amountPaid: apBills.amountPaid }).from(apBills)
    .where(and(eq(apBills.orgId, orgId), eq(apBills.entryId, entryId))).limit(1);

  const paid = Number(existing?.amountPaid) || 0;
  const common = {
    supplierId: input.partyId ?? null,
    billNumber: docNumber ?? "",
    reference: input.reference?.trim() || null,
    billDate: input.date,
    dueDate,
    currency: (input.currency?.trim() || home) as any,
    subtotal: net, taxTotal: tax, total,
    balance: round2(total - paid),
    accountingPaymentStatus: paid <= 0.005 ? "Unpaid" : paid >= total - 0.005 ? "Paid" : "Partially Paid",
    source: "native",
    updatedAt: new Date(),
  };

  const billId = existing?.id ?? (await db.insert(apBills).values({
    orgId, entryId, amountPaid: 0,
    // Posted straight from the accounting form, so it has already been
    // "entered" by someone with posting rights — it joins the workflow at
    // Pending Review rather than as an unreviewed import.
    workflowStatus: "Pending Review",
    ...common,
  } as any).returning({ id: apBills.id }))[0].id;

  if (existing) await db.update(apBills).set(common as any).where(eq(apBills.id, billId));

  // Lines are a projection of the posted entry — rewrite them wholesale so an
  // edited bill can't leave stale lines behind (same delete+reinsert the GL
  // itself uses in updateDocument).
  await db.delete(apBillLines).where(and(eq(apBillLines.orgId, orgId), eq(apBillLines.billId, billId)));
  if (priced.length) {
    await db.insert(apBillLines).values(priced.map((l, i) => ({
      orgId, billId, lineNumber: i + 1,
      itemId: l.itemId ?? null,
      description: l.description ?? null,
      quantity: l.qty ?? 1,
      unitPrice: l.rate ?? l.net,
      accountId: l.accountId ?? null,
      taxRateId: l.taxRateId ?? null,
      classId: l.classId ?? null,
      departmentId: l.locationId ?? null,
      lineSubtotal: l.net, lineTax: l.tax, lineTotal: round2(l.net + l.tax),
    })) as any);
  }
}

/**
 * Close out Purchase Order lines that were staged straight onto a Bill draft
 * (the New Bill screen's "Add from purchase order" suggestion — see
 * components/new-document-form.tsx's addPoToBill and app/api/accounting/
 * bill-suggestions/route.ts). Mirrors exactly what lib/accounting/
 * trade-documents.ts's convertTradeDoc does for a single-PO conversion:
 * advance each line's invoiced (net) amount, recompute the PO's status, and
 * link it to the Bill — except lines from SEVERAL POs may land on one Bill
 * here, so this groups by PO first and applies the same steps per PO.
 *
 * Lives in this file rather than trade-documents.ts to avoid a circular
 * import (trade-documents.ts already imports postDocument from here); the
 * small duplication is the known, accepted trade-off. The one simplification
 * versus convertTradeDoc: the po_bill link's amount here is net-only (no
 * tax-rate lookup), since the net invoicedAmount figure — not the link's
 * amount — is what actually drives whether a PO line is considered billed.
 */
async function closePoLinesOnBill(orgId: string, poLines: { lineId: string; amount: number }[], entryId: string, actorId: string | null) {
  if (!poLines.length) return;
  const billedById = new Map(poLines.map(l => [l.lineId, round2(l.amount)]));
  const touched = await db.select({ documentId: tradeDocumentLines.documentId }).from(tradeDocumentLines)
    .where(and(eq(tradeDocumentLines.orgId, orgId), inArray(tradeDocumentLines.id, [...billedById.keys()])));
  const poIds = [...new Set(touched.map(t => t.documentId))];

  for (const poId of poIds) {
    const poAllLines = await db.select().from(tradeDocumentLines).where(and(eq(tradeDocumentLines.orgId, orgId), eq(tradeDocumentLines.documentId, poId)));
    let linkedAmount = 0;
    for (const l of poAllLines) {
      const net = billedById.get(l.id);
      if (net == null) continue;
      await db.update(tradeDocumentLines).set({ invoicedAmount: round2(Number(l.invoicedAmount) + net).toFixed(2) }).where(eq(tradeDocumentLines.id, l.id));
      linkedAmount = round2(linkedAmount + net);
    }
    const totalNet = round2(poAllLines.reduce((s, l) => s + Number(l.amount), 0));
    const invoicedNet = round2(poAllLines.reduce((s, l) => s + Number(l.invoicedAmount) + (billedById.get(l.id) ?? 0), 0));
    const status = invoicedNet >= totalNet - 0.005 ? "Closed" : invoicedNet > 0.005 ? "Partial" : "Open";
    const [doc] = await db.select({ convertedEntryId: tradeDocuments.convertedEntryId }).from(tradeDocuments).where(eq(tradeDocuments.id, poId)).limit(1);
    await db.update(tradeDocuments).set({ status, convertedEntryId: doc?.convertedEntryId ?? entryId, updatedAt: new Date() }).where(eq(tradeDocuments.id, poId));
    if (linkedAmount > 0) await createLink(orgId, { fromType: "PurchaseOrder", fromId: poId, toType: "Bill", toId: entryId, relation: "po_bill", amount: linkedAmount }, actorId);
  }
}

/** Remove the bridged Payables row when its GL entry is deleted or reversed. */
async function unbridgeNativeBill(orgId: string, entryId: string) {
  await db.delete(apBills).where(and(eq(apBills.orgId, orgId), eq(apBills.entryId, entryId))); // lines cascade
}

/**
 * Recompute a native bill's paid/balance/status in Payables from the payment
 * and credit links applied to its GL entry. The Payables row (ap_bills) is a
 * cache of the settlement graph, like invoices.paid — before this existed a
 * paid native bill stayed "Unpaid" with its full balance.
 */
export async function syncNativeBillPaid(orgId: string, billEntryId: string) {
  const [bill] = await db.select({ id: apBills.id, total: apBills.total }).from(apBills)
    .where(and(eq(apBills.orgId, orgId), eq(apBills.entryId, billEntryId))).limit(1);
  if (!bill) return;
  const [applied] = await db.select({ amt: sql<string>`coalesce(sum(${transactionLinks.amount}),0)` }).from(transactionLinks)
    .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.toId, billEntryId), inArray(transactionLinks.relation, ["payment", "credit"])));
  const total = Number(bill.total) || 0;
  const paid = round2(Math.min(Number(applied?.amt ?? 0), total));
  await db.update(apBills).set({
    amountPaid: paid,
    balance: round2(total - paid),
    accountingPaymentStatus: paid <= 0.005 ? "Unpaid" : paid >= total - 0.005 ? "Paid" : "Partially Paid",
    updatedAt: new Date(),
  } as any).where(eq(apBills.id, bill.id));
}

/** Recompute a native invoice's paid/status from the links applied to its GL entry. */
export async function syncNativeInvoicePaid(orgId: string, invoiceEntryId: string) {
  const [inv] = await db.select({ id: invoices.id, total: invoices.total, collectionStage: invoices.collectionStage }).from(invoices)
    .where(and(eq(invoices.orgId, orgId), eq(invoices.journalEntryId, invoiceEntryId))).limit(1);
  if (!inv) return;
  // Sum what's applied, and take the date of the LATEST settling document.
  // paidAt must be the date the money actually moved, not the moment this
  // recompute happened — a back-dated payment previously stamped today, which
  // then made every historical-dated AR aging run wrong for this invoice.
  const [applied] = await db.select({
    amt: sql<string>`coalesce(sum(${transactionLinks.amount}),0)`,
    lastSettledOn: sql<string | null>`max(${journalEntries.entryDate})`,
  }).from(transactionLinks)
    .leftJoin(journalEntries, eq(journalEntries.id, transactionLinks.fromId))
    .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.toId, invoiceEntryId), inArray(transactionLinks.relation, ["payment", "credit"])));
  const total = Number(inv.total) || 0;
  const paid = round2(Math.min(Number(applied?.amt ?? 0), total));
  const fullyPaid = paid >= total - 0.005;
  // Settling an invoice in full takes it off the collections Board, the same
  // way the provider syncs do (lib/qbo-sync.ts). Only the terminal stage is
  // touched — a user's own stage choice is never overwritten — and it's undone
  // if the settlement is later removed, so a deleted payment reopens the case.
  const stage =
    fullyPaid && paid > 0.005 ? "Closed"
    : !fullyPaid && inv.collectionStage === "Closed" ? "New"
    : undefined;
  await db.update(invoices).set({
    paid,
    paymentStatus: paid <= 0.005 ? "Unpaid" : fullyPaid ? "Paid" : "Partially Paid",
    paidAt: paid > 0.005 ? (applied?.lastSettledOn ?? null) : null,
    ...(stage ? { collectionStage: stage } : {}),
    updatedAt: new Date(),
  }).where(eq(invoices.id, inv.id));
}

/**
 * Permanently delete a transaction (harder than Reverse — no audit trail).
 * Guarded: system entries (Reversal/Closing), reversed entries, closed periods,
 * and anything with payments/credits applied to it can't be deleted.
 */
export async function deleteDocument(orgId: string, entryId: string, actorId: string | null) {
  const [entry] = await db.select().from(journalEntries)
    .where(and(eq(journalEntries.id, entryId), eq(journalEntries.orgId, orgId))).limit(1);
  if (!entry) err("Transaction not found.");
  if (entry.sourceType === "Reversal" || entry.sourceType === "Closing" || entry.sourceType === "Depreciation") err("System entries can't be deleted.");
  if (entry.status === "Reversed") err("This transaction has been reversed — it can't be deleted.");

  const [org] = await db.select({ lock: organisations.bookCloseDate }).from(organisations).where(eq(organisations.id, orgId)).limit(1);
  if (org?.lock && entry.entryDate <= org.lock) err(`The books are closed through ${org.lock}. Reopen the period to delete here.`);

  // Something applied TO this entry (a payment/credit) — don't orphan it.
  // A provenance link (this document's own PO/GRN) is NOT this — deleting a
  // Bill that a Goods Receipt fed into is fine; deleting one a payment has
  // settled is not.
  const [inbound] = await db.select({ id: transactionLinks.id }).from(transactionLinks)
    .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.toId, entryId), inArray(transactionLinks.relation, ["payment", "credit"]))).limit(1);
  if (inbound) err("This document has payments or credits applied to it — remove those first before deleting.");
  // This entry's unapplied credit is in use elsewhere.
  const [outUsed] = await db.select({ id: transactionLinks.id }).from(transactionLinks)
    .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.fromId, entryId), sql`${transactionLinks.contextEntryId} is distinct from ${entryId}`)).limit(1);
  if (outUsed) err("This transaction's credit has been applied elsewhere — undo that first before deleting.");

  // Which invoices this (payment) settled, to re-open after deletion.
  const settled = await db.select({ toId: transactionLinks.toId, toType: transactionLinks.toType }).from(transactionLinks)
    .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.contextEntryId, entryId)));

  // A Bill created from one or more Goods Receipts (billFromReceipts/
  // editBillFromReceipts) or staged from a Purchase Order's lines
  // (closePoLinesOnBill, via new-document-form.tsx's "Add from PO/GRN")
  // advanced running "billed so far" counters on those documents when it
  // posted. Deleting the Bill must undo exactly what IT advanced — read the
  // links BEFORE they're deleted below (the only record of how much each
  // one contributed), or the GRN/PO is left permanently stuck as "billed"
  // with no bill left to show for it (reported: voidGoodsReceipt refusing
  // "this receipt has been billed" after the only bill against it was
  // already deleted).
  if (entry.sourceType === "Bill") {
    const receiptLinks = await db.select().from(transactionLinks)
      .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.toId, entryId), eq(transactionLinks.toType, "Bill"), eq(transactionLinks.relation, "receipt_bill")));
    for (const lk of receiptLinks) {
      if (!lk.fromLineId) continue;
      const qty = roundQty(Number(lk.qty ?? 0));
      const amount = round2(Number(lk.amount ?? 0));
      const [gl] = await db.select().from(goodsReceiptLines).where(and(eq(goodsReceiptLines.id, lk.fromLineId), eq(goodsReceiptLines.orgId, orgId))).limit(1);
      if (!gl) continue;
      if (qty !== 0) {
        await db.update(goodsReceiptLines).set({ billedQty: sql`greatest(0, ${goodsReceiptLines.billedQty} - ${qty.toString()})` })
          .where(and(eq(goodsReceiptLines.id, gl.id), eq(goodsReceiptLines.orgId, orgId)));
        if (gl.poLineId) await db.update(tradeDocumentLines).set({ billedQty: sql`greatest(0, ${tradeDocumentLines.billedQty} - ${qty.toString()})` })
          .where(and(eq(tradeDocumentLines.id, gl.poLineId), eq(tradeDocumentLines.orgId, orgId)));
      }
      if (amount !== 0) await db.update(goodsReceipts).set({ billedAmount: sql`greatest(0, ${goodsReceipts.billedAmount} - ${amount.toString()})`, updatedAt: new Date() })
        .where(and(eq(goodsReceipts.id, gl.receiptId), eq(goodsReceipts.orgId, orgId)));
    }

    // po_bill carries one link per PO with an aggregate amount — the only
    // place a per-LINE breakdown survives is the Bill's own stored
    // sourcePayload (poLineId + amount per line), the same source
    // closePoLinesOnBill read when it first advanced these, so re-reading
    // it here is reverting from the same record, not reconstructing a guess.
    const poLinks = await db.select({ fromId: transactionLinks.fromId }).from(transactionLinks)
      .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.toId, entryId), eq(transactionLinks.toType, "Bill"), eq(transactionLinks.relation, "po_bill")));
    if (poLinks.length) {
      const payload: any = entry.sourcePayload ?? {};
      const billedById = new Map<string, number>(
        (Array.isArray(payload.lines) ? payload.lines : [])
          .filter((l: any) => l?.poLineId)
          .map((l: any) => [l.poLineId as string, round2(Number(l.amount) || 0)]),
      );
      for (const poId of [...new Set(poLinks.map(l => l.fromId))]) {
        const poAllLines = await db.select().from(tradeDocumentLines).where(and(eq(tradeDocumentLines.orgId, orgId), eq(tradeDocumentLines.documentId, poId)));
        for (const l of poAllLines) {
          const net = billedById.get(l.id);
          if (net == null) continue;
          await db.update(tradeDocumentLines).set({ invoicedAmount: round2(Math.max(0, Number(l.invoicedAmount) - net)).toFixed(2) }).where(eq(tradeDocumentLines.id, l.id));
        }
        const refreshed = await db.select().from(tradeDocumentLines).where(and(eq(tradeDocumentLines.orgId, orgId), eq(tradeDocumentLines.documentId, poId)));
        const totalNet = round2(refreshed.reduce((s, l) => s + Number(l.amount), 0));
        const invoicedNet = round2(refreshed.reduce((s, l) => s + Number(l.invoicedAmount), 0));
        const status = invoicedNet >= totalNet - 0.005 ? "Closed" : invoicedNet > 0.005 ? "Partial" : "Open";
        await db.update(tradeDocuments).set({ status, updatedAt: new Date() }).where(eq(tradeDocuments.id, poId));
      }
    }
  }

  // An Invoice or Bill made by converting an Estimate / Purchase Order (convertTradeDoc) advanced "invoiced so far"
  // on the trade lines. Each converted line carries its trade line id in the stored payload (tradeLineId), so
  // deleting the document gives exactly those amounts back and reopens the source — otherwise a deleted invoice
  // leaves its estimate "fully invoiced" for ever, with nothing left to invoice it again.
  if (entry.sourceType === "Invoice" || entry.sourceType === "Bill") {
    const payload: any = entry.sourcePayload ?? {};
    const givenBack = new Map<string, number>(
      (Array.isArray(payload.lines) ? payload.lines : [])
        .filter((l: any) => l?.tradeLineId)
        .map((l: any) => [l.tradeLineId as string, round2(Number(l.amount) || 0)]),
    );
    if (givenBack.size) {
      const touched = await db.select().from(tradeDocumentLines)
        .where(and(eq(tradeDocumentLines.orgId, orgId), inArray(tradeDocumentLines.id, [...givenBack.keys()])));
      for (const l of touched) {
        await db.update(tradeDocumentLines)
          .set({ invoicedAmount: round2(Math.max(0, Number(l.invoicedAmount) - (givenBack.get(l.id) ?? 0))).toFixed(2) })
          .where(eq(tradeDocumentLines.id, l.id));
      }
      for (const docId of [...new Set(touched.map(l => l.documentId))]) {
        const refreshed = await db.select().from(tradeDocumentLines).where(and(eq(tradeDocumentLines.orgId, orgId), eq(tradeDocumentLines.documentId, docId)));
        const totalNet = round2(refreshed.reduce((s, l) => s + Number(l.amount), 0));
        const invoicedNet = round2(refreshed.reduce((s, l) => s + Number(l.invoicedAmount), 0));
        const status = invoicedNet >= totalNet - 0.005 ? "Closed" : invoicedNet > 0.005 ? "Partial" : "Open";
        await db.update(tradeDocuments).set({ status, convertedEntryId: invoicedNet > 0.005 ? undefined : null, updatedAt: new Date() }).where(eq(tradeDocuments.id, docId));
      }
    }
  }

  // An Invoice made from shipments (invoiceFromShipments) advanced "invoiced so far" on the shipment lines, the
  // shipment and the order lines. Deleting it must undo exactly what IT advanced, from its own line-level links
  // (the only record of how much each contributed), or the shipment stays "invoiced" with no invoice to show for it
  // and can never be voided. An invoice made before those links existed has none, and is left as it was.
  if (entry.sourceType === "Invoice") {
    const shipLinks = await db.select().from(transactionLinks)
      .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.toId, entryId), eq(transactionLinks.toType, "Invoice"), eq(transactionLinks.relation, "shipment_invoice")));
    const perShipment = new Map<string, number>();
    for (const lk of shipLinks) {
      if (!lk.fromLineId) continue;                      // the per-shipment link carries no line
      const qty = roundQty(Number(lk.qty ?? 0));
      const amount = round2(Number(lk.amount ?? 0));
      const [sl] = await db.select().from(shipmentLines).where(and(eq(shipmentLines.id, lk.fromLineId), eq(shipmentLines.orgId, orgId))).limit(1);
      if (!sl) continue;
      if (qty !== 0) {
        await db.update(shipmentLines).set({ invoicedQty: sql`greatest(0, ${shipmentLines.invoicedQty} - ${qty.toString()})` })
          .where(and(eq(shipmentLines.id, sl.id), eq(shipmentLines.orgId, orgId)));
        if (sl.soLineId) await db.update(tradeDocumentLines).set({ billedQty: sql`greatest(0, ${tradeDocumentLines.billedQty} - ${qty.toString()})` })
          .where(and(eq(tradeDocumentLines.id, sl.soLineId), eq(tradeDocumentLines.orgId, orgId)));
      }
      perShipment.set(sl.shipmentId, round2((perShipment.get(sl.shipmentId) ?? 0) + amount));
    }
    for (const [sid, amt] of perShipment) {
      if (amt === 0) continue;
      await db.update(salesShipments).set({ invoicedAmount: sql`greatest(0, ${salesShipments.invoicedAmount} - ${amt.toString()})`, updatedAt: new Date() })
        .where(and(eq(salesShipments.id, sid), eq(salesShipments.orgId, orgId)));
    }
  }

  // Unwind inventory lots/movements first — blocks if stock has been used on.
  try { await reverseInventoryByEntry(orgId, entryId); }
  catch (e: any) { err(e?.message || "Inventory from this document has already been used — undo the later transactions first."); }

  await db.delete(transactionLinks).where(and(eq(transactionLinks.orgId, orgId), or(eq(transactionLinks.contextEntryId, entryId), eq(transactionLinks.fromId, entryId), eq(transactionLinks.toId, entryId))));
  await db.delete(invoices).where(and(eq(invoices.orgId, orgId), eq(invoices.journalEntryId, entryId)));
  await unbridgeNativeBill(orgId, entryId);
  await db.delete(journalLines).where(and(eq(journalLines.orgId, orgId), eq(journalLines.entryId, entryId)));
  await db.delete(journalEntries).where(and(eq(journalEntries.id, entryId), eq(journalEntries.orgId, orgId)));

  for (const t of settled) if (t.toType === "Invoice") await syncNativeInvoicePaid(orgId, t.toId).catch(() => {});
  for (const t of settled) if (t.toType === "Bill") await syncNativeBillPaid(orgId, t.toId).catch(e => console.error("[sync bill paid]", e));
  // Logged with the entry's own data, captured above BEFORE the delete — the
  // row itself is already gone by this point.
  logEvent({ orgId, eventType: "document_deleted", docType: "ledger", docId: entryId, actorId, meta: { sourceType: entry.sourceType, docNumber: entry.docNumber } })
    .catch(e => console.error("[audit] document_deleted failed:", e));
  return { id: entryId, deleted: true };
}

/** Keep the Receivable/Payable bridges consistent after an entry is reversed. */
export async function onEntryReversed(orgId: string, entryId: string) {
  const [e] = await db.select({ sourceType: journalEntries.sourceType }).from(journalEntries)
    .where(and(eq(journalEntries.id, entryId), eq(journalEntries.orgId, orgId))).limit(1);
  if (!e) return;
  // Restore FIFO lots this document moved. Best-effort — the GL reversal has
  // already posted, so a divergence (stock consumed downstream) is logged, not
  // thrown, for manual correction.
  await reverseInventoryByEntry(orgId, entryId).catch(e => console.error("[inventory reverse]", e));
  if (e.sourceType === "Invoice") {
    await db.delete(invoices).where(and(eq(invoices.orgId, orgId), eq(invoices.journalEntryId, entryId)));
  } else if (e.sourceType === "Bill") {
    await unbridgeNativeBill(orgId, entryId);
  } else if (e.sourceType === "Payment") {
    const targets = await db.select({ toId: transactionLinks.toId, toType: transactionLinks.toType }).from(transactionLinks)
      .where(and(eq(transactionLinks.orgId, orgId), eq(transactionLinks.contextEntryId, entryId)));
    await deleteLinksByContext(orgId, entryId);
    for (const t of targets) if (t.toType === "Invoice") await syncNativeInvoicePaid(orgId, t.toId).catch(() => {});
    for (const t of targets) if (t.toType === "Bill") await syncNativeBillPaid(orgId, t.toId).catch(e => console.error("[sync bill paid]", e));
  }
}

/**
 * Reconstruct a line-item document's form input from its GL lines, for docs
 * posted before form payloads were stored. Lossless for account/amount/party/
 * dates; tax rate is matched back from the tax amount (best effort). qty/rate
 * and item aren't recoverable — the net amount stands in.
 */
async function reconstructLineItemPayload(orgId: string, entry: any): Promise<PostDocInput | null> {
  const type = entry.sourceType as DocType;
  if (!EDITABLE_TYPES.has(type)) return null;
  const rows = await db.select({
    accountId: journalLines.accountId, type: accounts.type, subtype: accounts.subtype,
    description: journalLines.description, nameType: journalLines.nameType, nameId: journalLines.nameId, nameLabel: journalLines.nameLabel,
    debit: journalLines.debit, credit: journalLines.credit, currency: journalLines.currency, exchangeRate: journalLines.exchangeRate,
    fxDebit: journalLines.fxDebit, fxCredit: journalLines.fxCredit, classId: journalLines.classId, locationId: journalLines.locationId,
  }).from(journalLines).innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(eq(journalLines.orgId, orgId), eq(journalLines.entryId, entry.id)));

  const foreign = rows.some(r => r.currency);
  const rate = Number(rows.find(r => r.exchangeRate)?.exchangeRate ?? 1) || 1;
  const val = (r: any, side: "debit" | "credit") => foreign ? Number((side === "debit" ? r.fxDebit : r.fxCredit) ?? 0) : Number((side === "debit" ? r.debit : r.credit) ?? 0);
  const sales = type === "Invoice" || type === "SalesReceipt";
  const salesReverse = type === "CreditNote" || type === "RefundReceipt";
  const lineSide: "debit" | "credit" = sales ? "credit" : salesReverse ? "debit" : type === "VendorCredit" ? "credit" : "debit";
  const isCtrl = (r: any) => r.type === "Accounts Receivable" || r.type === "Accounts Payable";
  const isTax = (r: any) => r.subtype === "SalesTaxPayable";
  const isBank = (r: any) => r.type === "Bank" || r.type === "Credit Card";

  const lineRows = rows.filter(r => !isCtrl(r) && !isTax(r) && !isBank(r));
  const taxRow = rows.find(isTax);
  const bankRow = rows.find(isBank);
  const ctrlRow = rows.find(isCtrl);
  const net = round2(lineRows.reduce((s, r) => s + val(r, lineSide), 0));
  const taxAmt = taxRow ? round2(val(taxRow, lineSide)) : 0;

  // Match a single tax rate back from the amount.
  let taxRateId: string | null = null;
  if (taxAmt > 0 && net > 0) {
    const pct = round2(taxAmt / net * 100);
    const rates = await db.select({ id: apTaxRates.id, rate: apTaxRates.rate }).from(apTaxRates).where(eq(apTaxRates.orgId, orgId));
    taxRateId = rates.find(x => Math.abs((Number(x.rate) || 0) - pct) < 0.1)?.id ?? null;
  }

  return {
    type, date: entry.entryDate, docNumber: entry.docNumber, memo: entry.memo ?? null,
    reference: entry.reference ?? null, dueDate: entry.dueDate ?? null,
    partyType: (ctrlRow?.nameType as any) ?? (sales || salesReverse ? "Customer" : "Vendor"),
    partyId: ctrlRow?.nameId ?? null, partyLabel: ctrlRow?.nameLabel ?? null,
    bankAccountId: bankRow?.accountId ?? null,
    currency: foreign ? (rows.find(r => r.currency)?.currency ?? null) : null,
    exchangeRate: foreign ? rate : null,
    lines: lineRows.map(r => ({ accountId: r.accountId, description: r.description ?? null, amount: round2(val(r, lineSide)), taxRateId, classId: r.classId ?? null, locationId: r.locationId ?? null })),
  };
}

/** The form payload for reopening a document to edit (stored, or reconstructed). */
export async function documentPayload(orgId: string, entryId: string) {
  const [entry] = await db.select().from(journalEntries)
    .where(and(eq(journalEntries.id, entryId), eq(journalEntries.orgId, orgId))).limit(1);
  if (!entry) return null;
  const type = entry.sourceType as DocType;
  let payload: any = entry.sourcePayload ?? null;
  if (!payload && EDITABLE_TYPES.has(type)) payload = await reconstructLineItemPayload(orgId, entry).catch(() => null);
  const editable = EDIT_PAYLOAD_TYPES.has(type) && !!payload;
  return { sourceType: entry.sourceType, docNumber: entry.docNumber, status: entry.status, editable, payload };
}
import { sourcingErrorMessage } from "@/lib/inventory/sourcing-server";

/**
 * Mirror every POSTED native bill that has no Payables row into ap_bills.
 * Bills posted before the bridge existed (AM MERCHADISING's three
 * bills-from-receipts of 2026-08-29) are in the A/P control account but
 * invisible to Payables and aged payables — the reconciliation's ap_control
 * gap. Rebuilt from each entry's own stored form input (sourcePayload), the
 * same input bridgeNativeBill is always called with. Idempotent.
 */
export async function rebridgeNativeBills(orgId: string, opts: { dryRun: boolean }) {
  const [org] = await db.select({ home: organisations.currency }).from(organisations).where(eq(organisations.id, orgId)).limit(1);
  const home = org?.home ?? "PKR";
  const missing = await db.execute(sql`
    select e.id, e.doc_number, e.source_payload
      from journal_entries e
     where e.org_id = ${orgId} and e.source_type = 'Bill' and e.status = 'Posted' and e.external_source is null
       and not exists (select 1 from ap_bills b where b.entry_id = e.id)`);
  const rows: any[] = (missing as any)?.rows ?? (missing as any) ?? [];
  const out: { docNumber: string | null; bridged: boolean; reason?: string }[] = [];
  for (const r of rows) {
    if (!r.source_payload) { out.push({ docNumber: r.doc_number, bridged: false, reason: "no stored form input" }); continue; }
    if (!opts.dryRun) await bridgeNativeBill(orgId, String(r.id), r.doc_number ?? null, r.source_payload as PostDocInput, home);
    out.push({ docNumber: r.doc_number, bridged: !opts.dryRun });
  }
  return out;
}
