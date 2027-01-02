import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { adminOr, DUTIES, dutiesFor, holds, jobMayOpen, jobsOfPreset, jobRequestRefusal, paperRefusal, refusal, type Duty } from "@/lib/dyeing/job-duties";
import { factsFor, workTasks, type WorkFacts } from "@/lib/dyeing/my-work";
import { JOB_MODULES, jobPreset } from "@/lib/dyeing/user-access";
import { withoutCosts } from "@/lib/dyeing/reports";
import { moduleForApi } from "@/lib/modules";
import { MY_WORK_HREF, WORK_ROLES, WORK_ROLE_INFO, type WorkRole } from "@/lib/dyeing/work-roles";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const no = (job: WorkRole, method: string, path: string) => jobRequestRefusal(job, method, path) !== null;
const locked = WORK_ROLES.filter(r => JOB_MODULES[r]);
const WRITES = ["POST", "PUT", "PATCH", "DELETE"];

function routes(dir = "app/api"): string[] {
  return readdirSync(join(process.cwd(), dir), { withFileTypes: true }).flatMap(e => e.isDirectory() ? routes(`${dir}/${e.name}`) : e.name === "route.ts" ? [`${dir}/route.ts`] : []);
}
/** Every request that changes data, with a made-up value for each [part]. */
const changes = routes().flatMap(file => {
  const src = read(file), path = file.replace(/^app/, "").replace(/\/route\.ts$/, "").replace(/\[[^\]]+\]/g, "x1");
  return WRITES.filter(m => new RegExp(`export (async function|const) ${m}\\b`).test(src)).map(m => ({ m, path }));
});

describe("every change in the dye house belongs to somebody", () => {
  it("has a rule for each route of the dyeing, production and stock areas", () => {
    const mine = changes.filter(c => /^\/api\/(customer-stock|production|inventory)(\/|$)/.test(c.path));
    expect(mine.length).toBeGreaterThan(70);
    expect(mine.filter(c => !dutiesFor(c.m, c.path)).map(c => `${c.m} ${c.path}`)).toEqual([]);
  });
  it("keeps the office's changes away from the floor, the lab and the store", () => {
    const shared = changes.filter(c => !moduleForApi(c.path) && !/print\/report/.test(c.path));
    for (const job of ["store", "planner", "lab", "kitchen", "machine", "dyemaster", "finishing", "quality", "dispatch"] as const) {
      expect(shared.filter(c => !no(job, c.m, c.path)).map(c => `${job} ${c.m} ${c.path}`)).toEqual([]);
    }
  });
  it("fails closed", () => {
    expect(no("lab", "POST", "/api/production/something-new")).toBe(true);
    expect(jobRequestRefusal("lab", "GET", null)).not.toBeNull();
    expect(jobRequestRefusal("lab", null, "/api/customer-stock/samples/x1/tests")).toBeNull();   // a missing method counts as a write
  });
});

