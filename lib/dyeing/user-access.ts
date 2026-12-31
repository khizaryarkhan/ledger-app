/**
 * What each person in the dye house may open (pure, client-safe). A job (work-roles.ts) only tidies the menu; ACCESS is the control. "Their job
 * only" is a custom role with the areas that job needs, created the first time it is given (job-access-server.ts); inside those areas it may do
 * that job's duties and no others (job-duties.ts). Someone with several jobs holds one role made for exactly those jobs.
 */
import { MODULES, type ModuleKey } from "@/lib/modules";
import type { ModuleAccess } from "@/lib/roles";
import { asJobs, jobsFrom, jobsText, type Held, type WorkRole } from "@/lib/dyeing/work-roles";

export const USER_ACCESS = ["job", "station", "all", "admin"] as const;
export type UserAccess = (typeof USER_ACCESS)[number];

export const ACCESS_INFO: Record<UserAccess, { label: string; text: string }> = {
  job: { label: "Their job only", text: "The work list, screens and actions of the jobs ticked under Details. Everybody else's work is closed to them." },
  station: { label: "Floor station only", text: "One touch screen for weighing, machines and checks. No menu and no costs. Good for a shared tablet." },
  all: { label: "Everything", text: "Every area of the suite. Cannot manage users." },
  admin: { label: "Admin", text: "Everything, and also users, roles, billing and settings." },
};

type Modules = Partial<Record<ModuleKey, ModuleAccess>>;
const FLOOR: Modules = { customer_stock: "view", manufacturing: "edit" };
const WORKS: Modules = { customer_stock: "edit", manufacturing: "edit" };
/** Null = the job needs the whole suite, so it has no narrower access to offer. */
export const JOB_MODULES: Record<WorkRole, Modules | null> = {
  store: WORKS, planner: WORKS, lab: WORKS, dyemaster: WORKS, finishing: WORKS, quality: WORKS,
  kitchen: FLOOR, machine: FLOOR,
  buyer: { customer_stock: "view", manufacturing: "edit", payables: "edit" },
  dispatch: { customer_stock: "edit", manufacturing: "view" },
  accounts: { customer_stock: "edit", manufacturing: "edit", accounting: "edit", receivables: "edit", payables: "edit" },
  manager: null,
};
/** What several jobs need together: the widest any of them has of each area. Null = one of them needs the whole suite, or there is no job. */
export function modulesFor(held: Held, of: (job: WorkRole) => Modules | null = j => JOB_MODULES[j]): Modules | null {
  const jobs = asJobs(held) ?? [], out: Modules = {};
  for (const j of jobs) {
    const map = of(j);
    if (!map) return null;
    for (const [k, v] of Object.entries(map) as [ModuleKey, ModuleAccess][]) if (out[k] !== "edit" && v !== "none") out[k] = v;
  }
  return jobs.length ? out : null;
}

/** The jobs the floor station has a screen for. */
export const STATION_JOBS: readonly WorkRole[] = ["kitchen", "machine", "dyemaster", "finishing", "quality"];

export function isUserAccess(v: unknown): v is UserAccess {
  return typeof v === "string" && (USER_ACCESS as readonly string[]).includes(v);
}

export function accessChoices(held: Held): UserAccess[] {
  // The station has to cover every one of their jobs, or part of their work would have nowhere to be done.
  return USER_ACCESS.filter((a) => (a === "job" ? !!modulesFor(held) : a === "station" ? (asJobs(held) ?? []).every((j) => STATION_JOBS.includes(j)) : true));
}

/** Keep the chosen access when the new job still offers it, else the narrowest that fits. */
export function accessFor(job: Held, chosen: UserAccess | null): UserAccess {
  const choices = accessChoices(job);
  if (chosen && choices.includes(chosen)) return chosen;
  return choices.includes("job") ? "job" : "all";
}

/** Marks a custom role as the one made for these jobs, so it is found again after it is renamed. */
export const jobPreset = (held: Held) => `dyehouse:${jobsText(asJobs(held) ?? []) ?? ""}`;

export interface MemberAccess { role: string; roleId?: string | null; rolePreset?: string | null; workRole?: string | null }

/** Null = a role from outside the dye house (a collector, a timesheet login, a role made by hand). */
export function accessOf(m: MemberAccess): UserAccess | null {
  if (m.role === "company_admin") return "admin";
  if (m.role === "floor") return "station";
  if (m.role !== "company_user") return null;
  if (!m.roleId) return "all";
  const jobs = jobsFrom(m.workRole);
  return jobs.length && m.rolePreset === jobPreset(jobs) ? "job" : null;
}

/** The areas a choice opens and closes, in the words of the Modules list. `stored` = the job's role as an admin has since adjusted it. */
export function areasFor(access: UserAccess, held: Held, orgModules: readonly string[], stored?: Modules | null): { open: string[]; closed: string[] } {
  const own = (Object.keys(MODULES) as ModuleKey[]).filter((k) => orgModules.includes(k));
  const name = (k: ModuleKey) => MODULES[k].label;
  if (access === "station") return { open: ["Floor station"], closed: own.map(name) };
  const map = access === "job" ? stored ?? modulesFor(held) : null;
  if (!map) return { open: own.map(name), closed: [] };
  return {
    open: own.filter((k) => map[k] && map[k] !== "none").map((k) => (map[k] === "view" ? `${name(k)} (view only)` : name(k))),
    closed: own.filter((k) => !map[k] || map[k] === "none").map(name),
  };
}
