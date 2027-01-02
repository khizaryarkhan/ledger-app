import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { workTasks, type WorkBatch, type WorkFacts, type WorkJob } from "@/lib/dyeing/my-work";
import { WORK_ROLES, WORK_ROLE_INFO, inWorkMenu, isWorkRole } from "@/lib/dyeing/work-roles";
import { editionHome } from "@/lib/dyehouse-edition";
import type { JobAction, JobStage } from "@/lib/dyeing/job-flow";

const today = "2026-12-25";
const facts = (p: Partial<WorkFacts> = {}): WorkFacts => ({ today, jobs: [], samples: [], ordered: [], waiting: [], batches: [], shortages: [], expiring: [], overDays: [], runningLong: [], toInvoice: [], messages: [], readyLoose: [], ...p });
const job = (stage: JobStage, action: JobAction | null, p: Partial<WorkJob> = {}, also: JobAction[] = [], stops: string[] = []): WorkJob => ({
  id: stage, dyeLotNo: "DL-1", partyId: "p", partyName: "Test Textiles", shade: "Navy", kg: 300, expectedDate: "2026-12-30", labDipPending: false, toInvoice: [],
  flow: { stage, stops, steps: [], next: action && { action, label: action, detail: "" }, also: also.map(a => ({ action: a, label: a, detail: "" })) }, ...p,
});
const batch = (p: Partial<WorkBatch> = {}): WorkBatch => ({ id: "b", batchNo: "PB-1", status: "Planned", dyeLotId: "d", machine: "Jet 1", plannedQty: 300, plannedStart: today, ownerName: "Test Textiles", formula: "FM-1", ...p });
const order = { id: "c", orderId: "o", orderNo: "CO-1", customerRef: "CC-1", partyId: "p", partyName: "Test Textiles", shade: "Olive", toCome: 360, expectedDate: null, labDip: "pending" };
const roles = (f: Partial<WorkFacts>) => [...new Set(workTasks(facts(f)).map(t => t.role))].sort();

