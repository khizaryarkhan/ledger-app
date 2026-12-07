/**
 * Customer Inbox: turns the scattered correspondence records into one
 * conversation per customer. Pure (no db, no network) so the rules are tested.
 *
 * Sources, all already stored:
 *  - communications: emails both ways, notes, calls, meetings, stage changes,
 *    and the acknowledgement/resolution lines the dispute route writes.
 *  - invoice_disputes and invoice_promises (via /api/responses): what the
 *    customer told us through the portal, or a colleague logged.
 *
 * Two facts shape the rules:
 *  - One email to several invoices is stored as one row PER invoice, sharing a
 *    reference number. The thread shows it once, with every invoice on it.
 *  - Nothing records that a person has READ a message. "Awaiting a reply" is
 *    therefore counted from what the customer sent since our last reply, and is
 *    never called "unread".
 */

export type ThreadKind = "email-out" | "email-in" | "note" | "call" | "event" | "dispute" | "commit";

export type ThreadItem = {
  key: string;
  kind: ThreadKind;
  /** ISO instant. */
  at: string;
  /** Viewer's local calendar day, YYYY-MM-DD. */
  day: string;
  who: string;
  subject: string;
  body: string;
  ref: string | null;
  to: string | null;
  invoiceIds: string[];
  invoiceNumbers: string[];
  projectIds: string[];
  /** Dispute: Open | Under Review | Resolved | Rejected. */
  status?: string;
  outcome?: string | null;
  category?: string;
  /** Commitment: the YYYY-MM-DD the customer said they would pay. */
  commitDate?: string;
  commitBroken?: boolean;
  /** Dispute / commitment record ids (several when cards were folded), for actions. */
  recordIds?: string[];
};

export type CommRow = {
  id: string; customerId: string; invoiceId: string | null; projectId: string | null;
  direction: string; channel: string; subject: string | null; sender: string | null;
  recipients: string | null; body: string | null; sentAt: string; refNumber: string | null;
  isDraft?: boolean; messageId?: string | null;
};
export type DisputeRow = {
  id: string; invoiceId: string; category: string; reason: string | null; source: string; status: string;
  outcome: string | null; resolution: string | null; createdAt: string; raisedByName?: string | null;
};
export type PromiseRow = {
  id: string; invoiceId: string; promiseDate: string; amount: number | null; source: string; status: string;
  note: string | null; createdAt: string; isBroken?: boolean; enteredByName?: string | null;
};
export type InvoiceRef = { id: string; customerId: string; invoiceNumber: string; projectId: string | null };

