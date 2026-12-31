import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHANGES, CHANGE_KINDS, CHANGE_REQUEST, changeTool, describeChange, isPreparedRoute, moveBatch, orderChemicals, pick, planBatches, recordCheck, saveJob, type WorldBatch, type WorldLot, type WorldMachine } from "@/lib/pax/dyeing/changes";
import { changeRefusal } from "@/lib/pax/dyeing/changes-server";
import { datasetRefusal } from "@/lib/pax/dyeing/run-server";
import { buildReport } from "@/lib/pax/dyeing/engine";
import { DATASETS } from "@/lib/pax/dyeing/catalog";
import { orchestratorRules } from "@/lib/pax/dyeing/agents";
import { describeRequest, describeResult } from "@/lib/pax/plain-request";
import { checkProposal, recheckStored } from "@/lib/pax/policy";
import { pendingDuplicate, proposalKey } from "@/lib/pax/duplicates";
import { collectIds } from "@/lib/pax/names";
import { paxToolDefs, runPaxTool, type PaxToolEnv } from "@/lib/pax/tools";
import { DUTIES, dutiesFor } from "@/lib/dyeing/job-duties";
import { WORK_ROLES } from "@/lib/dyeing/work-roles";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, today = "2027-01-20";
const m = (n: number, name: string, p: Partial<WorldMachine> = {}): WorldMachine => ({ id: id(n), name, active: true, dyes: true, uom: "kg", maxLoad: 500, minLoad: null, depths: null, down: false, ...p });
const machines = [m(1, "Winch 1"), m(2, "Winch 2", { maxLoad: 200 }), m(3, "Jet 3", { depths: ["light"], down: true }), m(4, "Old Winch", { active: false }), m(5, "Metre jet", { uom: "m" })];
const b = (n: number, no: string, p: Partial<WorldBatch> = {}): WorldBatch => ({ id: id(n), no, lot: "DL-1", status: "Planned", day: "2027-01-21", machineId: id(1), qty: 300, depth: "dark", ...p });
const batches = [b(10, "PB-0010"), b(11, "PB-0011", { lot: "DL-2" }), b(12, "PB-0012", { lot: "DL-2", status: "Running" }), b(13, "PB-0100", { lot: "DL-3", status: "Done" })];
const w = { batches, machines, today };
const err = (o: { ok: boolean; error?: string }) => (o.ok ? "" : o.error);
const only = (o: ReturnType<typeof moveBatch>) => { if (o.ok === false) throw new Error(o.error); expect(o.changes).toHaveLength(1); return o.changes[0]; };

describe("a name becomes one record, or a question", () => {
  const pickNo = (x: string) => pick(batches, x, y => y.no, "batches");
  it("takes the whole name before part of it", () => { const r = pick([{ n: "Winch 1" }, { n: "Winch 10" }], "winch 1", x => x.n, "machines"); expect(r.ok && r.row.n).toBe("Winch 1"); });
  it("asks when two fit, and says so when none does", () => { expect(err(pickNo("PB-001") as any)).toMatch(/fits 3 batches: PB-0010, PB-0011, PB-0012\. Which one\?/); expect(err(pickNo("PB-9") as any)).toMatch(/There is no batch called "PB-9"/); });
  it("finds a batch by its dye lot when only one fits", () => { expect(only(moveBatch({ change: "move_batch", batch: "DL-1", day: "2027-01-22" }, w)).body.moves[0].id).toBe(id(10)); expect(err(moveBatch({ change: "move_batch", batch: "DL-2", day: "2027-01-22" }, w))).toMatch(/has 2 batches/); });
});

