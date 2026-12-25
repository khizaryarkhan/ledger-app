import { describe, expect, it } from "vitest";
import { byUrgency, jobFlow, type JobBatch, type JobFacts } from "@/lib/dyeing/job-flow";

const batch = (p: Partial<JobBatch> = {}): JobBatch => ({
  id: "b1", label: "Batch 1", status: "Planned", qty: 300, rerunOfId: null, fromReturn: false, quality: "None", left: 300, heldBy: null,
  drained: false, hasFormula: true, plannedStart: null, reportMissing: false, ...p,
});
const facts = (p: Partial<JobFacts> = {}): JobFacts => ({
  kg: 300, batches: [], reworkWaiting: 0, labDipPending: false, reportRequired: false, toInvoice: [], ...p,
});
const flow = (b: Partial<JobBatch>[], p: Partial<JobFacts> = {}) => jobFlow(facts({ batches: b.map(x => batch(x)), ...p }));
const states = (f: ReturnType<typeof jobFlow>) => f.steps.map(s => s.state);

describe("one job, start to finish", () => {
  it.each([
    ["no batches", [], {}, "plan", "plan"],
    ["planned with a formula", [{}], {}, "planned", "start"],
    ["planned without a formula", [{ hasFormula: false }], {}, "planned", "formula"],
    ["in the bath", [{ status: "Running" }], {}, "dyeing", "work"],
    ["drained", [{ status: "Running", drained: true }], {}, "finishing", "work"],
    ["finished, not checked", [{ status: "Done" }], {}, "check", "report"],
    ["passed", [{ status: "Done", quality: "Passed" }], {}, "ready", "deliver"],
    ["delivered, not billed", [{ status: "Done", quality: "Passed", left: 0 }], { toInvoice: [{ id: "d1", no: "DCD-0001" }] }, "invoice", "invoice"],
  ] as const)("%s", (_n, b, p, stage, action) => {
    const got = flow(b as unknown as Partial<JobBatch>[], p as Partial<JobFacts>);
    expect(got.stage).toBe(stage);
    expect(got.next?.action).toBe(action);
  });

  it("closes only when everything is delivered and billed, and then asks for nothing", () => {
    const got = flow([{ status: "Done", quality: "Passed", left: 0 }]);
    expect(got.stage).toBe("closed");
    expect(got.next).toBeNull();
    expect(states(got).every(s => s === "done")).toBe(true);
  });
});

describe("a job is where its slowest part is", () => {
  it("weight without a machine keeps it at To plan though a batch is running", () => {
    expect(flow([{ status: "Running", qty: 100 }]).stage).toBe("plan");
  });
  it("one batch delivered and one still dyeing reads Dyeing, and the delivered one can be billed", () => {
    const got = flow([{ id: "a", status: "Done", qty: 150, quality: "Passed", left: 0 }, { id: "b", label: "Batch 2", status: "Running", qty: 150 }],
      { toInvoice: [{ id: "d1", no: "DCD-0001" }] });
    expect(got.stage).toBe("dyeing");
    expect(got.next?.batchId).toBe("b");
    expect(got.also.map(a => a.action)).toEqual(["invoice"]);
    expect(got.steps.find(s => s.key === "dye")?.note).toBe("1 of 2 batches");
  });
  it("a cancelled batch counts for nothing", () => {
    expect(flow([{ status: "Cancelled" }]).stage).toBe("plan");
  });
  it("starts the batch planned first", () => {
    expect(flow([{ id: "a", qty: 150, plannedStart: "2027-01-05" }, { id: "b", qty: 150, plannedStart: "2027-01-02" }]).next?.batchId).toBe("b");
  });
});

