import { describe, it, expect } from "vitest";
import {
  buildThreads, summarise, searchThread, forProject, type CommRow, type DisputeRow, type PromiseRow, type InvoiceRef,
} from "@/lib/conversation-thread";

const invoices: InvoiceRef[] = [
  { id: "i1", customerId: "c1", invoiceNumber: "8320", projectId: "pA" },
  { id: "i2", customerId: "c1", invoiceNumber: "8069", projectId: "pB" },
  { id: "i3", customerId: "c2", invoiceNumber: "9012", projectId: null },
];
const comm = (o: Partial<CommRow>): CommRow => ({
  id: Math.random().toString(36).slice(2), customerId: "c1", invoiceId: "i1", projectId: "pA", direction: "Outbound", channel: "Email",
  subject: "Open invoices", sender: "You", recipients: "a@x.test", body: "Hello", sentAt: "2026-11-01T10:00:00.000Z", refNumber: null, ...o,
});
const dispute = (o: Partial<DisputeRow> = {}): DisputeRow => ({
  id: "d1", invoiceId: "i1", category: "Other", reason: "Too early", source: "Customer Portal", status: "Open",
  outcome: null, resolution: null, createdAt: "2026-11-02T09:00:00.000Z", ...o,
});
const promise = (o: Partial<PromiseRow> = {}): PromiseRow => ({
  id: "p1", invoiceId: "i3", promiseDate: "2026-12-04", amount: null, source: "Customer Portal", status: "Active",
  note: "After the monthly run", createdAt: "2026-11-26T12:00:00.000Z", ...o,
});
const build = (o: { comms?: CommRow[]; disputes?: DisputeRow[]; promises?: PromiseRow[] }) =>
  buildThreads({ invoices, comms: o.comms ?? [], disputes: o.disputes ?? [], promises: o.promises ?? [] });

describe("buildThreads", () => {
  it("shows one email once when it was stored once per invoice", () => {
    const t = build({ comms: [
      comm({ invoiceId: "i1", refNumber: "AR-1" }), comm({ invoiceId: "i2", projectId: "pB", refNumber: "AR-1" }),
    ] }).get("c1")!;
    expect(t).toHaveLength(1);
    expect(t[0].invoiceNumbers.sort()).toEqual(["8069", "8320"]);
    expect(t[0].projectIds.sort()).toEqual(["pA", "pB"]);
  });

  it("keeps an outbound and an inbound message with the same reference apart", () => {
    const t = build({ comms: [comm({ refNumber: "AR-1" }), comm({ direction: "Inbound", refNumber: "AR-1", sentAt: "2026-11-03T08:00:00.000Z" })] }).get("c1")!;
    expect(t.map(i => i.kind)).toEqual(["email-out", "email-in"]);
  });

  it("never merges two different messages that merely share a minute", () => {
    const t = build({ comms: [comm({ body: "One" }), comm({ body: "Two", invoiceId: "i2" })] }).get("c1")!;
    expect(t).toHaveLength(2);
  });

  it("leaves drafts out and files channels under the right kind", () => {
    const t = build({ comms: [
      comm({ isDraft: true, body: "unsent" }), comm({ channel: "Note", sentAt: "2026-11-04T10:00:00.000Z" }),
      comm({ channel: "Phone", sentAt: "2026-11-05T10:00:00.000Z" }), comm({ channel: "StageChange", sentAt: "2026-11-06T10:00:00.000Z" }),
    ] }).get("c1")!;
    expect(t.map(i => i.kind)).toEqual(["note", "call", "event"]);
  });

  it("orders everything by time across sources", () => {
    const t = build({ comms: [comm({ sentAt: "2026-11-03T10:00:00.000Z" })], disputes: [dispute()], promises: [promise({ invoiceId: "i1" })] }).get("c1")!;
    expect(t.map(i => i.kind)).toEqual(["dispute", "email-out", "commit"]);
  });

  it("puts a dispute on the customer that owns the invoice, and drops one for an unknown invoice", () => {
    const m = build({ disputes: [dispute({ invoiceId: "i3" }), dispute({ id: "d2", invoiceId: "nope" })] });
    expect(m.get("c2")).toHaveLength(1);
    expect(m.get("c1")).toBeUndefined();
  });

  it("folds disputes that arrived together into one card on several invoices", () => {
    const t = build({ disputes: [dispute({ id: "d1", invoiceId: "i1" }), dispute({ id: "d2", invoiceId: "i2" })] }).get("c1")!;
    expect(t).toHaveLength(1);
    expect(t[0].invoiceNumbers.sort()).toEqual(["8069", "8320"]);
  });

  it("does not fold disputes with different reasons", () => {
    const t = build({ disputes: [dispute({ id: "d1" }), dispute({ id: "d2", invoiceId: "i2", reason: "Wrong amount" })] }).get("c1")!;
    expect(t).toHaveLength(2);
  });

  it("skips a superseded commitment and keeps the date as the literal string", () => {
    const t = build({ promises: [promise({ id: "old", status: "Superseded" }), promise()] }).get("c2")!;
    expect(t).toHaveLength(1);
    expect(t[0].commitDate).toBe("2026-12-04");
  });
});