describe("each job does its own work and not the next person's", () => {
  const S = "/api/customer-stock", P = "/api/production";
  const own: [WorkRole, string, string][] = [
    ["store", "POST", S], ["store", "POST", `${S}/rework`], ["store", "POST", "/api/inventory/adjustments"], ["store", "POST", "/api/inventory/receiving"],
    ["planner", "POST", `${S}/orders`], ["planner", "POST", `${S}/dye-lots`], ["planner", "POST", `${S}/dye-lots/x/batches`], ["planner", "POST", `${P}/schedule`],
    ["lab", "POST", `${S}/samples/x/tests`], ["lab", "PATCH", `${S}/lab-dips/x`], ["lab", "PATCH", `${S}/colour-approvals/x`], ["lab", "POST", `${P}/formulas`], ["lab", "POST", `${S}/chemical-sets`], ["lab", "PUT", `${S}/lab-strengths`],
    ["buyer", "POST", "/api/trade-documents/purchase-orders"], ["kitchen", "PUT", `${P}/batches/x/ingredients`], ["machine", "PATCH", `${P}/batches/x`],
    ["dyemaster", "POST", `${P}/batches/x/finishing`], ["finishing", "POST", `${P}/batches/x/finishing`], ["quality", "POST", `${S}/testing-reports`],
    ["quality", "POST", `${P}/batches/x/checks`], ["dispatch", "POST", `${S}/deliveries`], ["accounts", "POST", `${S}/deliveries/invoice`],
  ];
  it("may do its own", () => { for (const [j, m, p] of own) expect(jobRequestRefusal(j, m, p), `${j} ${m} ${p}`).toBeNull(); });
  it("may not do another's", () => {
    // The lab user of the report: none of the store's, planner's, floor's, dispatch's or accounts' work.
    for (const [j, m, p] of own.filter(([j]) => j !== "lab")) if (!["PATCH /api/production/batches/x"].includes(`${m} ${p}`)) expect(no("lab", m, p), `lab ${m} ${p} (${j})`).toBe(true);
    for (const [, m, p] of own.filter(([j]) => j === "lab")) expect(no("store", m, p), `store ${m} ${p}`).toBe(true);
    expect(no("dispatch", "POST", `${S}/deliveries/invoice`)).toBe(true);
    expect(no("accounts", "POST", `${S}/deliveries`)).toBe(true);
  });
  it("shows money only to whoever keeps the books", () => {
    for (const job of locked.filter(j => j !== "accounts")) for (const p of [`${S}/rates`, `${S}/claims`, `${P}/batches/x/service-cost`, `${P}/margin`, "/api/invoices", "/api/communications", "/api/search", "/api/customers/x/transactions"]) {
      expect(no(job, "GET", p), `${job} ${p}`).toBe(true);
    }
    expect(jobRequestRefusal("accounts", "GET", "/api/invoices")).toBeNull();
    expect(withoutCosts({ machines: [{ label: "A", outQty: 5, costPerUnit: 2 }], reworkCost: { total: 9 } })).toEqual({ machines: [{ label: "A", outQty: 5, costPerUnit: null }], reworkCost: null });
  });
  it("says whose work it is", () => {
    expect(refusal("lab", "receive")).toBe("Your job (Lab) does not receive customers' goods. This is for: Store keeper.");
  });
  it("does not narrow an admin, a manager or a hand-made role", () => {
    expect(jobRequestRefusal(null, "POST", S)).toBeNull();
    for (const d of Object.keys(DUTIES) as Duty[]) expect(holds(null, d)).toBe(true);
    expect(jobsOfPreset(jobPreset("lab"))).toEqual(["lab"]);
    for (const p of [null, "", "lab"]) expect(jobsOfPreset(p)).toBeNull();
  });
  it("gives every duty that is not set-up to a job", () => {
    for (const [d, x] of Object.entries(DUTIES)) if (d !== "setup") expect(x.jobs.length, d).toBeGreaterThan(0);
  });
});

const flow = (stage: string, action: string, stops: string[] = []) => ({ stage, stops, steps: [], also: [], next: { action, label: action, detail: "" } });
const base = { partyId: "p", partyName: "C", shade: "Navy", kg: 10, expectedDate: "2026-01-01", toInvoice: [] };
const batch = { batchNo: "B", dyeLotId: null, drainedAt: null, machine: "M", plannedQty: 5, plannedStart: null, ownerName: "C", formula: "F1", weighed: false, quality: "None", left: 5, consumed: false };
const facts = {
  today: "2026-01-05",
  jobs: [{ ...base, id: "j1", dyeLotNo: "L1", labDipPending: true, flow: flow("plan", "plan") }, { ...base, id: "j2", dyeLotNo: "L2", labDipPending: false, flow: flow("ready", "deliver") }, { ...base, id: "j3", dyeLotNo: "L3", labDipPending: false, flow: flow("check", "report", ["held"]) }],
  ordered: [{ id: "o1", orderId: "o", orderNo: "1", customerRef: null, partyId: "p", partyName: "C", shadeId: "s", shade: "Navy", toCome: 5, expectedDate: null, labDip: "pending" }],
  waiting: [{ key: "g", partyName: "C", shade: "Navy", kg: 5, expectedDate: null, lab: { need: "looks_different", lotId: "l", itemId: "i", itemName: "F", partyId: "p", shadeId: "s", note: null } }],
  batches: [{ ...batch, id: "b1", status: "Planned" }, { ...batch, id: "b2", status: "Running", dyeLotId: "d" }, { ...batch, id: "b3", status: "Running", dyeLotId: "d", drainedAt: "x" }, { ...batch, id: "b4", status: "Done" }],
  samples: ["test", "formula", "send", "answer"].map((stage, i) => ({ id: `s${i}`, sampleNo: `S${i}`, partyId: "q", partyName: "C", shadeId: null, colour: "Red", answered: 0, sentOn: "2025-12-01", stage, statedFabric: null, fabric: null, neededBy: null })),
  shortages: [{ itemId: "i", name: "Dye", uom: "kg", short: 1, batches: ["B"], supplierId: "v", supplier: "V" }],
  expiring: [{ lotId: "l", name: "Dye", lotNo: "1", risk: "soon", expiryDate: "2026-01-09" }],
  overDays: [{ machine: "M", day: "2026-01-06" }], runningLong: [{ id: "b", batchNo: "B", machine: "M", hours: 9, expected: 5 }],
  toInvoice: [{ id: "d", deliveryNo: "D", customer: "C", partyId: "p", date: "2026-01-01", qty: 5 }],
  messages: [{ partyId: "p", partyName: "C", orderId: null, orderRef: null, count: 2, colour: true, other: true, hours: 30, last: "Hello" }], readyLoose: [{ key: "k", customer: "C", batchNo: "B", item: "F", qty: 5 }],
} as unknown as WorkFacts;