describe("what stops a job", () => {
  it("a failed batch asks for a decision before anything else", () => {
    const got = flow([{ id: "a", status: "Done", qty: 150, quality: "Failed" }, { id: "b", qty: 150 }]);
    expect(got.next).toMatchObject({ action: "resolve", batchId: "a" });
    expect(got.stops[0]).toContain("failed a check");
    expect(states(got)).toContain("stopped");
  });
  it("a shade held in the bath is put right on the batch", () => {
    expect(flow([{ status: "Running", quality: "Hold" }]).next?.action).toBe("work");
  });
  it("a full re-dye replaces the result that sent it back", () => {
    const got = flow([{ id: "a", status: "Done", quality: "Failed", heldBy: "check", left: 0 }, { id: "r", label: "the re-dye", rerunOfId: "a" }]);
    expect(got.stage).toBe("planned");
    expect(got.stops).toEqual([]);
  });
  it("the failed rest of a part re-dye still needs a decision, even with the re-dye delivered", () => {
    const got = flow([{ id: "a", status: "Done", quality: "Failed", heldBy: "check", left: 200 }, { id: "r", rerunOfId: "a", qty: 100, status: "Done", quality: "Passed", left: 0 }]);
    expect(got.next).toMatchObject({ action: "resolve", batchId: "a" });
  });
  it("a failed testing report is put right by a re-test, or a re-dye", () => {
    const got = flow([{ status: "Done", quality: "Failed", heldBy: "report" }], { reportRequired: true });
    expect(got.next?.action).toBe("report");
    expect(got.also.map(a => a.action)).toEqual(["resolve"]);
  });
  it("batches that lost different amounts still close once nothing is left of them", () => {
    expect(flow([{ id: "a", qty: 150, status: "Done", quality: "Passed", left: 0 }, { id: "b", qty: 150, status: "Done", left: 0 }]).stage).toBe("closed");
  });
  it("re-dyed goods that went out are invoiced like any others", () => {
    const got = flow([{ status: "Done", quality: "Failed", left: 0 }, { id: "r", rerunOfId: "b1", status: "Done", quality: "Passed", left: 0 }], { toInvoice: [{ id: "d", no: "CD-1" }] });
    expect(got.next?.action).toBe("invoice");
  });
  it("a pending lab dip stops dyeing, not planning", () => {
    expect(flow([], { labDipPending: true }).next?.action).toBe("plan");
    expect(flow([{}], { labDipPending: true }).next?.action).toBe("labdip");
    expect(flow([{ status: "Running" }], { labDipPending: true }).stops).toEqual([]);
  });
  it("goods that are ready can go while a rework or another batch is still to be done", () => {
    const got = flow([{ id: "a", status: "Done", qty: 150, quality: "Passed", left: 140 }, { id: "b", qty: 150, status: "Done", quality: "Passed", left: 0 }], { reworkWaiting: 40 });
    expect(got.next?.action).toBe("rework");
    expect(got.also).toMatchObject([{ action: "deliver", label: "Deliver the 140 kg that is ready" }]);
    // Held goods are never offered.
    expect(flow([{ status: "Done", quality: "Hold", heldBy: "report", left: 140 }], { reworkWaiting: 40 }).also.map(a => a.action)).not.toContain("deliver");
  });
  it("goods that came back reopen a finished job", () => {
    const got = flow([{ status: "Done", quality: "Passed", left: 0 }], { reworkWaiting: 40 });
    expect(got.stage).toBe("plan");
    expect(got.next?.action).toBe("rework");
  });
});

describe("the testing report", () => {
  it("may be skipped only where the customer does not need one", () => {
    expect(flow([{ status: "Done" }]).also.map(a => a.action)).toEqual(["deliver"]);
    expect(flow([{ status: "Done", reportMissing: true }], { reportRequired: true }).also).toEqual([]);
  });
  it("a visual pass is not enough where the report is required", () => {
    expect(flow([{ status: "Done", quality: "Passed", reportMissing: true }], { reportRequired: true }).stage).toBe("check");
  });
});

it("puts the earliest date first and undated jobs last", () => {
  expect(byUrgency([{ expectedDate: null }, { expectedDate: "2027-01-08" }, { expectedDate: "2027-01-02" }]).map(j => j.expectedDate)).toEqual(["2027-01-02", "2027-01-08", null]);
});
