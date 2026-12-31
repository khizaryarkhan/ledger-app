/** Server half of user-access.ts: turns a choice on the Users page into the role the app enforces. */
import { db } from "@/db";
import { orgRoles } from "@/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { orgModules } from "@/lib/roles-server";
import { WORK_ROLE_INFO, jobsLabel, type WorkRole } from "@/lib/dyeing/work-roles";
import { ACCESS_INFO, JOB_MODULES, accessChoices, jobPreset, modulesFor, type UserAccess } from "@/lib/dyeing/user-access";

const NAME_MAX = 60, SAME_NAME_TRIES = 20;

async function findJobRole(orgId: string, jobs: readonly WorkRole[]): Promise<string | null> {
  const [r] = await db.select({ id: orgRoles.id }).from(orgRoles)
    .where(and(eq(orgRoles.orgId, orgId), eq(orgRoles.preset, jobPreset(jobs)))).limit(1);
  return r?.id ?? null;
}

/** The organisation's role for these jobs, made the first time. An admin may have changed it since in Settings, Roles; that is kept. */
async function jobRole(orgId: string, jobs: readonly WorkRole[]): Promise<string | null> {
  const found = await findJobRole(orgId, jobs);
  if (found) return found;
  // Several jobs together start from each job's own role as the admin has set it, so combining jobs does not reopen what was closed. From then on it
  // is a role of its own: a later change to one job's role is made here too in Settings, Roles.
  const single = await db.select({ preset: orgRoles.preset, modules: orgRoles.modules }).from(orgRoles)
    .where(and(eq(orgRoles.orgId, orgId), inArray(orgRoles.preset, jobs.map(j => jobPreset(j)))));
  const needs = modulesFor(jobs, j => (single.find(r => r.preset === jobPreset(j))?.modules as ReturnType<typeof modulesFor>) ?? JOB_MODULES[j]);
  const own = await orgModules(orgId);
  const modules = Object.fromEntries(Object.entries(needs ?? {}).filter(([k]) => own.includes(k))) as Record<string, string>;
  const full = jobs.map(j => WORK_ROLE_INFO[j].label).join(" + ");
  const label = full.length <= NAME_MAX - 20 ? full : `${WORK_ROLE_INFO[jobs[0]].label} + ${jobs.length - 1} more jobs`;
  // The next names are for an organisation that already has a role called, say, "Buyer".
  for (let i = 0; i < SAME_NAME_TRIES; i++) {
    const name = i === 0 ? label : `${label} (dye house${i > 1 ? ` ${i}` : ""})`;
    const [made] = await db.insert(orgRoles).values({ orgId, name, baseRole: "company_user", modules, peopleScope: "self", preset: jobPreset(jobs) })
      .onConflictDoNothing().returning({ id: orgRoles.id });
    if (made) return made.id;
    const raced = await findJobRole(orgId, jobs);
    if (raced) return raced;
  }
  return null;
}

export async function resolveAccess(orgId: string, access: UserAccess, jobs: readonly WorkRole[]): Promise<{ error: string } | { role: string; roleId: string | null }> {
  if (!accessChoices(jobs).includes(access)) {
    return { error: jobs.length ? `"${ACCESS_INFO[access].label}" is not offered for ${jobsLabel(jobs)}.` : `Choose a job to give "${ACCESS_INFO[access].label}".` };
  }
  if (access === "admin") return { role: "company_admin", roleId: null };
  if (access === "station") return { role: "floor", roleId: null };
  if (access === "all") return { role: "company_user", roleId: null };
  const roleId = await jobRole(orgId, jobs);
  return roleId ? { role: "company_user", roleId } : { error: "Could not prepare the access for this job. Try again." };
}
