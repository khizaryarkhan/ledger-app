// Turns a document described in NAMES (customer, item, tax rate) into the exact body
// POST /api/documents/{type} takes, with every id resolved. Pure: the lists are passed in.
//
// Why it exists: a model asked for "invoice 4642 for Ark, Design Fees, VAT 23%" used to
// spend its whole step budget looking up the customer, item, tax rate, numbering and
// projects one call at a time and never reached the proposal. One call that resolves the
// names on the server removes those steps, and it never guesses: a name that matches
// nothing, or more than one record, is returned as a problem for the user to settle.

import { CREDIT_REASONS } from "@/lib/accounting/entry-reasons";
import { inferCreditReason } from "./reasons";

export const DOCUMENT_TYPES = ["Invoice", "SalesReceipt", "CreditNote", "RefundReceipt", "Bill", "Expense", "VendorCredit"] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

const NEEDS_BANK: readonly string[] = ["Expense", "SalesReceipt", "RefundReceipt"];
const SALES: readonly string[] =["Invoice", "SalesReceipt", "CreditNote", "RefundReceipt"];
const CREDITS: readonly string[] = ["CreditNote", "RefundReceipt", "VendorCredit"];
export const isSalesType = (t: string): boolean => SALES.includes(t);

export interface NamedRecord { id: string; name: string }
export interface TaxRateRecord extends NamedRecord { rate?: number | string | null }

export interface DocumentLineRequest {
  /** Product or service name. For a purchase line with no product, leave it out and give `account`. */
  item?: string;
  /** Ledger account name (purchase documents only), exactly as in the chart. */
  account?: string;
  description?: string;
  qty?: number;
  rate: number;
  taxRate?: string;
}

export interface DocumentRequest {
  type: string;
  /** The customer (sales types) or supplier (purchase types), by name. */
  party: string;
  /** YYYY-MM-DD. */
  date: string;
  docNumber?: string;
  reference?: string;
  memo?: string;
  dueDate?: string;
  termsDays?: number;
  reasonCode?: string;
  /** A project of that customer, by code or name (sales documents with item lines). */
  project?: string;
  /** 3-letter currency code. Leave out to use the customer's or the organisation's own. */
  currency?: string;
  /** Expense, SalesReceipt, RefundReceipt: the bank / card / cash account it was paid from or into, by name. */
  bankAccount?: string;
  lines: DocumentLineRequest[];
}

export interface ProjectRecord extends NamedRecord { code?: string | null; customerId?: string | null }

export interface ResolveLists { parties: NamedRecord[]; items: NamedRecord[]; taxRates: TaxRateRecord[]; /** The organisation's native tax codes (active ones). */ taxCodes?: NamedRecord[]; projects?: ProjectRecord[]; accounts?: NamedRecord[] }

export type ResolveResult =
  | { ok: true; body: Record<string, unknown>; summary: string; net: number }
  | { ok: false; problems: string[] };

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const money = (n: number): string => n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;

/** Exact (case and spacing ignored) wins; otherwise a single "contains" match; otherwise a problem. */
export function matchName<T extends NamedRecord>(wanted: string, list: T[], what: string): { ok: true; row: T } | { ok: false; problem: string } {
  const w = norm(wanted);
  if (!w) return { ok: false, problem: `No ${what} was named.` };
  const exact = list.filter((r) => norm(r.name) === w);
  if (exact.length === 1) return { ok: true, row: exact[0] };
  if (exact.length > 1) return { ok: false, problem: `More than one ${what} is called "${wanted}". Say which one.` };
  const partial = list.filter((r) => norm(r.name).includes(w) || w.includes(norm(r.name)));
  if (partial.length === 1) return { ok: true, row: partial[0] };
  if (partial.length > 1) return { ok: false, problem: `"${wanted}" could be ${partial.slice(0, 4).map((r) => `"${r.name}"`).join(", ")}. Say which ${what}.` };
  return { ok: false, problem: `There is no ${what} called "${wanted}".` };
}

