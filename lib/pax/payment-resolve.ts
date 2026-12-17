// Turns a customer payment or a supplier payment described in NAMES into the exact body
// POST /api/documents/{Payment|BillPayment} takes. Pure: the lists are passed in.
//
// Matching a payment to what it settles is where books go wrong quietly, so the rule is
// deliberately small and never guesses:
//   - the user names the documents (applyTo), or
//   - exactly ONE open document of that party has an open balance equal to the amount, or
//   - nothing is matched and the payment is recorded ON ACCOUNT (unapplied), and the note says so.
// Several open documents with the same balance are ambiguous: that is a problem to settle, not a pick.

import { matchName, type NamedRecord } from "./document-resolve";

export const PAYMENT_TYPES = ["Payment", "BillPayment"] as const;

export interface OpenDocRecord { id: string; docNumber: string; open: number }
export interface PaymentApplyRequest { document: string; amount?: number }

export interface PaymentRequest {
  type: string;
  /** Customer (Payment) or supplier (BillPayment), by name. */
  party: string;
  /** YYYY-MM-DD. */
  date: string;
  amount: number;
  /** The bank, card or cash account the money went into / out of, by name. */
  bankAccount: string;
  /** Cash, Cheque, Card, Bank transfer ... as the user says it. */
  paymentMethod?: string;
  reference?: string;
  memo?: string;
  /** Documents this settles, by number, with an optional amount each. Leave out to match by amount. */
  applyTo?: PaymentApplyRequest[];
}

export interface PaymentLists { parties: NamedRecord[]; accounts: NamedRecord[]; openDocs: OpenDocRecord[] }

export type PaymentResult =
  | { ok: true; body: Record<string, unknown>; summary: string; note: string }
  | { ok: false; problems: string[] };

const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();
const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const money = (n: number): string => n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function resolvePayment(req: PaymentRequest, lists: PaymentLists): PaymentResult {
  const problems: string[] = [];
  if (!(PAYMENT_TYPES as readonly string[]).includes(req.type)) return { ok: false, problems: [`${req.type} is not a payment type. Use Payment or BillPayment.`] };
  const isCust = req.type === "Payment";
  if (!isDate(req.date)) problems.push("The date must be written YYYY-MM-DD.");
  const amount = Number(req.amount);
  if (!Number.isFinite(amount) || amount <= 0) problems.push("The amount must be a positive number.");

  const party = matchName(String(req.party ?? ""), lists.parties, isCust ? "customer" : "supplier");
  if (party.ok === false) problems.push(party.problem);
  const bank = matchName(String(req.bankAccount ?? ""), lists.accounts, "bank account");
  if (bank.ok === false) problems.push(bank.problem);
  if (problems.length || party.ok === false || bank.ok === false) return { ok: false, problems };

  const amt = round2(amount);
  const allocations: { targetId: string; amount: number }[] = [];
  let note: string;

  if (Array.isArray(req.applyTo) && req.applyTo.length > 0) {
    let left = amt;
    const used = new Set<string>();
    for (const a of req.applyTo) {
      const wanted = norm(String(a?.document ?? ""));
      const hits = lists.openDocs.filter((d) => norm(d.docNumber) === wanted);
      if (hits.length === 0) { problems.push(`${party.row.name} has no open ${isCust ? "invoice" : "bill"} numbered "${a?.document}".`); continue; }
      if (hits.length > 1) { problems.push(`More than one open document is numbered "${a?.document}". Say which.`); continue; }
      const doc = hits[0];
      if (used.has(doc.id)) { problems.push(`"${a?.document}" is named twice.`); continue; }
      used.add(doc.id);
      const asked = a.amount === undefined ? Math.min(doc.open, left) : round2(Number(a.amount));
      if (!Number.isFinite(asked) || asked <= 0) { problems.push(`${doc.docNumber}: nothing left to apply.`); continue; }
      if (asked > round2(doc.open) + 0.005) { problems.push(`${doc.docNumber}: only ${money(doc.open)} is open, not ${money(asked)}.`); continue; }
      if (asked > left + 0.005) { problems.push(`${doc.docNumber}: the payment of ${money(amt)} does not cover ${money(asked)} as well.`); continue; }
      left = round2(left - asked);
      allocations.push({ targetId: doc.id, amount: asked });
    }
    if (problems.length) return { ok: false, problems };
    note = left > 0.005
      ? `Applied to ${allocations.length} document${allocations.length === 1 ? "" : "s"}; ${money(left)} stays on account.`
      : `Applied in full to ${allocations.length} document${allocations.length === 1 ? "" : "s"}.`;
  } else {
    const exact = lists.openDocs.filter((d) => Math.abs(round2(d.open) - amt) < 0.005);
    if (exact.length === 1) {
      allocations.push({ targetId: exact[0].id, amount: amt });
      note = `Matched ${exact[0].docNumber}, the only open ${isCust ? "invoice" : "bill"} of ${money(amt)}.`;
    } else if (exact.length > 1) {
      return { ok: false, problems: [`${exact.length} open ${isCust ? "invoices" : "bills"} of ${party.row.name} are each ${money(amt)}: ${exact.slice(0, 5).map((d) => d.docNumber).join(", ")}. Say which one it settles.`] };
    } else {
      note = `No open ${isCust ? "invoice" : "bill"} of ${party.row.name} is exactly ${money(amt)}, so it is recorded on account (unapplied).`;
    }
  }

  const body: Record<string, unknown> = {
    date: req.date,
    partyType: isCust ? "Customer" : "Vendor",
    partyId: party.row.id,
    amount: amt,
    bankAccountId: bank.row.id,
    allocations,
    ...(req.paymentMethod ? { paymentMethod: String(req.paymentMethod).trim() } : {}),
    ...(req.reference ? { reference: req.reference } : {}),
    ...(req.memo ? { memo: req.memo } : {}),
  };
  const summary = `Record ${isCust ? "a payment received from" : "a payment to"} ${party.row.name} of ${money(amt)} on ${req.date} ${isCust ? "into" : "from"} ${bank.row.name}. ${note}`;
  return { ok: true, body, summary, note };
}
