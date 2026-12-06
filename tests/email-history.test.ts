import { describe, it, expect } from "vitest";
import { groupEmails, failedFromResults, filterEmails, summarise, splitAddresses, type HistoryRow } from "@/lib/email-history";

const row = (o: Partial<HistoryRow> = {}): HistoryRow => ({
  customerId: "c1", customerName: "Horgan Lynch", projectId: "pA", projectName: "Renville", invoiceId: "i1", invoiceNumber: "8320",
  invoiceTotal: 1000, currency: "EUR", recipients: "aoife@hl.test", cc: null, subject: "Open Invoices - Ref AR-1", body: "Hello",
  sentAt: "2026-11-26T18:49:00.000Z", refNumber: "AR-1", messageId: "m1", attachments: null, sender: null, ...o,
});

describe("groupEmails", () => {
  it("folds one email stored once per invoice into one record with every invoice and project", () => {
    const e = groupEmails([
      row(), row({ invoiceId: "i2", invoiceNumber: "8069", projectId: "pB", projectName: "Walsh Park", invoiceTotal: 500 }),
    ]);
    expect(e).toHaveLength(1);
    expect(e[0].invoices.map(i => i.number)).toEqual(["8320", "8069"]);
    expect(e[0].projects.map(p => p.name)).toEqual(["Renville", "Walsh Park"]);
    expect(e[0].invoiceCount).toBe(2);
  });

  it("keeps two emails with different references apart even to the same customer", () => {
    expect(groupEmails([row(), row({ refNumber: "AR-2", messageId: "m2", invoiceId: "i2" })])).toHaveLength(2);
  });

  it("never folds the same reference across two customers", () => {
    expect(groupEmails([row(), row({ customerId: "c2", customerName: "Other" })])).toHaveLength(2);
  });

  it("falls back to the message id, then to the same text in the same minute, when there is no reference", () => {
    expect(groupEmails([row({ refNumber: null }), row({ refNumber: null, invoiceId: "i2" })])).toHaveLength(1);
    expect(groupEmails([row({ refNumber: null, messageId: null }), row({ refNumber: null, messageId: null, invoiceId: "i2" })])).toHaveLength(1);
    expect(groupEmails([row({ refNumber: null, messageId: null }), row({ refNumber: null, messageId: null, body: "Different", invoiceId: "i2" })])).toHaveLength(2);
  });

  it("lists recipients and CC as separate clean addresses, once each", () => {
    const [e] = groupEmails([row({ recipients: "a@x.test, B <b@y.test>; A@x.test", cc: "rep@x.test, rep@x.test" })]);
    expect(e.to).toEqual(["a@x.test", "B <b@y.test>"]);
    expect(e.cc).toEqual(["rep@x.test"]);
  });

  it("says 'not recorded' for CC and attachments on a row sent before they were kept, never 'nobody' or 'nothing'", () => {
    const [old] = groupEmails([row({ cc: null, attachments: null })]);
    expect(old.ccRecorded).toBe(false);
    expect(old.included).toBeNull();
  });

  it("tells recorded-and-empty apart from not-recorded", () => {
    const [e] = groupEmails([row({ cc: null, attachments: "" })]);
    expect(e.ccRecorded).toBe(true);
    expect(e.cc).toEqual([]);
    expect(e.included).toEqual([]);
  });

  it("reads what was included and ignores anything it does not know", () => {
    const [e] = groupEmails([row({ attachments: "statement,portal,mystery" })]);
    expect(e.included).toEqual(["statement", "portal"]);
  });

  it("shows the newest first, and the earliest time of an email's rows as its time", () => {
    const list = groupEmails([
      row({ refNumber: "AR-1", sentAt: "2026-11-26T18:49:02.000Z" }), row({ refNumber: "AR-1", invoiceId: "i2", sentAt: "2026-11-26T18:49:00.000Z" }),
      row({ refNumber: "AR-0", messageId: "m0", sentAt: "2026-11-01T09:00:00.000Z" }),
    ]);
    expect(list.map(e => e.ref)).toEqual(["AR-1", "AR-0"]);
    expect(list[0].at).toBe("2026-11-26T18:49:00.000Z");
  });

  it("does not repeat an invoice that two rows both name", () => {
    expect(groupEmails([row(), row()])[0].invoices).toHaveLength(1);
  });
});

describe("failedFromResults", () => {
  const job = { id: "j1", createdAt: "2026-11-26T18:44:00.000Z", results: [
    { row: 1, ok: true, customer: "A", to: "a@x.test", ref: "AR-1" },
    { row: 2, ok: false, customer: "Butler", to: "m@butler.test", invoices: 3, error: "Mailbox rejected the address" },
  ] };
  it("returns only the failures, with the customer, recipient and reason", () => {
    const f = failedFromResults(job);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ status: "failed", customerName: "Butler", to: ["m@butler.test"], invoiceCount: 3, error: "Mailbox rejected the address", jobId: "j1" });
  });
  it("copes with a run that has no results yet", () => {
    expect(failedFromResults({ id: "j", createdAt: "2026-11-01T00:00:00.000Z", results: null })).toEqual([]);
  });
});

describe("filterEmails and summarise", () => {
  const list = [
    ...groupEmails([row({ attachments: "statement", sender: "Wajahat" })]),
    ...failedFromResults({ id: "j1", createdAt: "2026-11-26T18:44:00.000Z", results: [{ row: 1, ok: false, customer: "Butler", to: "m@butler.test", error: "Bounced" }] }),
  ];
  it("finds by customer, project, recipient, reference, invoice number, sender and error", () => {
    for (const q of ["horgan", "renville", "aoife@", "AR-1", "8320", "wajahat", "bounced"]) expect(filterEmails(list, { q }).length, q).toBeGreaterThan(0);
    expect(filterEmails(list, { q: "zzzz" })).toHaveLength(0);
  });
  it("filters by status", () => {
    expect(filterEmails(list, { status: "failed" }).every(e => e.status === "failed")).toBe(true);
    expect(filterEmails(list, { status: "sent" })).toHaveLength(1);
  });
  it("counts emails, customers and distinct invoices from what was sent, and failures apart", () => {
    expect(summarise(list)).toEqual({ emails: 1, failed: 1, invoices: 1, customers: 1 });
  });
});

describe("splitAddresses", () => {
  it("handles empty and null", () => { expect(splitAddresses(null)).toEqual([]); expect(splitAddresses("  ")).toEqual([]); });
});