describe("each thing goes to the person whose job it is", () => {
  it("before the fabric arrives: the store receives it and the lab settles the colour", () => {
    expect(roles({ ordered: [order] })).toEqual(["lab", "store"]);
    expect(roles({ ordered: [{ ...order, labDip: "approved" }] })).toEqual(["store"]);
  });
  it("a sample goes to the lab: first the test, then the formula, and off the list once finished", () => {
    const s = { id: "s", sampleNo: "SMP-1", partyId: "p", shadeId: "sh", answered: 0, sentOn: null, partyName: "Test Textiles", colour: "Olive", stage: "test" as const, statedFabric: "jersey", fabric: null, neededBy: "2026-12-24" };
    const [task] = workTasks(facts({ samples: [s] }));
    expect(task).toMatchObject({ role: "lab", state: "late", button: "Test the fabric", act: { kind: "go", href: "/supply-chain/samples?open=s&test=1" } });
    expect(workTasks(facts({ samples: [{ ...s, stage: "formula" }] }))[0].button).toBe("Record a lab dip");
    expect(workTasks(facts({ samples: [{ ...s, stage: "send" }] }))[0].button).toBe("Send it");
    const wait = (sentOn: string) => workTasks(facts({ samples: [{ ...s, neededBy: null, stage: "answer", sentOn }] })).map(x => x.role);
    expect([wait("2000-01-01"), wait(facts({}).today)]).toEqual([["manager", "lab"], ["lab"]]);
    expect(workTasks(facts({ samples: [{ ...s, stage: "closed" }, { ...s, stage: "cancelled" }] }))).toEqual([]);
  });
  it("a job's next step", () => {
    expect(roles({ waiting: [{ key: "k", partyName: "T", shade: "Navy", kg: 10, expectedDate: null }] })).toEqual(["planner"]);
    expect(roles({ jobs: [job("plan", "plan")] })).toEqual(["planner"]);
    expect(roles({ jobs: [job("planned", "labdip", { labDipPending: true }, [], ["The lab dip is not approved yet, so dyeing cannot start."])] })).toEqual(["lab", "manager"]);
    expect(roles({ jobs: [job("check", "report")] })).toEqual(["quality"]);
    expect(roles({ jobs: [job("ready", "deliver")] })).toEqual(["dispatch"]);
  });
  it("goods that are ready reach dispatch while the planner still has a rework to plan", () => {
    expect(roles({ jobs: [job("plan", "rework", {}, ["deliver"])] })).toEqual(["dispatch", "planner"]);
  });
  it("a batch moves from the kitchen to the machine, the dye master and finishing", () => {
    expect(roles({ batches: [batch()] })).toEqual(["kitchen", "machine"]);
    expect(roles({ batches: [batch({ weighed: true })] })).toEqual(["machine"]);
    expect(roles({ batches: [batch({ status: "Running", weighed: true })] })).toEqual(["dyemaster"]);
    expect(roles({ batches: [batch({ status: "Running", drainedAt: "x", consumed: true, weighed: true })] })).toEqual(["finishing"]);
    // A dye lot is checked through its report; a batch without one is checked by itself.
    expect(roles({ batches: [batch({ status: "Done", left: 90 })] })).toEqual([]);
    expect(roles({ batches: [batch({ status: "Done", left: 90, dyeLotId: null })] })).toEqual(["quality"]);
  });
  it("one invoice per customer and one order per supplier", () => {
    const inv = workTasks(facts({ toInvoice: [
      { id: "1", deliveryNo: "DCD-1", customer: "A", partyId: "a", date: "2026-12-20", qty: 10 }, { id: "2", deliveryNo: "DCD-2", customer: "A", partyId: "a", date: "2026-12-21", qty: 5 },
      { id: "3", deliveryNo: "DCD-3", customer: "B", partyId: "b", date: "2026-12-21", qty: 5 }] }));
    expect(inv.map(t => t.act)).toEqual([{ kind: "invoice", deliveryIds: ["1", "2"] }, { kind: "invoice", deliveryIds: ["3"] }]);
    const buy = workTasks(facts({ shortages: [
      { itemId: "salt", name: "Salt", uom: "kg", short: 116.4, batches: ["PB-1"], supplierId: "s", supplier: "Chem" },
      { itemId: "soda", name: "Soda", uom: "kg", short: 3, batches: ["PB-1"], supplierId: "s", supplier: "Chem" }] }));
    expect(buy.map(t => t.act)).toEqual([{ kind: "go", href: "/accounting/new/PurchaseOrder?party=s&items=salt:117,soda:3" }]);
  });
  it("the manager hears of what is late or stopped, and not of a job already delivered", () => {
    expect(roles({ jobs: [job("dyeing", "work", { expectedDate: "2026-12-20" })] })).toEqual(["manager"]);
    expect(roles({ jobs: [job("invoice", "invoice", { expectedDate: "2026-12-20" })] })).toEqual([]);
  });
});

it("puts stopped first, then late, then by date", () => {
  const got = workTasks(facts({ jobs: [
    job("ready", "deliver", { id: "far", dyeLotNo: "far", expectedDate: "2027-02-01" }), job("ready", "deliver", { id: "late", dyeLotNo: "late", expectedDate: "2026-12-01" }),
    job("ready", "deliver", { id: "soon", dyeLotNo: "soon", expectedDate: "2026-12-26" })] })).filter(t => t.role === "dispatch");
  expect(got.map(t => t.state)).toEqual(["late", "soon", "ok"]);
});

it("every task has its own key", () => {
  const got = workTasks(facts({ ordered: [order], jobs: [job("plan", "rework", { labDipPending: true }, ["deliver", "invoice"])], batches: [batch(), batch({ id: "c", plannedStart: null, formula: null, dyeLotId: null })] }));
  expect(new Set(got.map(t => t.key)).size).toBe(got.length);
});