describe("moving a batch", () => {
  it("sends exactly the move, with where the batch was", () => {
    const c = only(moveBatch({ change: "move_batch", batch: "PB-0010", machine: "winch 1", day: "2027-01-22" }, w));
    expect([c.path, c.body]).toEqual(["/api/production/schedule", { moves: [{ id: id(10), day: "2027-01-22", workCentreId: id(1), was: { day: "2027-01-21", workCentreId: id(1) } }] }]);
    expect(c.summary).toBe("Move PB-0010 (dye lot DL-1), 300 kg, from Winch 1 on Thu 21 Jan to Winch 1 on Fri 22 Jan.");
  });
  it("keeps the day when only the machine changes, and warns of what the screen would let through", () => { const c = only(moveBatch({ change: "move_batch", batch: "PB-0010", machine: "Jet 3" }, w)); expect(c.body.moves[0].day).toBe("2027-01-21"); expect(c.notes.join(" ")).toMatch(/stopped now.*kept for light/); });
  it("refuses in words what cannot be done", () => {
    const go = (p: object) => err(moveBatch({ change: "move_batch", batch: "PB-0010", ...p } as any, w));
    expect(go({})).toMatch(/which day or which machine/); expect(go({ batch: "PB-0012", day: "2027-01-22" })).toMatch(/running and can no longer be moved/); expect(go({ machine: "Winch 2" })).toMatch(/300 kg, more than Winch 2 takes/);
    expect(go({ machine: "Metre jet" })).toMatch(/measured in m/); expect(go({ machine: "Old Winch" })).toMatch(/There is no machine/); expect(go({ day: "2027-01-19" })).toMatch(/has passed/); expect(go({ day: "2027-01-21" })).toMatch(/already planned there/);
  });
  it("the route does nothing when somebody has moved it since", () => expect(readFileSync(join(process.cwd(), "lib/dyeing/schedule-server.ts"), "utf8")).toMatch(/m\.was\.day \?\? null\) !== b\.plannedStart[\s\S]{0,160}moved by somebody since/));
});

