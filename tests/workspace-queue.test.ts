import { describe, it, expect } from "vitest";
import {
  buildWorkspace, comingUp, batchCandidates, collectInfo, classifyInvoice, addDaysYmd,
  type WorkspaceInvoice,
} from "@/lib/workspace-queue";

const TODAY = "2026-11-27";

function inv(over: Partial<WorkspaceInvoice> = {}): WorkspaceInvoice {
  return {
    id: "i1", custId: "c1", custName: "Acme", projName: null, invoiceNumber: "INV-1",
    bal: 100, currency: "USD", days: 10, dueDate: "2026-11-17", email: "a@acme.test",
    stageLabel: "New", promiseDate: null, hasOpenDispute: false, escalatedToName: null,
    lastChaseDay: null, daysSinceChase: null, chaseCount: 0, unreadReply: false,
    ...over,
  };
}

describe("buildWorkspace sections", () => {
  it("puts an overdue, never-chased customer in Now", () => {
    const [c] = buildWorkspace([inv()], TODAY);
    expect(c.section).toBe("now");
    expect(c.top.type).toBe("email");
    expect(c.wake).toBeNull();
  });

  it("a customer chased today is Done and wakes 7 days later", () => {
    const [c] = buildWorkspace([inv({ lastChaseDay: TODAY, daysSinceChase: 0, chaseCount: 1 })], TODAY);
    expect(c.section).toBe("done");
    expect(c.wake?.date).toBe("2026-12-04");
  });

  it("waiting on a commitment wakes the day after its date", () => {
    const [c] = buildWorkspace([inv({ promiseDate: "2026-12-01" })], TODAY);
    expect(c.section).toBe("wait");
    expect(c.wake).toEqual({ date: "2026-12-02", why: "Check the money arrived" });
  });

  it("a broken commitment needs a call today, not a wait", () => {
    const [c] = buildWorkspace([inv({ promiseDate: "2026-11-20" })], TODAY);
    expect(c.section).toBe("now");
    expect(c.top.type).toBe("call");
  });

  it("escalated and owned has no wake date, names the owner", () => {
    const [c] = buildWorkspace([inv({ stageLabel: "Escalated", escalatedToName: "Sam" })], TODAY);
    expect(c.section).toBe("wait");
    expect(c.wake?.date).toBeNull();
    expect(c.wake?.why).toContain("Sam");
  });

  it("not yet due is idle and wakes on the first due date", () => {
    const [c] = buildWorkspace([inv({ days: -3, dueDate: "2026-11-30" })], TODAY);
    expect(c.section).toBe("idle");
    expect(c.wake?.date).toBe("2026-11-30");
  });

  it("an unread reply outranks everything", () => {
    const [c] = buildWorkspace([inv({ unreadReply: true, promiseDate: "2026-12-01" })], TODAY);
    expect(c.section).toBe("now");
    expect(c.top.type).toBe("reply");
  });
});

describe("collectable vs blocked", () => {
  it("classifies each overdue invoice by what a person can do about it", () => {
    expect(classifyInvoice(inv({ days: -2 }), TODAY)).toBe("notdue");
    expect(classifyInvoice(inv({ hasOpenDispute: true }), TODAY)).toBe("disputed");
    expect(classifyInvoice(inv({ stageLabel: "Disputed" }), TODAY)).toBe("disputed");
    expect(classifyInvoice(inv({ promiseDate: "2026-12-01" }), TODAY)).toBe("committed");
    expect(classifyInvoice(inv({ stageLabel: "Escalated", escalatedToName: "Sam" }), TODAY)).toBe("owner");
    expect(classifyInvoice(inv({ stageLabel: "Retention" }), TODAY)).toBe("held");
    expect(classifyInvoice(inv(), TODAY)).toBe("collect");
  });

  it("a commitment date that has passed is collectable again, and flagged broken", () => {
    const ci = collectInfo([inv({ promiseDate: "2026-11-20" })], TODAY);
    expect(ci.coll).toEqual({ USD: 100 });
    expect(ci.broken).toBe(true);
  });

  it("splits one customer's money into collectable and blocked", () => {
    const ci = collectInfo([
      inv({ id: "a", bal: 300 }),
      inv({ id: "b", bal: 50, hasOpenDispute: true }),
      inv({ id: "c", bal: 70, promiseDate: "2026-12-02" }),
      inv({ id: "d", bal: 20, days: -4 }),
    ], TODAY);
    expect(ci.coll).toEqual({ USD: 300 });
    expect(ci.disputed).toEqual({ USD: 50 });
    expect(ci.committed).toEqual({ USD: 70 });
    expect(ci.blocked).toEqual({ USD: 120 });
    expect(ci.collectIds).toEqual(["a"]);
  });

  it("never adds different currencies together", () => {
    const [c] = buildWorkspace([inv({ id: "a", bal: 100 }), inv({ id: "b", bal: 50, currency: "EUR" })], TODAY);
    expect(c.total).toEqual({ USD: 100, EUR: 50 });
    expect(c.ci.coll).toEqual({ USD: 100, EUR: 50 });
  });

  it("ranks by collectable cash, so a big blocked balance does not jump the queue", () => {
    const list = buildWorkspace([
      inv({ id: "big", custId: "big", custName: "Big blocked", bal: 90000, hasOpenDispute: true }),
      inv({ id: "big2", custId: "big", custName: "Big blocked", bal: 500 }),
      inv({ id: "small", custId: "small", custName: "Small clear", bal: 5000 }),
    ], TODAY);
    expect(list.map(c => c.name)).toEqual(["Small clear", "Big blocked"]);
  });

  it("a broken commitment outranks a larger plain reminder", () => {
    const list = buildWorkspace([
      inv({ id: "p", custId: "p", custName: "Plain", bal: 9000 }),
      inv({ id: "b", custId: "b", custName: "Broken", bal: 2000, promiseDate: "2026-11-20" }),
    ], TODAY);
    expect(list[0].name).toBe("Broken");
  });
});