describe("summarise", () => {
  it("counts what the customer sent since our last reply, never 'unread'", () => {
    const t = build({ comms: [
      comm({ sentAt: "2026-11-01T10:00:00.000Z" }),
      comm({ direction: "Inbound", sender: "Aoife", body: "Any update?", sentAt: "2026-11-02T10:00:00.000Z" }),
      comm({ direction: "Inbound", sender: "Aoife", body: "Following up", sentAt: "2026-11-03T10:00:00.000Z" }),
    ] }).get("c1")!;
    expect(summarise("c1", t).awaiting).toBe(2);
    expect(summarise("c1", t).preview).toBe("Following up");
  });

  it("goes back to zero once we reply", () => {
    const t = build({ comms: [
      comm({ direction: "Inbound", sender: "Aoife", body: "Any update?", sentAt: "2026-11-02T10:00:00.000Z" }),
      comm({ body: "Sorry for the delay", sentAt: "2026-11-03T10:00:00.000Z" }),
    ] }).get("c1")!;
    expect(summarise("c1", t).awaiting).toBe(0);
  });

  it("treats an open dispute as waiting for us, and an acknowledged one as answered", () => {
    expect(summarise("c1", build({ disputes: [dispute()] }).get("c1")!).awaiting).toBe(1);
    expect(summarise("c1", build({ disputes: [dispute({ status: "Under Review" })] }).get("c1")!).awaiting).toBe(0);
  });

  it("flags an open dispute", () => {
    expect(summarise("c1", build({ disputes: [dispute({ status: "Under Review" })] }).get("c1")!).hasOpenDispute).toBe(true);
    expect(summarise("c1", build({ disputes: [dispute({ status: "Resolved" })] }).get("c1")!).hasOpenDispute).toBe(false);
  });

  it("does not let a stage-change line be the preview", () => {
    const t = build({ comms: [comm({ body: "Real message" }), comm({ channel: "StageChange", subject: "Stage changed", sentAt: "2026-11-09T10:00:00.000Z" })] }).get("c1")!;
    expect(summarise("c1", t).preview).toBe("You: Open invoices");
  });
});

describe("searchThread and forProject", () => {
  const t = build({ comms: [comm({ body: "Please send the valuation for Renville" })] }).get("c1")!;
  it("finds text in a message and reports the surrounding words", () => {
    const hit = searchThread(t, "valuation")!;
    expect(hit.hit).toBe("valuation");
    expect(hit.after).toContain("Renville");
  });
  it("finds an invoice number", () => { expect(searchThread(t, "8320")).not.toBeNull(); });
  it("returns nothing for an empty query or a miss", () => {
    expect(searchThread(t, "  ")).toBeNull();
    expect(searchThread(t, "zzzz")).toBeNull();
  });
  it("filters to a project but keeps items tied to no project", () => {
    const all = build({ comms: [comm({}), comm({ invoiceId: "i2", projectId: "pB", body: "B" }), comm({ channel: "Note", invoiceId: null, projectId: null, body: "team" })] }).get("c1")!;
    const onlyA = forProject(all, "pA");
    expect(onlyA.map(i => i.body).sort()).toEqual(["Hello", "team"]);
    expect(forProject(all, "all")).toHaveLength(3);
  });
});

describe("what a client writes on the customer portal", () => {
  const portal = (o: Partial<CommRow>): CommRow => comm({
    channel: "Portal", direction: "Inbound", sender: null, recipients: null, subject: "Customer response — #8320",
    sentAt: "2026-12-05T10:00:00.000Z", ...o,
  });

  it("shows a comment sent on its own, which has no other record at all", () => {
    const t = build({ comms: [portal({ body: "We will pay after the site visit on Friday." })] }).get("c1")!;
    expect(t).toHaveLength(1);
    expect(t[0].kind).toBe("email-in");
    expect(t[0].who).toBe("Customer portal");
    expect(t[0].body).toBe("We will pay after the site visit on Friday.");
  });

  it("shows only the client's own note when it came with a commitment, never the commitment text twice", () => {
    const t = build({
      comms: [portal({ body: "Committed to pay full balance by 2026-12-12\nPlease send the revised statement." })],
      promises: [promise({ invoiceId: "i1", promiseDate: "2026-12-12", createdAt: "2026-12-05T10:00:00.000Z" })],
    }).get("c1")!;
    expect(t.map(i => i.kind).sort()).toEqual(["commit", "email-in"]);
    expect(t.find(i => i.kind === "email-in")!.body).toBe("Please send the revised statement.");
  });

  it("adds nothing for a portal row that only repeats a commitment or a dispute", () => {
    const t = build({
      comms: [portal({ body: "Committed to pay full balance by 2026-12-12" }), portal({ body: "Dispute: Other — too early", invoiceId: "i2" })],
    }).get("c1");
    expect(t ?? []).toHaveLength(0);
  });

  it("shows one comment on several invoices once, even though each row names its own invoice", () => {
    const t = build({ comms: [
      portal({ body: "Same answer for all of these.", subject: "Customer response — #8320", invoiceId: "i1" }),
      portal({ body: "Same answer for all of these.", subject: "Customer response — #8069", invoiceId: "i2", projectId: "pB" }),
    ] }).get("c1")!;
    expect(t).toHaveLength(1);
    expect(t[0].invoiceNumbers.sort()).toEqual(["8069", "8320"]);
  });

  it("counts a portal comment as waiting for a reply until we answer", () => {
    const waiting = build({ comms: [portal({ body: "Can you resend the statement?" })] }).get("c1")!;
    expect(summarise("c1", waiting).awaiting).toBe(1);
    expect(summarise("c1", waiting).preview).toBe("Can you resend the statement?");
    const answered = build({ comms: [portal({ body: "Can you resend the statement?" }), comm({ body: "Done", sentAt: "2026-12-06T10:00:00.000Z" })] }).get("c1")!;
    expect(summarise("c1", answered).awaiting).toBe(0);
  });

  it("ignores a portal row that is not inbound", () => {
    expect(build({ comms: [portal({ direction: "Outbound", body: "Staff-side line" })] }).get("c1") ?? []).toHaveLength(0);
  });
});
