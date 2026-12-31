import { describe, expect, it } from "vitest";
import { COMMON_CHEMICALS, MACHINE_TYPES, firstJob, machineNames, namesFrom, setupReady, setupSteps, type SetupFacts } from "@/lib/dyeing/setup";
import { STEPS } from "@/lib/dyeing/routes";
import { jobMayOpen, jobRequestRefusal } from "@/lib/dyeing/job-duties";
import { WORK_ROLES } from "@/lib/dyeing/work-roles";

const none: SetupFacts = { hasAddress: false, hasLogo: false, machines: 0, machinesNoHours: 0, customers: 0, fabrics: 0, ingredients: 0, rates: 0, people: 1, receipts: 0, dyeLots: 0, batches: 0, finished: 0, deliveries: 0, invoiced: 0 };

describe("getting a dye house ready", () => {
  it("a new dye house has nothing done, and only itself on the team", () => {
    expect(setupSteps(none).some(s => s.done)).toBe(false);
    expect(setupReady(none)).toBe(false);
  });
  it("is ready with the four needed things, whatever else is missing", () => {
    expect(setupReady({ ...none, hasAddress: true, machines: 2, customers: 1, fabrics: 1 })).toBe(true);
    expect(setupReady({ ...none, hasAddress: true, machines: 2, customers: 1 })).toBe(false);
  });
  it("counts in words", () => {
    const at = (f: Partial<SetupFacts>, key: string) => setupSteps({ ...none, ...f }).find(s => s.key === key)!.state;
    expect(at({ machines: 1 }, "machines")).toBe("1 machine");
    expect(at({ machines: 3, machinesNoHours: 2 }, "machines")).toBe("3 machines, 2 without working hours");
    expect(at({ people: 4 }, "people")).toBe("4 people");
  });
  it("walks the first job in order", () => {
    expect(firstJob({ ...none, receipts: 1, dyeLots: 1 }).findIndex(j => !j.done)).toBe(2);
  });
  it("names new machines after the ones already there", () => {
    expect(machineNames("Winch", 2, ["winch 1", "Jet 2"])).toEqual(["Winch 2", "Winch 3"]);
  });
  it("offers only steps the routes know, and types that fit the column", () => {
    for (const m of MACHINE_TYPES) { expect(m.type.length).toBeLessThanOrEqual(16); for (const s of m.steps) expect(STEPS as readonly string[]).toContain(s); }
    expect(new Set(COMMON_CHEMICALS).size).toBe(COMMON_CHEMICALS.length);
  });
  it("reads dye names one per line, each once", () => {
    expect(namesFrom("Reactive Red 195\n\n reactive  red 195\nReactive Blue 19 ")).toEqual(["Reactive Red 195", "Reactive Blue 19"]);
  });
  it("is an admin's work: nobody held to a job opens it", () => {
    for (const r of WORK_ROLES.filter(x => x !== "manager" && x !== "accounts")) {
      expect(jobMayOpen([r], "/supply-chain/setup"), r).toBe(false);
    }
    for (const r of WORK_ROLES.filter(x => x !== "manager")) expect(jobRequestRefusal([r], "GET", "/api/customer-stock/setup"), r).toBeTruthy();
  });
});
