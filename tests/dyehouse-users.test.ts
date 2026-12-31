import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { moduleForPage } from "@/lib/modules";
import { SUITE_MODULES } from "@/lib/org-product";
import { canInvoiceWork, parseRoleInput, roleAllows } from "@/lib/roles";
import { MY_WORK_HREF, WORK_ROLES, WORK_ROLE_INFO, jobsFrom, jobsText } from "@/lib/dyeing/work-roles";
import { JOB_MODULES, STATION_JOBS, accessChoices, accessFor, accessOf, areasFor, jobPreset, modulesFor } from "@/lib/dyeing/user-access";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const allows = (job: (typeof WORK_ROLES)[number], module: any, method: string) => roleAllows({ modules: JOB_MODULES[job]! }, module, method);
const narrowed = WORK_ROLES.filter(r => JOB_MODULES[r]);

describe("what each job may open", () => {
  it("covers every screen in its own menu and shortcuts", () => {
    for (const job of narrowed) {
      const { menu, shortcuts } = WORK_ROLE_INFO[job];
      for (const href of [MY_WORK_HREF, ...menu, ...shortcuts.map(s => s.href)]) {
        const owner = moduleForPage(href.split("?")[0]);
        if (owner) expect(allows(job, owner, "GET"), `${job}: ${href} (${owner})`).toBe(true);
      }
    }
  });
  it("uses only modules of the suite, and makes a role the app accepts", () => {
    for (const job of narrowed) {
      expect(Object.keys(JOB_MODULES[job]!).every(k => SUITE_MODULES.includes(k as any)), job).toBe(true);
      const { label } = WORK_ROLE_INFO[job];
      expect(parseRoleInput({ name: label, baseRole: "company_user", modules: JOB_MODULES[job] as any, peopleScope: "self" }), job).toHaveProperty("role");
      expect(jobPreset(job).length).toBeLessThanOrEqual(160);
    }
  });
  it("keeps money away from the floor and the store, and billing with accounts", () => {
    for (const job of ["store", "planner", "lab", "kitchen", "machine", "dyemaster", "finishing", "quality", "dispatch"] as const) {
      for (const m of ["accounting", "receivables", "payables"]) expect(allows(job, m, "GET"), `${job} ${m}`).toBe(false);
      expect(canInvoiceWork("company_user", { modules: JOB_MODULES[job]! })).toBe(false);
    }
    expect(canInvoiceWork("company_user", { modules: JOB_MODULES.accounts! })).toBe(true);
  });
});

describe("choices", () => {
  it("offers only what fits the job", () => {
    expect(accessChoices("store")).toEqual(["job", "all", "admin"]);
    expect(accessChoices("machine")).toEqual(["job", "station", "all", "admin"]);
    expect(accessChoices("manager")).toEqual(["all", "admin"]);
    expect(accessChoices(null)).toEqual(["station", "all", "admin"]);
  });
  it("starts narrow and never widens a kept choice", () => {
    expect(accessFor("lab", null)).toBe("job");
    expect(accessFor("manager", null)).toBe("all");
    expect(accessFor("store", "station")).toBe("job");
    expect(accessFor("store", "admin")).toBe("admin");
    for (const j of STATION_JOBS) expect(accessFor(j, "station")).toBe("station");
  });
  it("reads a member back as what was chosen", () => {
    expect(accessOf({ role: "company_admin" })).toBe("admin");
    expect(accessOf({ role: "floor", workRole: "machine" })).toBe("station");
    expect(accessOf({ role: "company_user" })).toBe("all");
    expect(accessOf({ role: "company_user", roleId: "x", rolePreset: jobPreset("lab"), workRole: "lab" })).toBe("job");
    // The job was changed elsewhere, so the access no longer matches it: say so, never call it "their job".
    expect(accessOf({ role: "company_user", roleId: "x", rolePreset: jobPreset("lab"), workRole: "store" })).toBeNull();
    expect(accessOf({ role: "company_user", roleId: "x", workRole: "lab" })).toBeNull();
    expect(accessOf({ role: "rep" })).toBeNull();
  });
  it("does not carry the access of 'no job' over to a job", () => {
    const drawer = read("components/dyehouse-users/user-drawer.tsx");
    expect(drawer).toContain("accessFor(next, picked ?? startAccess)");
    expect(accessFor("store", null)).toBe("job");
  });
  it("shows the job's role as it is stored", () => {
    expect(areasFor("job", "store", SUITE_MODULES, { accounting: "edit" }).open).toEqual(["Native Accounting"]);
  });
  it("lists what is open and closed", () => {
    const a = areasFor("job", "dispatch", SUITE_MODULES);
    expect(a.open).toEqual(expect.arrayContaining(["Dyeing", "Manufacturing & Production (view only)"]));
    expect(a.closed).toContain("Native Accounting");
    expect(areasFor("all", null, SUITE_MODULES).closed).toEqual([]);
  });
});