/** The viewer's local calendar day of an instant, as YYYY-MM-DD. */
export function localDay(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * What a client wrote on the customer portal, minus the lines the portal adds
 * for a commitment or a dispute. Every portal submission is stored as one
 * inbound `Portal` communication whose body joins those lines with the client's
 * own free-text note; the commitment and dispute have their own cards, so only
 * the note is left. A comment sent on its own (no date, no dispute) has no other
 * record at all, which is why this must not be skipped. "" = nothing to show.
 */
export function portalNoteText(body: string | null | undefined): string {
  return (body ?? "").split("\n")
    .filter(l => !/^Committed to pay /.test(l) && !/^Dispute: /.test(l))
    .join("\n").trim();
}

function kindOf(c: CommRow): ThreadKind | null {
  if (c.isDraft) return null;
  if (c.channel === "Portal") return c.direction === "Inbound" && portalNoteText(c.body) ? "email-in" : null;
  switch (c.channel) {
    case "Email": return c.direction === "Inbound" ? "email-in" : "email-out";
    case "Chase": return "email-out";
    case "Note": return "note";
    case "Phone": case "Meeting": return "call";
    case "StageChange": case "Dispute": return "event";
    default: return null;
  }
}

/** Collapse key: rows that are the same message stored once per invoice. */
function collapseKey(c: CommRow, kind: ThreadKind): string {
  // One portal submission covering several invoices writes one row per invoice
  // with a subject naming THAT invoice, so the subject must not tell them apart.
  if (c.channel === "Portal") return `${kind}|portal|${portalNoteText(c.body)}|${c.sentAt.slice(0, 16)}`;
  if (c.refNumber && (kind === "email-out" || kind === "email-in")) return `${kind}|${c.refNumber}|${c.direction}`;
  if (c.messageId) return `${kind}|${c.messageId}`;
  // No reference: the same text from the same person within the same minute is one message.
  return `${kind}|${c.channel}|${c.direction}|${c.subject ?? ""}|${c.body ?? ""}|${c.sentAt.slice(0, 16)}`;
}

export function buildThreads(input: {
  invoices: InvoiceRef[]; comms: CommRow[]; disputes: DisputeRow[]; promises: PromiseRow[];
}): Map<string, ThreadItem[]> {
  const inv = new Map(input.invoices.map(i => [i.id, i]));
  const out = new Map<string, ThreadItem[]>();
  const add = (customerId: string, item: ThreadItem) => {
    const list = out.get(customerId) ?? [];
    list.push(item);
    out.set(customerId, list);
  };
  const refs = (ids: string[]) => ({
    invoiceNumbers: ids.map(id => inv.get(id)?.invoiceNumber).filter((n): n is string => !!n),
    projectIds: Array.from(new Set(ids.map(id => inv.get(id)?.projectId).filter((p): p is string => !!p))),
  });

  // Communications, collapsed.
  const merged = new Map<string, { row: CommRow; kind: ThreadKind; ids: Set<string>; projects: Set<string> }>();
  for (const c of input.comms) {
    const kind = kindOf(c); if (!kind) continue;
    const k = `${c.customerId}|${collapseKey(c, kind)}`;
    const m = merged.get(k) ?? { row: c, kind, ids: new Set<string>(), projects: new Set<string>() };
    if (c.invoiceId) m.ids.add(c.invoiceId);
    if (c.projectId) m.projects.add(c.projectId);
    // Keep the earliest timestamp as the message time.
    if (c.sentAt < m.row.sentAt) m.row = { ...m.row, sentAt: c.sentAt };
    merged.set(k, m);
  }
  merged.forEach((m, k) => {
    const ids = Array.from(m.ids), r = refs(ids);
    const c = m.row;
    add(c.customerId, {
      key: `c:${k}`, kind: m.kind, at: c.sentAt, day: localDay(c.sentAt),
      who: c.sender || (c.channel === "Portal" ? "Customer portal" : m.kind === "email-in" ? "Customer" : "Your team"),
      subject: c.subject ?? "", body: c.channel === "Portal" ? portalNoteText(c.body) : (c.body ?? ""), ref: c.refNumber ?? null, to: c.recipients ?? null,
      invoiceIds: ids, invoiceNumbers: r.invoiceNumbers,
      projectIds: Array.from(new Set([...r.projectIds, ...Array.from(m.projects)])),
    });
  });

  for (const d of input.disputes) {
    const i = inv.get(d.invoiceId); if (!i) continue;
    add(i.customerId, {
      key: `d:${d.id}`, kind: "dispute", at: d.createdAt, day: localDay(d.createdAt),
      who: d.source === "Customer Portal" ? "Customer portal" : d.raisedByName ? `Logged by ${d.raisedByName}` : d.source,
      subject: d.category, body: d.reason ?? "", ref: null, to: null,
      invoiceIds: [d.invoiceId], invoiceNumbers: [i.invoiceNumber], projectIds: i.projectId ? [i.projectId] : [],
      status: d.status, outcome: d.outcome, category: d.category, recordIds: [d.id],
    });
  }
  for (const p of input.promises) {
    const i = inv.get(p.invoiceId); if (!i || p.status === "Superseded") continue;
    add(i.customerId, {
      key: `p:${p.id}`, kind: "commit", at: p.createdAt, day: localDay(p.createdAt),
      who: p.source === "Customer Portal" ? "Customer portal" : p.enteredByName ? `Logged by ${p.enteredByName}` : p.source,
      subject: "Commitment", body: p.note ?? "", ref: null, to: null,
      invoiceIds: [p.invoiceId], invoiceNumbers: [i.invoiceNumber], projectIds: i.projectId ? [i.projectId] : [],
      status: p.status, commitDate: p.promiseDate, commitBroken: !!p.isBroken, recordIds: [p.id],
    });
  }

  // Several disputes or commitments that arrived together (same source, same
  // minute, same text) are one card on several invoices, not several cards.
  out.forEach((list, cust) => {
    const folded: ThreadItem[] = [];
    const seen = new Map<string, ThreadItem>();
    for (const it of list) {
      if (it.kind === "dispute" || it.kind === "commit") {
        const k = `${it.kind}|${it.who}|${it.at.slice(0, 16)}|${it.subject}|${it.body}|${it.commitDate ?? ""}|${it.status ?? ""}`;
        const prev = seen.get(k);
        if (prev) {
          prev.invoiceIds.push(...it.invoiceIds); prev.invoiceNumbers.push(...it.invoiceNumbers);
          prev.recordIds = [...(prev.recordIds ?? []), ...(it.recordIds ?? [])];
          prev.projectIds = Array.from(new Set([...prev.projectIds, ...it.projectIds]));
          continue;
        }
        const copy = { ...it, invoiceIds: [...it.invoiceIds], invoiceNumbers: [...it.invoiceNumbers], recordIds: [...(it.recordIds ?? [])] };
        seen.set(k, copy); folded.push(copy);
      } else folded.push(it);
    }
    folded.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.key < b.key ? -1 : 1));
    out.set(cust, folded);
  });
  return out;
}