describe("jobs and their menus", () => {
  it("every menu entry and shortcut is a real screen, and every menu entry is one the menu has", () => {
    const sidebar = readFileSync(join(__dirname, "..", "components/sidebar.tsx"), "utf8");
    const page = (href: string) => ["page.tsx", "../[type]/page.tsx", "../../new/[type]/page.tsx"].some(p => existsSync(join(__dirname, "..", "app/(app)", href.split("?")[0], p)));
    for (const r of WORK_ROLES) {
      for (const h of WORK_ROLE_INFO[r].menu) expect(sidebar, `${r}: ${h}`).toContain(`href: "${h}"`);
      for (const s of WORK_ROLE_INFO[r].shortcuts) expect(page(s.href), `${r}: ${s.href}`).toBe(true);
    }
  });
  it("no job, or the manager, sees everything", () => {
    expect(inWorkMenu(null, "/supply-chain/margin")).toBe(true);
    expect(inWorkMenu("manager", "/supply-chain/margin")).toBe(true);
    expect(inWorkMenu("kitchen", "/supply-chain/margin")).toBe(false);
    expect(inWorkMenu("kitchen", "/supply-chain/my-work")).toBe(true);
  });
  it("someone with a job lands on their work", () => {
    expect(editionHome(["customer_stock", "manufacturing"], true)).toBe("/supply-chain/my-work");
    expect(editionHome(["customer_stock", "manufacturing"])).toBe("/supply-chain/dyehouse");
    expect(editionHome(["customer_stock"], true)).toBe("/supply-chain/customer-stock");
  });
  it("knows only its own jobs, short enough for the column", () => {
    expect(isWorkRole("constructor")).toBe(false);
    for (const r of WORK_ROLES) expect(r.length).toBeLessThanOrEqual(16);
  });
  it("is never read by an access check", () => {
    for (const f of ["lib/api.ts", "lib/roles.ts", "lib/roles-server.ts", "middleware.ts"]) expect(readFileSync(join(__dirname, "..", f), "utf8"), f).not.toMatch(/workRole|work_role/);
  });
});

describe("a customer's message", () => {
  const m = { partyId: "p", partyName: "Ali Textiles", orderId: "o", orderRef: "PO-1", count: 1, colour: false, other: true, hours: 2, last: "When is it ready?" };
  const who = (x: object) => workTasks(facts({ messages: [{ ...m, ...x }] })).map(t => `${t.role}:${t.state}`).sort();
  it("goes to the planner, or to the lab when it is about the colour", () => {
    expect(who({})).toEqual(["planner:soon"]);
    expect(who({ colour: true, other: false })).toEqual(["lab:soon"]);
    expect(who({ colour: true })).toEqual(["lab:soon", "planner:soon"]);
  });
  it("reaches the manager after a day without an answer", () => expect(who({ hours: 24 })).toEqual(["manager:late", "planner:late"]));
});

describe("a sample asked for in a hurry, or only to be tested", () => {
  const s = { id: "s", sampleNo: "SMP-1", partyId: "p", partyName: "Ali", shadeId: null, colour: "Navy", answered: 0, sentOn: null, stage: "formula" as const, statedFabric: null, fabric: null, neededBy: "2099-01-01" };
  it("a rush comes forward and says so", () => {
    const [t] = workTasks(facts({ samples: [{ ...s, rush: true }] }));
    expect([t.state, t.detail.startsWith("Rush. ")]).toEqual(["soon", true]);
    expect(workTasks(facts({ samples: [s] }))[0].state).toBe("ok");
  });
  it("slow tests stay on the lab's list beside the colour work", () => {
    const open = { ...s, tests: 1, testsLeft: ["pH"] };
    expect(workTasks(facts({ samples: [open] })).map(t => t.button).sort()).toEqual(["Record a lab dip", "Record the other tests"]);
    expect(workTasks(facts({ samples: [{ ...open, stage: "test" }] })).map(t => t.button)).toEqual(["Record the other tests"]);
    expect(workTasks(facts({ samples: [{ ...open, stage: "test", testsLeft: [] }] })).map(t => t.button)).toEqual(["Choose the fabric"]);
  });
  it("a tested piece asks for its results to be sent", () => expect(workTasks(facts({ samples: [{ ...s, stage: "report" }] }))[0].button).toBe("Send the results"));
});