describe("My Work", () => {
  it("sends a job only what its own list is made from, and the list is unchanged", () => {
    for (const job of WORK_ROLES) {
      const all = workTasks(facts).filter(t => t.role === job).map(t => t.key), trimmed = workTasks(factsFor(facts, job));
      expect(all.length, job).toBeGreaterThan(0);
      expect(trimmed.filter(t => t.role === job).map(t => t.key), job).toEqual(all);
    }
    expect(factsFor(facts, "lab").toInvoice).toEqual([]);
    expect(factsFor(facts, "store").jobs).toEqual([]);
  });
  it("never sends anyone to a screen that is closed to them", () => {
    for (const t of workTasks(facts)) if (t.act.kind === "go" && locked.includes(t.role)) expect(jobMayOpen(t.role, t.act.href), `${t.role}: ${t.act.href}`).toBe(true);
  });
  it("shows no other job's tab to someone held to one job", () => {
    const src = read("components/my-work.tsx");
    expect(src).toContain("const picked = chosen && (!locked || locked.includes(chosen)) ? chosen : null;");
    expect(src).toContain("const everyList = !locked &&");
    expect(src).toContain("everyList ? WORK_ROLES : own.length > 1 ? own : NO_JOBS");
    expect(read("app/api/customer-stock/my-work/route.ts")).toContain("factsFor(all.facts, job)");
  });
});

describe("screens", () => {
  it("opens a job's own menu, shortcuts and work list", () => {
    for (const job of locked) for (const href of [MY_WORK_HREF, ...WORK_ROLE_INFO[job].menu, ...WORK_ROLE_INFO[job].shortcuts.map(s => s.href)]) expect(jobMayOpen(job, href), `${job} ${href}`).toBe(true);
  });
  it("closes the others", () => {
    for (const p of ["/supply-chain/jobs", "/supply-chain/dyehouse", "/supply-chain/schedule", "/supply-chain/customer-deliveries", "/supply-chain/users", "/supply-chain", "/customers", "/settings", "/accounting/new/PurchaseOrder"]) expect(jobMayOpen("lab", p), p).toBe(false);
    expect(jobMayOpen("lab", "/supply-chain/dye-lots/123")).toBe(true);
    expect(jobMayOpen(null, "/supply-chain/jobs")).toBe(true);
  });
});

