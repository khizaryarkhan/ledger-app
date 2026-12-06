/**
 * Email History, the database half. Reads what `lib/bulk-send.ts` (and every
 * other sender) logged in `communications`, folds it with the pure rules in
 * `lib/email-history.ts`, and adds the failures that only exist in a run's own
 * results. Read-only.
 */

import { db } from "@/db";
import { communications, customers, projects, invoices, batchJobs, reps as repsTable } from "@/db/schema";
import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { failedFromResults, groupEmails, type EmailRecord, type HistoryRow } from "@/lib/email-history";

/** A hard ceiling on rows read, so a very busy org cannot make this page slow.
 *  Hitting it says so (`truncated`) instead of silently dropping the oldest. */
const MAX_ROWS = 8000;
const DAY_MS = 86_400_000;

export type EmailHistoryResult = { emails: EmailRecord[]; truncated: boolean; days: number };

export async function loadEmailHistory(opts: {
  orgId: string; role?: string | null; repId?: string | null; days: number; jobId?: string | null;
}): Promise<EmailHistoryResult> {
  const { orgId, days } = opts;
  const since = new Date(Date.now() - days * DAY_MS);

  // A rep sees only their own book and their direct reports', the same rule as
  // the Customer Responses feed.
  let visibleRepIds: Set<string> | null = null;
  if (opts.role === "rep" && opts.repId) {
    const reports = await db.select({ id: repsTable.id }).from(repsTable)
      .where(and(eq(repsTable.orgId, orgId), eq(repsTable.managerId, opts.repId)));
    visibleRepIds = new Set([opts.repId, ...reports.map(r => r.id)]);
  }

  // One run's emails: the refs its results name, not a date window.
  let refs: string[] | null = null;
  let failures: EmailRecord[] = [];
  if (opts.jobId) {
    const [job] = await db.select({ id: batchJobs.id, createdAt: batchJobs.createdAt, results: batchJobs.results })
      .from(batchJobs)
      .where(and(eq(batchJobs.id, opts.jobId), eq(batchJobs.orgId, orgId), eq(batchJobs.operation, "send"))).limit(1);
    const results = Array.isArray(job?.results) ? job.results as any[] : [];
    refs = results.filter(r => r?.ok && r?.ref).map(r => String(r.ref));
    if (job && !visibleRepIds) failures = failedFromResults({ id: job.id, createdAt: job.createdAt.toISOString(), results });
  } else if (!visibleRepIds) {
    const jobs = await db.select({ id: batchJobs.id, createdAt: batchJobs.createdAt, results: batchJobs.results })
      .from(batchJobs)
      .where(and(eq(batchJobs.orgId, orgId), eq(batchJobs.operation, "send"), gte(batchJobs.createdAt, since)))
      .orderBy(desc(batchJobs.createdAt)).limit(300);
    failures = jobs.flatMap(j => failedFromResults({ id: j.id, createdAt: j.createdAt.toISOString(), results: j.results }));
  }

  let rows: (HistoryRow & { customerRepId: string | null; projectRepId: string | null })[] = [];
  if (!refs || refs.length > 0) {
    const raw = await db.select({
      customerId: communications.customerId, customerName: customers.name,
      projectId: communications.projectId, projectName: projects.name,
      invoiceId: communications.invoiceId, invoiceNumber: invoices.invoiceNumber,
      invoiceTotal: invoices.total, currency: invoices.currency,
      recipients: communications.recipients, cc: communications.cc, subject: communications.subject, body: communications.body,
      sentAt: communications.sentAt, refNumber: communications.refNumber, messageId: communications.messageId,
      attachments: communications.attachments, sender: communications.sender,
      customerRepId: customers.repId, projectRepId: projects.repId,
    })
      .from(communications)
      .leftJoin(customers, eq(customers.id, communications.customerId))
      .leftJoin(projects, eq(projects.id, communications.projectId))
      .leftJoin(invoices, eq(invoices.id, communications.invoiceId))
      .where(and(
        eq(communications.orgId, orgId), eq(communications.direction, "Outbound"),
        eq(communications.channel, "Email"), eq(communications.isDraft, false),
        refs ? inArray(communications.refNumber, refs) : gte(communications.sentAt, since),
      ))
      .orderBy(desc(communications.sentAt)).limit(MAX_ROWS);
    rows = raw.map(r => ({ ...r, sentAt: r.sentAt.toISOString() })) as any;
  }

  const scoped = visibleRepIds
    ? rows.filter(r => { const owner = r.projectRepId ?? r.customerRepId; return owner != null && visibleRepIds!.has(owner); })
    : rows;

  const emails = [...groupEmails(scoped), ...failures].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  return { emails, truncated: rows.length >= MAX_ROWS, days };
}