export function resolveDocument(req: DocumentRequest, lists: ResolveLists): ResolveResult {
  const problems: string[] = [];
  const type = req.type;
  if (!(DOCUMENT_TYPES as readonly string[]).includes(type)) {
    return { ok: false, problems: [`${type} cannot be prepared this way. Use one of: ${DOCUMENT_TYPES.join(", ")}.`] };
  }
  if (!isDate(req.date)) problems.push("The date must be written YYYY-MM-DD.");
  if (req.dueDate !== undefined && !isDate(req.dueDate)) problems.push("The due date must be written YYYY-MM-DD.");
  if (!Array.isArray(req.lines) || req.lines.length === 0) problems.push("At least one line is needed.");

  const party = matchName(String(req.party ?? ""), lists.parties, isSalesType(type) ? "customer" : "supplier");
  if (party.ok === false) problems.push(party.problem);

  let bankAccountId: string | undefined;
  if (req.bankAccount && norm(req.bankAccount)) {
    const b = matchName(String(req.bankAccount), lists.accounts ?? [], "bank account");
    if (b.ok === false) problems.push(b.problem); else bankAccountId = b.row.id;
  } else if (NEEDS_BANK.includes(type)) problems.push("Say which bank, card or cash account it was paid through (bankAccount).");

  if (req.currency !== undefined &&!/^[A-Za-z]{3}$/.test(String(req.currency))) problems.push("The currency must be a 3-letter code such as GBP.");

  // A project belongs to exactly one customer: only that customer's projects are candidates.
  let projectId: string | undefined;
  if (req.project && norm(req.project)) {
    if (!isSalesType(type)) problems.push("A project can only be set on a sales document.");
    else if (party.ok) {
      const mine = (lists.projects ?? []).filter((p) => !p.customerId || p.customerId === party.row.id);
      const wanted = norm(req.project);
      const exact = mine.filter((p) => norm(p.name) === wanted || norm(p.code ?? "") === wanted);
      const partial = exact.length ? exact : mine.filter((p) => norm(p.name).includes(wanted) || (p.code && norm(p.code) === wanted.split(" ")[0]));
      if (partial.length === 1) projectId = partial[0].id;
      else problems.push(partial.length > 1
        ? `"${req.project}" could be ${partial.slice(0, 4).map((p) => `"${p.name}"`).join(", ")}. Say which project.`
        : `${party.row.name} has no project called "${req.project}". Create it first, or leave the project out.`);
    }
  }

  const lines: Record<string, unknown>[] = [];
  let net = 0;
  (Array.isArray(req.lines) ? req.lines : []).forEach((l, i) => {
    const at = `Line ${i + 1}`;
    // A purchase line may name a ledger account instead of a product (a bill for travel, a subscription).
    const byAccount = !!(l?.account && String(l.account).trim()) && !(l?.item && String(l.item).trim());
    if (byAccount && isSalesType(type)) { problems.push(`${at}: a sales line needs a product or service, not an account.`); return; }
    const item = byAccount
      ? matchName(String(l.account), lists.accounts ?? [], "account")
      : matchName(String(l?.item ?? ""), lists.items, "product or service");
    if (item.ok === false) { problems.push(`${at}: ${item.problem}`); return; }
    const qty = l.qty === undefined ? 1 : Number(l.qty);
    const rate = Number(l.rate);
    if (!Number.isFinite(qty) || qty <= 0) { problems.push(`${at}: the quantity must be a positive number.`); return; }
    if (!Number.isFinite(rate)) { problems.push(`${at}: the rate must be a number.`); return; }
    let taxRateId: string | undefined;
    let taxCodeId: string | undefined;
    if (l.taxRate && norm(String(l.taxRate)) !== "none") {
      // A native tax code (which posts to its agency's own liability account) wins when the name matches it exactly;
      // anything else falls back to the flat rate list, as before.
      const wanted = norm(String(l.taxRate));
      const code = (lists.taxCodes ?? []).filter((c) => norm(c.name) === wanted);
      if (code.length === 1) taxCodeId = code[0].id;
      else {
        const t = matchName(String(l.taxRate), lists.taxRates, "tax rate");
        if (t.ok === false) { problems.push(`${at}: ${t.problem}`); return; }
        taxRateId = t.row.id;
      }
    }
    const amount = round2(qty * rate);
    net += amount;
    lines.push({ ...(byAccount ? { accountId: item.row.id } : { itemId: item.row.id }), description: l.description ?? "", qty, rate, amount, ...(taxCodeId ? { taxCodeId } : taxRateId ? { taxRateId } : {}) });
  });

  if (problems.length || party.ok === false) return { ok: false, problems };

  const credit = { code: req.reasonCode || inferCreditReason([req.memo, req.reference, ...lines.map((l) => String(l.description ?? ""))]), given: !!req.reasonCode };
  const body: Record<string, unknown> = {
    date: req.date,
    partyType: isSalesType(type) ? "Customer" : "Vendor",
    partyId: party.row.id,
    lines,
    ...(req.docNumber ? { docNumber: req.docNumber } : {}),
    ...(req.reference ? { reference: req.reference } : {}),
    ...(req.memo ? { memo: req.memo } : {}),
    ...(req.dueDate ? { dueDate: req.dueDate } : {}),
    ...(req.termsDays !== undefined ? { termsDays: req.termsDays } : {}),
    ...(CREDITS.includes(type) ? { reasonCode: credit.code } : {}),
    ...(projectId ? { projectId } : {}),
    ...(bankAccountId ? { bankAccountId } : {}),
    ...(req.currency ? { currency: String(req.currency).toUpperCase() } : {}),
  };
  const label = type.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase();
  const summary =
    `Post ${/^[aeiou]/.test(label) ? "an" : "a"} ${label}${req.docNumber ? ` ${req.docNumber}` : ""} for ${party.row.name}, ` +
    `dated ${req.date}${req.currency ? `, ${String(req.currency).toUpperCase()}` : ""}, ${lines.length} line${lines.length === 1 ? "" : "s"}, ${money(round2(net))} before tax.` +
    (CREDITS.includes(type) ? ` Reason: ${CREDIT_REASONS.find((r) => r.code === credit.code)?.label ?? credit.code}${credit.given ? "" : " (chosen from the wording; change it if it is wrong)"}.` : "");
  return { ok: true, body, summary, net: round2(net) };
}