export type ConversationSummary = {
  customerId: string;
  lastAt: string | null;
  preview: string;
  /** Customer messages (and unanswered disputes) since our last reply. */
  awaiting: number;
  hasOpenDispute: boolean;
};

export function previewOf(it: ThreadItem | undefined): string {
  if (!it) return "";
  switch (it.kind) {
    case "email-out": return `You: ${it.subject || it.body}`;
    case "email-in": return it.body || it.subject;
    case "note": return `Note: ${it.body}`;
    case "call": return `Call: ${it.body || it.subject}`;
    case "dispute": return `Dispute: ${it.body || it.subject}`;
    case "commit": return it.commitDate ? `Committed to pay ${it.commitDate}` : "Committed to pay";
    default: return it.subject || it.body;
  }
}

export function summarise(customerId: string, items: ThreadItem[]): ConversationSummary {
  const visible = items.filter(i => i.kind !== "event");
  let lastReply = -1;
  items.forEach((it, i) => { if (it.kind === "email-out" || (it.kind === "dispute" && it.status && it.status !== "Open")) lastReply = i; });
  const awaiting = items.filter((it, i) => i > lastReply && (it.kind === "email-in" || (it.kind === "dispute" && it.status === "Open"))).length;
  const last = visible[visible.length - 1];
  return {
    customerId, lastAt: last ? last.at : null, preview: previewOf(last), awaiting,
    hasOpenDispute: items.some(it => it.kind === "dispute" && (it.status === "Open" || it.status === "Under Review")),
  };
}

/** Does anything in the thread contain the text, case-insensitively? Returns the first hit's snippet. */
export function searchThread(items: ThreadItem[], q: string): { before: string; hit: string; after: string } | null {
  const needle = q.trim().toLowerCase(); if (!needle) return null;
  for (const it of items) {
    for (const text of [it.body, it.subject, it.invoiceNumbers.join(" ")]) {
      const at = text.toLowerCase().indexOf(needle);
      if (at >= 0) return { before: text.slice(Math.max(0, at - 18), at), hit: text.slice(at, at + needle.length), after: text.slice(at + needle.length, at + needle.length + 40) };
    }
  }
  return null;
}

/** Restrict a thread to one project. Items tied to no project (notes, events) always stay. */
export function forProject(items: ThreadItem[], projectId: string | "all"): ThreadItem[] {
  if (projectId === "all") return items;
  return items.filter(it => it.projectIds.length === 0 || it.projectIds.includes(projectId));
}