describe("buildWorkspace grouping and order", () => {
  it("one customer is one card; its most urgent invoice leads", () => {
    const list = buildWorkspace([
      inv({ id: "a", days: 5 }),
      inv({ id: "b", promiseDate: "2026-11-20" }),
    ], TODAY);
    expect(list).toHaveLength(1);
    expect(list[0].items[0].inv.id).toBe("b");
  });

  it("orders Now before Done before Waiting before Idle", () => {
    const list = buildWorkspace([
      inv({ id: "i", custId: "i", custName: "Idle", days: -2, dueDate: "2026-11-29" }),
      inv({ id: "w", custId: "w", custName: "Wait", promiseDate: "2026-12-03" }),
      inv({ id: "d", custId: "d", custName: "Done", lastChaseDay: TODAY, daysSinceChase: 0 }),
      inv({ id: "n", custId: "n", custName: "Now" }),
    ], TODAY);
    expect(list.map(c => c.section)).toEqual(["now", "done", "wait", "idle"]);
  });
});

describe("comingUp", () => {
  it("lists commitments, due invoices and chases as events, soonest first", () => {
    const list = buildWorkspace([
      inv({ id: "w", custId: "w", custName: "Wait", promiseDate: "2026-11-29", bal: 400 }),
      inv({ id: "d", custId: "d", custName: "Due", days: -2, dueDate: "2026-11-29", bal: 90 }),
      inv({ id: "c", custId: "c", custName: "Chased", lastChaseDay: "2026-11-25", daysSinceChase: 2, chaseCount: 1, bal: 60 }),
    ], TODAY);
    const ev = comingUp(list, TODAY);
    expect(ev.map(e => `${e.date} ${e.kind} ${e.name}`)).toEqual([
      "2026-11-29 commitment Wait",
      "2026-11-29 due Due",
      "2026-12-02 chase Chased",
    ]);
    expect(ev[0].amount).toEqual({ USD: 400 });
  });

  it("disputed invoices schedule nothing", () => {
    const list = buildWorkspace([inv({ promiseDate: "2026-11-29", hasOpenDispute: true })], TODAY);
    expect(comingUp(list, TODAY)).toEqual([]);
  });

  it("includes today and ignores anything past the window", () => {
    const list = buildWorkspace([
      inv({ id: "t", custId: "t", custName: "Today", days: 0, dueDate: TODAY }),
      inv({ id: "f", custId: "f", custName: "Far", promiseDate: "2026-12-20" }),
    ], TODAY);
    const ev = comingUp(list, TODAY);
    expect(ev.map(e => e.name)).toEqual(["Today"]);
  });

  it("addDaysYmd crosses month and year ends", () => {
    expect(addDaysYmd("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysYmd("2026-11-27", 7)).toBe("2026-12-04");
  });
});

describe("batchCandidates", () => {
  it("picks customers whose only need is a reminder and leaves disputed invoices out", () => {
    const list = buildWorkspace([
      inv({ id: "a", custId: "a", custName: "A", bal: 100 }),
      inv({ id: "b1", custId: "b", custName: "B", bal: 200 }),
      inv({ id: "b2", custId: "b", custName: "B", bal: 40, hasOpenDispute: true }),
      inv({ id: "r", custId: "r", custName: "Replied", unreadReply: true }),
    ], TODAY);
    const b = batchCandidates(list);
    expect(b.custIds.sort()).toEqual(["a", "b"]);
    expect(b.invoiceIds.sort()).toEqual(["a", "b1"]);
    expect(b.amount).toEqual({ USD: 300 });
  });

  it("skips invoices with no email address", () => {
    const list = buildWorkspace([inv({ id: "x", email: null })], TODAY);
    expect(batchCandidates(list).invoiceIds).toEqual([]);
  });
});