describe("several jobs", () => {
  it("are stored the same way whatever order they are ticked in, and fit the column", () => {
    expect(jobsText(["buyer", "store"])).toBe("store+buyer");
    expect(jobsFrom("buyer+store+store+boss")).toEqual(["store", "buyer"]);
    expect(jobsFrom(null)).toEqual([]);
    expect(jobsText([])).toBeNull();
    expect(jobPreset(narrowed).length).toBeLessThanOrEqual(160);
  });
  it("let a manager cover every job", () => expect(jobsFrom(["lab", "manager"])).toEqual(["manager"]));
  it("open the widest any of them needs", () => {
    expect(modulesFor(["buyer", "dispatch"])).toEqual({ customer_stock: "edit", manufacturing: "edit", payables: "edit" });
    expect(modulesFor(["lab", "manager"])).toBeNull();
    expect(modulesFor([])).toBeNull();
    // An area the admin closed for a job stays closed when that job is combined.
    expect(modulesFor(["buyer", "store"], j => (j === "buyer" ? { payables: "none" } : JOB_MODULES[j]))).not.toHaveProperty("payables");
  });
  it("offer the station only when it covers all of them", () => {
    expect(accessChoices(["kitchen", "machine"])).toEqual(["job", "station", "all", "admin"]);
    expect(accessChoices(["kitchen", "store"])).toEqual(["job", "all", "admin"]);
  });
  it("read back as their jobs only while the role still matches", () => {
    const m = { role: "company_user", roleId: "x", rolePreset: "dyehouse:store+buyer" };
    expect(accessOf({ ...m, workRole: "store+buyer" })).toBe("job");
    expect(accessOf({ ...m, workRole: "store" })).toBeNull();
  });
});

describe("the server decides", () => {
  const src = read("app/api/org/users/route.ts");
  it("turns the choice into a role before the own-role and last-admin checks", () => {
    const patch = src.slice(src.indexOf("export async function PATCH"));
    const at = patch.indexOf("resolveAccess(");
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(patch.indexOf("You cannot change your own role"));
    expect(at).toBeLessThan(patch.indexOf("wouldRemoveLastAdmin("));
  });
  it("uses the role held in this organisation, and never hands over another organisation's account", () => {
    const reset = read("app/api/org/users/reset-password/route.ts");
    for (const s of [src, reset]) { expect(s).toContain("ROLE_ADMINS.has(role"); expect(s).not.toMatch(/session\?\.user as any\)\?\.role/); }
    expect(reset).toMatch(/mode === "set" && !isSuperAdmin\(session\) && \(target\.orgId !== orgId \|\| platformLogin\)/);
    expect(src).toMatch(/existing\.orgId && existing\.orgId !== orgId && !isSuperAdmin\(session\)/);
  });
  it("never lets an access check read the job or the preset", () => {
    for (const f of ["lib/api.ts", "lib/roles.ts", "middleware.ts"]) expect(read(f), f).not.toMatch(/\bpreset\b|jobPreset/);
  });
});