describe("the server decides", () => {
  const api = read("lib/api.ts");
  it("asks the rules for every request, with the address the server stamped", () => {
    expect(api).toContain("jobRequestRefusal(job, method, appPath)");
    expect(api).toContain("job = custom?.job ?? null");
  });
  it("takes the job from the role held, never from the job that tidies the menu", () => {
    for (const f of ["lib/api.ts", "lib/roles-server.ts", "lib/dyeing/job-duties.ts"]) expect(read(f), f).not.toMatch(/\.workRole|work_role/);
    expect(read("lib/roles-server.ts")).toContain("job: jobsOfPreset(r.preset)");
  });
  it("splits the routes that hold two jobs' actions", () => {
    for (const f of ["production/batches/[id]", "production/batches/[id]/finishing", "customer-stock/dye-lots/[id]", "customer-stock/orders/[id]"]) {
      const src = read(`app/api/${f}/route.ts`);
      expect(src, f).toMatch(/refusal\(job, /);
      expect(src, f).toContain("if (notTheirs) return bad(notTheirs, 403);");
    }
  });
});

describe("shared parts of the app", () => {
  it("are closed to a job unless it needs them", () => {
    for (const p of ["/api/mobile/receivables/invoices", "/api/qbo/sync", "/api/audit-events", "/api/billing/invoices", "/api/some/new/route"]) {
      expect(jobRequestRefusal("lab", "GET", p)).toBeTruthy();
      expect(jobRequestRefusal(null, "GET", p)).toBeNull();
    }
    expect(jobRequestRefusal("lab", "GET", "/api/customers")).toBeNull();
    expect(jobRequestRefusal("store", "GET", "/api/parties/suppliers")).toBeNull();
  });
  it("refuse an encoded address", () => expect(jobRequestRefusal("store", "GET", "/api/customer-stock/r%61tes")).toBeTruthy());
  it("give a buyer an order's papers, never an invoice's", () => {
    expect(paperRefusal("buyer", true)).toBeNull();
    expect(paperRefusal("buyer", false)).toBeTruthy();
    expect(paperRefusal("accounts", false)).toBeNull();
  });
  it("let the buyer do an admin's work only where it is buying", () => {
    expect(adminOr("company_user", "buyer", "buy")).toBe(true);
    expect(adminOr("company_user", "buyer", "bill")).toBe(false);
    expect(adminOr("company_user", null, "buy")).toBe(false);
    expect(adminOr("company_admin", null, "buy")).toBe(true);
  });
});

describe("one person with several jobs", () => {
  const requests = [...changes.map(c => [c.m, c.path] as const), ...["/api/invoices", "/api/customer-stock/rates", "/api/customer-stock", "/api/parties/suppliers", "/api/accounting/tax-rates", "/api/search"].map(p => ["GET", p] as const)];
  it("may do exactly what any one of them may do, for every pair of jobs", () => {
    const wrong: string[] = [];
    for (const a of locked) for (const b of locked) if (a < b) for (const [m, p] of requests) {
      if ((jobRequestRefusal([a, b], m, p) === null) !== (!no(a, m, p) || !no(b, m, p))) wrong.push(`${a}+${b} ${m} ${p}`);
    }
    expect(wrong).toEqual([]);
  });
  it("opens the screens and the list of each job, and no others", () => {
    for (const p of ["/supply-chain/customer-stock", "/supply-chain/reorder"]) expect(jobMayOpen(["store", "buyer"], p), p).toBe(true);
    expect(jobMayOpen(["store", "buyer"], "/supply-chain/customer-deliveries")).toBe(false);
    const f = factsFor(facts, ["store", "buyer"]), keys = (r: WorkRole) => workTasks(f).filter(t => t.role === r).length;
    expect([keys("store") > 0, keys("buyer") > 0, f.toInvoice.length]).toEqual([true, true, 0]);
  });
  it("names both jobs when it refuses", () => {
    expect(refusal(["store", "buyer"], "deliver")).toBe("Your jobs (Store keeper, Buyer) do not deliver goods. This is for: Dispatch.");
  });
  it("fails closed when the role names no job that exists", () => {
    for (const p of ["dyehouse:", "dyehouse:boss"]) expect(jobsOfPreset(p)).toEqual([]);
    expect(jobRequestRefusal([], "GET", "/api/customer-stock")).toBeNull();   // reading its own area, as any dye house job may
    expect(jobRequestRefusal([], "POST", "/api/customer-stock")).toBeTruthy();
    expect(jobRequestRefusal([], "GET", "/api/invoices")).toBeTruthy();
    expect(jobMayOpen([], "/supply-chain/jobs")).toBe(false);
    expect(adminOr("company_user", [], "buy")).toBe(false);
  });
});

describe("a list that is one job's screen", () => {
  const own: [string, WorkRole[]][] = [
    ["/api/customer-stock/deliveries", ["dispatch", "accounts"]], ["/api/customer-stock/deliveries/available", ["dispatch", "accounts"]], ["/api/customer-stock/statement", ["dispatch", "accounts"]], ["/api/customer-stock/wip", ["dispatch", "accounts"]],
    ["/api/customer-stock/on-time", ["planner", "dispatch"]], ["/api/customer-stock/test-limits", ["quality"]], ["/api/production/load-reports", ["quality"]], ["/api/production/batches/loss", ["planner", "dyemaster", "quality"]],
    ["/api/production/dyehouse", []], ["/api/customer-stock/setup", []], ["/api/customer-stock/colour-memory", ["lab"]], ["/api/production/late", ["planner"]],
  ];
  it("cannot be read by any other job, and can by its own", () => {
    for (const [p, by] of own) for (const j of locked) expect([p, j, no(j, "GET", p)]).toEqual([p, j, !by.includes(j)]);
  });
  it("leaves the lists several jobs work from open to all of them", () => {
    for (const p of ["/api/customer-stock/dye-lots", "/api/customer-stock/orders", "/api/production/batches", "/api/customer-stock/my-work"]) for (const j of locked) expect([p, j, no(j, "GET", p)]).toEqual([p, j, false]);
  });
});