describe("saving a job, planning, checking", () => {
  const jobs = [{ key: "lot:1", name: "DL-1", due: "2027-01-22", ready: "2027-01-24", fixes: [{ text: "Dye PB-0010 today on Winch 2.", saves: true, ready: "2027-01-22", moves: [{ id: id(10), day: today, workCentreId: id(2) }] }] }, { key: "lot:2", name: "DL-2", due: "2027-01-22", ready: null, fixes: [{ text: "Check it today.", saves: false, ready: null, moves: [] }] }];
  it("a long suggestion is cut, never refused", () => { const long = only(saveJob({ change: "save_job", job: "dl-1" }, { jobs: [{ ...jobs[0], fixes: [{ ...jobs[0].fixes[0], text: "Dye it. ".repeat(60) }] }], today, tz: 0 })); expect(long.summary.length).toBe(300); });
  it("makes the forecast's own move, and says what helps when no move does", () => { expect(only(saveJob({ change: "save_job", job: "dl-1" }, { jobs, today, tz: -300 })).body).toEqual({ key: "lot:1", moves: jobs[0].fixes[0].moves, today, tz: -300 }); expect(err(saveJob({ change: "save_job", job: "DL-2" }, { jobs, today, tz: 0 }))).toMatch(/What helps: Check it today/); });
  const lot: WorldLot = { id: id(50), no: "DL-5", labDipPending: true, due: "2027-01-21", formula: null, lines: [{ key: id(60), label: "Jersey", kg: 700, rolls: 28 }], days: [{ machineId: id(1), day: "2027-01-20", booked: 12, available: 16, cycle: 8 }, { machineId: id(1), day: "2027-01-22", booked: 8, available: 16, cycle: 8 }, { machineId: id(1), day: "2027-01-23", booked: 0, available: 16, cycle: 8 }] };
  it("splits by the machine's largest batch, whole rolls, each on the first day with room", () => {
    const c = only(planBatches({ change: "plan_batches", dyeLot: "DL-5", machine: "Winch 1" }, { lot, machines, today })), bs = c.body.batches as any[];
    expect(bs.map(x => [x.plannedStart, x.shares[0].rolls, x.shares[0].kg])).toEqual([["2027-01-22", 14, 350], ["2027-01-23", 14, 350]]);
    expect(c.notes.join(" ")).toMatch(/No approved formula.*lab dip is not approved.*after its date/);
  });
  it("asks for the machine, and never plans on one that does not dye", () => { expect(err(planBatches({ change: "plan_batches", dyeLot: "DL-5" }, { lot, machines, today }))).toMatch(/Which machine\?/); expect(err(planBatches({ change: "plan_batches", dyeLot: "DL-5", machine: "Table" }, { lot, machines: [...machines, m(9, "Table", { dyes: false })], today }))).toMatch(/There is no dyeing machine/); });
  it("records a check only on a batch that has started, and never a testing report", () => {
    const c = only(recordCheck({ change: "record_check", batch: "PB-0100", check: "Shade", result: "Fail", value: "dE 1.9" }, { batches, reportCheck: "Testing report" }));
    expect([c.path, c.body]).toEqual([`/api/production/batches/${id(13)}/checks`, { name: "Shade", result: "Fail", value: "dE 1.9" }]);
    expect(err(recordCheck({ change: "record_check", batch: "PB-0010", check: "Shade", result: "Pass" }, { batches, reportCheck: "Testing report" }))).toMatch(/There is no batch/);
    expect(err(recordCheck({ change: "record_check", batch: "PB-0100", check: "testing  report", result: "Pass" }, { batches, reportCheck: "Testing report" }))).toMatch(/dye lot's own page/);
  });
});

describe("ordering", () => {
  const line = (n: number, item: string, priced = true) => ({ itemId: id(n), item, text: `25 kg ${item}`, line: priced ? { itemId: id(n), qty: 25, unitsPerOrderUnit: 1, rate: 4, amount: 100 } : null });
  const orders = [{ supplierId: id(70), supplier: "ColorChem", refused: null, lines: [line(71, "Navy"), line(72, "Salt", false)] }, { supplierId: id(73), supplier: "Dystar", refused: "it is paid in EUR", lines: [line(74, "Acid")] }, { supplierId: null, supplier: "No supplier linked", refused: null, lines: [line(75, "Soda")] }];
  it("one card per supplier, and everything left out is named", () => {
    const o = orderChemicals({ change: "order_chemicals" }, { orders, today });
    expect(o.ok && [o.changes.length, (o.changes[0].body.lines as any[]).length, o.left.join(" ")]).toEqual([1, 1, "Salt: ColorChem has no price on record for it. Acid: it is paid in EUR. Soda: no supplier is linked to it."]);
  });
  it("only what was named", () => { const o = orderChemicals({ change: "order_chemicals", items: ["navy"] }, { orders, today }); expect(o.ok && [o.changes[0].summary, o.left]).toEqual(["Order from ColorChem: 25 kg Navy.", []]); expect(err(orderChemicals({ change: "order_chemicals", items: ["Teal"] }, { orders, today }))).toMatch(/There is no item to reorder|no items? to reorder/); });
  it("the same order twice is one order, whatever the sequence of its lines", () => {
    const po = (lines: object[]) => proposalKey("POST", "/api/trade-documents/purchase-orders", { partyId: id(70), issueDate: today, lines }), a = { itemId: id(71), qty: 2, unitsPerOrderUnit: 25 }, c = { itemId: id(72), qty: 5 };
    expect(po([a, c])).toBe(po([c, { itemId: id(71), qty: 50 }])); expect(po([a])).not.toBe(po([a, c])); expect(po([{ accountId: "x" }])).toBeNull();
    const check = proposalKey("POST", `/api/production/batches/${id(13)}/checks`, { name: "Shade", result: "Fail" }); expect(pendingDuplicate(check, [check])).toMatch(/already waiting/);
  });
});

describe("what may be prepared, and by whom", () => {
  it("only the changes on the list, and nothing the model adds to them", () => {
    for (const bad of [{ change: "delete_batch", batch: "PB-1" }, { change: "move_batch", batch: "PB-1", orgId: "x" }, { change: "record_check", batch: "PB-1", check: "Shade", result: "OK" }, { change: "move_batch", batch: "PB-1", day: "2027-02-30" }]) expect(CHANGE_REQUEST.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(changeTool.function.parameters.properties.change.enum).toEqual([...CHANGE_KINDS]);
  });
  const modules = ["customer_stock", "manufacturing", "pax_console"], sample = { move_batch: "/api/production/schedule", save_job: "/api/production/late", plan_batches: `/api/customer-stock/dye-lots/${id(1)}/batches`, record_check: `/api/production/batches/${id(1)}/checks`, order_chemicals: "/api/trade-documents/purchase-orders" };
  it("each goes to one route, passes the walls every change passes, and asks the duty that route asks", () => {
    for (const k of CHANGE_KINDS) { expect(isPreparedRoute("POST", sample[k]), k).toBe(true); expect(recheckStored({ method: "POST", path: sample[k], query: null, body: { a: 1 }, summary: "x" }).ok, k).toBe(true); expect(dutiesFor("POST", sample[k]), k).toEqual([CHANGES[k].duty]); }
    for (const p of ["/api/production/batches", `/api/production/batches/${id(1)}`, "/api/production/work-centres", "/api/customer-stock/deliveries", `/api/customer-stock/dye-lots/${id(1)}`, "/api/production/late/message", "/api/production/schedule/x"]) expect(isPreparedRoute("POST", p), p).toBe(false);
    expect(isPreparedRoute("DELETE", sample.record_check)).toBe(false);
  });
  it("a job may prepare exactly what it may do on the screens", () => {
    for (const j of WORK_ROLES) for (const k of CHANGE_KINDS) expect(changeRefusal(k, { role: "company_user", job: [j], custom: null }, modules) === null, `${j} ${k}`).toBe((DUTIES[CHANGES[k].duty].jobs as readonly string[]).includes(j));
    const all = (role: string, job: any = null, custom: any = null, mods: string[] = modules) => CHANGE_KINDS.filter(k => changeRefusal(k, { role, job, custom }, mods) === null);
    expect(all("company_admin")).toEqual([...CHANGE_KINDS]); expect(all("company_user")).toEqual(CHANGE_KINDS.filter(k => k !== "order_chemicals")); expect(all("rep")).toEqual([]); expect(all("employee")).toEqual([]); expect(all("company_admin", null, null, ["accounting"])).toEqual([]);
    expect(all("company_user", null, { id: "x", name: "Viewer", modules: { customer_stock: "view", manufacturing: "view", pax_console: "edit" } })).toEqual([]); expect(all("company_user", [])).toEqual([]);
  });
  it("a rescue needs both modules to edit, as Dates at Risk does", () => { const half = { id: "x", name: "Half", modules: { customer_stock: "view", manufacturing: "edit" } } as any; expect(CHANGE_KINDS.filter(k => changeRefusal(k, { role: "company_user", job: null, custom: half }, modules) === null)).toEqual(["move_batch", "record_check"]); });
  it("amounts in a formula are never added up", () => {
    const facts = [["Navy", 2.2], ["Red", 1.1]].map(([item, amount]) => ({ ref: "F-1", href: null, day: null, uom: "% of weight", dims: { formula: "F-1", item: String(item) }, n: { amount: Number(amount) } })), make = (groupBy?: string[]) => buildReport({ request: { dataset: "recipes", groupBy } as any, facts, from: null, to: null, canSeeCost: true, currency: null, refreshedAt: "" });
    expect([make().totals, make().rows.map(x => x.cells.at(-1)), make(["formula"]).rows[0].cells.at(-1), make(["item"]).rows.length]).toEqual([[], [2.2, 1.1], null, 2]);
  });
  it("margin is an admin's alone, as on its screen; costs are for whoever may bill", () => {
    const see = (d: any, role: string, job: any = null) => datasetRefusal(d, { role, job, custom: null }, modules) === null;
    expect([see("margin", "company_admin"), see("margin", "company_user"), see("margin", "company_user", ["accounts"])]).toEqual([true, false, false]);
    expect(WORK_ROLES.filter(j => see("job_cost", "company_user", [j]))).toEqual(["accounts"]); expect(WORK_ROLES.filter(j => see("ready", "company_user", [j]))).toEqual(["accounts", "dispatch"].sort((a, c) => WORK_ROLES.indexOf(a as any) - WORK_ROLES.indexOf(c as any)));
    expect(DATASETS.margin.adminOnly && readFileSync(join(process.cwd(), "app/api/production/margin/route.ts"), "utf8").includes("isAdminRole(role)")).toBe(true);
  });
});

describe("in the conversation", () => {
  const prepared = only(moveBatch({ change: "move_batch", batch: "PB-0010", day: "2027-01-22" }, w));
  const env = (p: Partial<PaxToolEnv> = {}) => { const seen: any[] = []; return { seen, env: { canPropose: true, askDyeing: async () => ({ ok: true, text: "" }), prepareDyeing: async () => ({ ok: true as const, changes: [prepared], left: [] }), propose: async (x: any) => { seen.push(x); return { ok: true, text: "" }; }, ...p } as PaxToolEnv }; };
  const run = (e: PaxToolEnv, name = "prepare_dyeing_change", args: object = { change: "move_batch" }) => runPaxTool({} as any, name, JSON.stringify(args), e);
  it("becomes a card that has not run, worded by code", async () => { const { seen, env: e } = env(), out = await run(e); expect(seen).toMatchObject([{ method: "POST", path: "/api/production/schedule", summary: prepared.summary, kind: "app", sends: false }]); expect(out.text).toMatch(/NOTHING HAS CHANGED YET/); });
  it("is not there when changes are switched off", async () => { for (const p of [{ canPropose: false }, { prepareDyeing: undefined }]) { const { seen, env: e } = env(p); expect((await run(e)).ok).toBe(false); expect(seen).toEqual([]); expect(paxToolDefs(e).some(t => t.function.name === "prepare_dyeing_change")).toBe(false); } });
  it("a model's own request to the same route is still refused", async () => { const { seen, env: e } = env(), out = await run(e, "api_write", { method: "POST", path: "/api/production/schedule", body: prepared.body, summary: "Move it" }); expect([out.ok, seen.length]).toEqual([false, 0]); expect(out.text).toMatch(/only with prepare_dyeing_change/); });
  it("passes a question or refusal on in its own words", async () => expect((await run(env({ prepareDyeing: async () => ({ ok: false as const, error: "Which machine?" }) }).env)).text).toMatch(/in these words: Which machine\?/));
  it("the instructions offer changes only where they are possible", () => { expect(orchestratorRules(false).join()).toMatch(/Nothing in the dye house can be changed/); expect(orchestratorRules(true).join()).toMatch(/prepare_dyeing_change/); expect(orchestratorRules(true).join()).not.toMatch(/Nothing in the dye house can be changed/); });
});

describe("the card says what will run", () => {
  const names = { [id(10)]: "PB-0010 (dye lot DL-1)", [id(1)]: "Winch 1", [id(2)]: "Winch 2", [id(13)]: "PB-0100" };
  it("names the batch, where it is and where it goes", () => expect(describeRequest({ method: "POST", path: "/api/production/schedule", body: { moves: [{ id: id(10), day: "2027-01-22", workCentreId: id(2), was: { day: "2027-01-21", workCentreId: id(1) } }] } }, names).tables[0].rows).toEqual([["PB-0010 (dye lot DL-1)", "Thu 21 Jan, Winch 1", "Fri 22 Jan", "Winch 2"]]));
  it("names the batch a check is for, which only the address says", () => { const path = `/api/production/batches/${id(13)}/checks`; expect(describeRequest({ method: "POST", path, body: { name: "Shade", result: "Hold" } }, names).fields[0]).toEqual({ label: "Batch", value: "PB-0100" }); expect([...collectIds([path, {}])]).toEqual([id(13)]); });
  it("a record it cannot name is said so, never left as it was", () => expect(describeChange("POST", "/api/production/late", { moves: [{ id: id(99), day: today, workCentreId: id(1) }] }, names)!.tables[0].rows[0][0]).toBe("Not found"));
  const line = { itemId: id(71), accountId: null, description: "Navy", qty: 2, rate: 10000, amount: 20000, taxRateId: null, orderUom: "drum", unitsPerOrderUnit: 25 }, po = { partyType: "Vendor", partyId: id(70), partyLabel: "ColorChem", issueDate: today, memo: "From Reorder", lines: [line] };
  const orderCard = (body: object) => describeChange("POST", "/api/trade-documents/purchase-orders", body, { ...names, [id(70)]: "ColorChem", [id(71)]: "Navy" });
  it("an order from Reorder shows what it becomes in stock", () => expect(orderCard(po)!.tables[0].rows).toEqual([["Navy", "2 drum", "50", "10000", "20000"]]));
  it("an order that says anything more gets the card that shows every field", () => {
    for (const more of [{ currency: "USD" }, { partyLabel: "Somebody else" }, { memo: "Urgent" }, { shipToLocationId: id(5) }, { lines: [{ ...line, accountId: id(6) }] }, { lines: [{ ...line, description: "Gold" }] }, { lines: [{ ...line, classId: id(7) }] }]) expect(orderCard({ ...po, ...more }), JSON.stringify(more)).toBeNull();
    expect(JSON.stringify(describeRequest({ method: "POST", path: "/api/trade-documents/purchase-orders", body: { ...po, currency: "USD" } }, {}))).toContain("USD");
  });
  it("what the app says after applying is passed on", () => expect(describeResult("applied", 'HTTP 200\n{"batches":[],"notes":["PB-1: the formula could not be added"]}')).toBe("PB-1: the formula could not be added"));
  it("leaves every other change as it was", () => expect(describeChange("POST", "/api/parties/customers", { name: "A" }, {})).toBeNull());
  it("a preparing route writes nothing", () => { for (const p of ["lib/pax/dyeing/changes.ts", "lib/pax/dyeing/changes-server.ts", "lib/pax/dyeing/facts-more-server.ts", "lib/pax/dyeing/ingredients-server.ts", "lib/pax/dyeing/tags-server.ts", "app/api/pax-console/dyeing/prepare/route.ts"]) expect(readFileSync(join(process.cwd(), p), "utf8"), p).not.toMatch(/db\.(insert|update|delete|batch)|moveBatches\(|applyFix\(|addCheck\(|planDyeBatches\(|createTradeDoc\(/); });
  it("checkProposal still has the last word on size", () => expect(checkProposal({ method: "POST", path: "/api/production/schedule", body: { moves: Array(101).fill({}) }, summary: "x" }).ok).toBe(false));
});
