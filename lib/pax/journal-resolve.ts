// Turns a manual journal described in ACCOUNT NAMES into the exact body POST /api/ledger/journal
// takes. Pure: the account list is passed in.
//
// It checks what the ledger would only reject later, in words the user can act on: the entry must
// balance to the cent, every line is a debit or a credit (never both, never zero), the account names
// must match the chart, and a receivable / payable line is refused (those need a customer or supplier
// and belong to an invoice, bill or payment, not a free-hand journal).

import { matchName, type NamedRecord } from "./document-resolve";
import { JOURNAL_REASONS } from "@/lib/accounting/entry-reasons";
import { inferJournalReason } from "./reasons";

export interface AccountRecord extends NamedRecord { type?: string | null }

export interface JournalLineRequest {
  account: string;
  debit?: number;
  credit?: number;
  description?: string;
}

export interface JournalRequest {
  /** YYYY-MM-DD. */
  date: string;
  docNumber?: string;
  memo?: string;
  /** One of the journal purposes: accrual, prepayment, depreciation, provision, reclass, correction, payroll, fx_revaluation, write_off, other. */
  reason?: string;
  lines: JournalLineRequest[];
}

export type JournalResult =
  | { ok: true; body: Record<string, unknown>; summary: string; total: number }
  | { ok: false; problems: string[] };

const round2 = (n: number): number => Math.round((n + Number.EPSILON) * 100) / 100;
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const money = (n: number): string => n.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const CONTROL_TYPES = ["Accounts Receivable", "Accounts Payable"];

export function resolveJournal(req: JournalRequest, accounts: AccountRecord[]): JournalResult {
  const problems: string[] = [];
  if (!isDate(req.date)) problems.push("The date must be written YYYY-MM-DD.");
  const given = String(req.reason ?? "").trim().toLowerCase();
  if (given && !JOURNAL_REASONS.some((r) => r.code === given)) problems.push(`The purpose must be one of: ${JOURNAL_REASONS.map((r) => r.code).join(", ")}.`);
  if (!Array.isArray(req.lines) || req.lines.length < 2) problems.push("A journal needs at least two lines.");

  const lines: Record<string, unknown>[] = [];
  const wording: string[] = [req.memo ?? ""];
  let debit = 0;
  let credit = 0;
  (Array.isArray(req.lines) ? req.lines : []).forEach((l, i) => {
    const at = `Line ${i + 1}`;
    const acct = matchName(String(l?.account ?? ""), accounts, "account");
    if (acct.ok === false) { problems.push(`${at}: ${acct.problem}`); return; }
    const row = acct.row as AccountRecord;
    if (row.type && CONTROL_TYPES.includes(row.type)) { problems.push(`${at}: ${row.name} is a receivable/payable account, which needs a customer or supplier. Use an invoice, bill or payment for it.`); return; }
    const d = round2(Number(l.debit ?? 0));
    const c = round2(Number(l.credit ?? 0));
    if (!Number.isFinite(d) || !Number.isFinite(c) || d < 0 || c < 0) { problems.push(`${at}: amounts must be positive numbers.`); return; }
    if ((d > 0) === (c > 0)) { problems.push(`${at}: give either a debit or a credit, not both and not neither.`); return; }
    debit = round2(debit + d);
    credit = round2(credit + c);
    wording.push(row.name, String(l.description ?? ""));
    lines.push({ accountId: row.id, ...(d > 0 ? { debit: d } : { credit: c }), ...(l.description ? { description: String(l.description) } : {}) });
  });
  if (!problems.length && Math.abs(debit - credit) > 0.005) problems.push(`The journal does not balance: debits ${money(debit)}, credits ${money(credit)} (difference ${money(Math.abs(debit - credit))}).`);
  if (problems.length) return { ok: false, problems };

  const reason = given || inferJournalReason(wording);
  const label = JOURNAL_REASONS.find((r) => r.code === reason)?.label ?? reason;
  const body: Record<string, unknown> = {
    entryDate: req.date,
    reasonCode: reason,
    lines,
    ...(req.docNumber ? { docNumber: String(req.docNumber) } : {}),
    ...(req.memo ? { memo: req.memo } : {}),
  };
  const summary = `Post a journal${req.docNumber ? ` ${req.docNumber}` : ""} dated ${req.date}, ${lines.length} lines, ${money(debit)} each side. Purpose: ${label}${given ? "" : " (chosen from the wording; change it if it is wrong)"}.`;
  return { ok: true, body, summary, total: debit };
}
