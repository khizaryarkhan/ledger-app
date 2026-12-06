/**
 * Email History: turns what was logged when emails went out into ONE row per
 * email a person can read. Pure (no db, no network) so the rules are tested.
 *
 * An email to several invoices is stored once PER invoice, all sharing a
 * reference number, so the rows are folded back into the email they came from,
 * with every invoice and project on it. A failed send never reaches
 * `communications` at all (nothing was sent), so failures come from the run's
 * own results and carry less: the customer, the recipient and the reason.
 *
 * Two things were not recorded before migration 0152 and are never guessed:
 * who was copied, and what was attached. They read `null`, and the screen says
 * "not recorded". `[]` is different: it was recorded, and nothing was included.
 */

export type HistoryRow = {
  customerId: string;
  customerName: string | null;
  projectId: string | null;
  projectName: string | null;
  invoiceId: string | null;
  invoiceNumber: string | null;
  invoiceTotal: number | null;
  currency: string | null;
  recipients: string | null;
  cc: string | null;
  subject: string | null;
  body: string | null;
  /** ISO instant. */
  sentAt: string;
  refNumber: string | null;
  messageId: string | null;
  attachments: string | null;
  sender: string | null;
};

export type EmailInvoice = { id: string; number: string; total: number | null; currency: string | null; projectName: string | null };

export type EmailRecord = {
  key: string;
  status: "sent" | "failed";
  at: string;
  customerId: string | null;
  customerName: string;
  projects: { id: string; name: string }[];
  to: string[];
  cc: string[];
  /** null = recorded before CC was kept. */
  ccRecorded: boolean;
  subject: string;
  intro: string;
  ref: string | null;
  messageId: string | null;
  invoices: EmailInvoice[];
  invoiceCount: number;
  /** null = not recorded; [] = recorded, nothing included. */
  included: ("statement" | "invoices" | "portal")[] | null;
  sentBy: string | null;
  error?: string;
  jobId?: string;
};

export const INCLUDED_LABEL: Record<string, string> = {
  statement: "Statement", invoices: "Invoice PDFs", portal: "Portal link",
};

/** "a@x.com, B <b@y.com>; a@x.com" -> ["a@x.com", "B <b@y.com>"]; duplicates dropped, case ignored. */
export function splitAddresses(s: string | null | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const part of (s ?? "").split(/[,;]/)) {
    const t = part.trim();
    if (!t) continue;
    const key = (t.match(/<([^>]+)>/)?.[1] ?? t).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key); out.push(t);
  }
  return out;
}

function parseIncluded(a: string | null): EmailRecord["included"] {
  if (a === null) return null;
  const ok = new Set(["statement", "invoices", "portal"]);
  return a.split(",").map(x => x.trim()).filter((x): x is "statement" | "invoices" | "portal" => ok.has(x));
}

/** The key rows are folded on: customer + reference when there is one, else the
 *  message id, else the same subject and text in the same minute. */
function foldKey(r: HistoryRow): string {
  if (r.refNumber) return `${r.customerId}|ref|${r.refNumber}`;
  if (r.messageId) return `${r.customerId}|msg|${r.messageId}`;
  return `${r.customerId}|txt|${r.subject ?? ""}|${r.body ?? ""}|${r.sentAt.slice(0, 16)}`;
}

export function groupEmails(rows: HistoryRow[]): EmailRecord[] {
  const folded = new Map<string, EmailRecord>();
  for (const r of rows) {
    const k = foldKey(r);
    let e = folded.get(k);
    if (!e) {
      e = {
        key: k, status: "sent", at: r.sentAt, customerId: r.customerId, customerName: r.customerName ?? "Unknown customer",
        projects: [], to: splitAddresses(r.recipients), cc: splitAddresses(r.cc), ccRecorded: r.cc !== null || r.attachments !== null,
        subject: r.subject ?? "", intro: r.body ?? "", ref: r.refNumber, messageId: r.messageId, invoices: [], invoiceCount: 0,
        included: parseIncluded(r.attachments), sentBy: r.sender,
      };
      folded.set(k, e);
    }
    if (r.sentAt < e.at) e.at = r.sentAt;
    if (r.projectId && r.projectName && !e.projects.some(p => p.id === r.projectId)) e.projects.push({ id: r.projectId, name: r.projectName });
    if (r.invoiceId && !e.invoices.some(i => i.id === r.invoiceId)) {
      e.invoices.push({ id: r.invoiceId, number: r.invoiceNumber ?? "—", total: r.invoiceTotal, currency: r.currency, projectName: r.projectName });
    }
  }
  const out = [...folded.values()];
  out.forEach(e => { e.invoiceCount = e.invoices.length; });
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.key < b.key ? -1 : 1));
}

/** One failed email from a run's stored results (see lib/batch/send-chunk-runner.ts). */
export function failedFromResults(job: { id: string; createdAt: string; results: unknown }): EmailRecord[] {
  const results = Array.isArray(job.results) ? job.results as any[] : [];
  return results.filter(r => r && r.ok === false).map((r, i) => ({
    key: `fail|${job.id}|${r.row ?? i}`, status: "failed" as const, at: job.createdAt, customerId: null,
    customerName: String(r.customer ?? r.key ?? "Unknown customer"), projects: [], to: splitAddresses(r.to), cc: [], ccRecorded: false,
    subject: "", intro: "", ref: r.ref ?? null, messageId: null, invoices: [], invoiceCount: Number(r.invoices) || 0,
    included: null, sentBy: null, error: String(r.error ?? "Failed"), jobId: job.id,
  }));
}

export function filterEmails(list: EmailRecord[], f: { q?: string; status?: "all" | "sent" | "failed" }): EmailRecord[] {
  const q = (f.q ?? "").trim().toLowerCase();
  return list.filter(e => {
    if (f.status && f.status !== "all" && e.status !== f.status) return false;
    if (!q) return true;
    const hay = [e.customerName, e.subject, e.ref ?? "", e.sentBy ?? "", e.error ?? "",
      ...e.to, ...e.cc, ...e.projects.map(p => p.name), ...e.invoices.map(i => i.number)].join("\n").toLowerCase();
    return hay.includes(q);
  });
}

export function summarise(list: EmailRecord[]): { emails: number; failed: number; invoices: number; customers: number } {
  const sent = list.filter(e => e.status === "sent");
  const inv = new Set<string>();
  sent.forEach(e => e.invoices.forEach(i => inv.add(i.id)));
  return {
    emails: sent.length, failed: list.length - sent.length, invoices: inv.size,
    customers: new Set(sent.map(e => e.customerId)).size,
  };
}
