/** Server half of user-access.ts: turns a choice on the Users page into the role the app enforces. */
import { db } from "@/db";
import { orgRoles } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { orgModules } from "@/lib/roles-server";
import { WORK_ROLE_INFO, type WorkRole } from "@/lib/dyeing/work-roles";
import { ACCESS_INFO, JOB_MODULES, accessChoices, jobPreset, type UserAccess } from "@/lib/dyeing/user-access";

async function findJobRole(orgId: string, job: WorkRole): Promise<string | null> {
  const [r] = await db.select({ id: orgRoles.id }).from(orgRoles)
    .where(and(eq(orgRoles.orgId, orgId), eq(orgRoles.preset, jobPreset(job)))).limit(1);
  return r?.id ?? null;
}

/** The organisation's role for a job, made the first time. An admin may have changed it since in Settings, Roles; that is kept. */
async function jobRole(orgId: string, job: WorkRole): Promise<string | null> {
  const found = await findJobRole(orgId, job);
  if (found) return found;
  const own = await orgModules(orgId);
  const modules = Object.fromEntries(Object.entries(JOB_MODULES[job] ?? {}).filter(([k]) => own.includes(k))) as Record<string, string>;
  const { label } = WORK_ROLE_INFO[job];
  // The second name is for an organisation that already made its own role called, say, "Buyer".
  for (const name of [label, `${label} (dye house)`]) {
    const [made] = await db.insert(orgRoles).values({ orgId, name, baseRole: "company_user", modules, peopleScope: "self", preset: jobPreset(job) })
      .onConflictDoNothing().returning({ id: orgRoles.id });
    if (made) return made.id;
    const raced = await findJobRole(orgId, job);
    if (raced) return raced;
  }
  return null;
}

export async function resolveAccess(orgId: string, access: UserAccess, job: WorkRole | null): Promise<{ error: string } | { role: string; roleId: string | null }> {
  if (!accessChoices(job).includes(access)) {
    return { error: job ? `"${ACCESS_INFO[access].label}" is not offered for ${WORK_ROLE_INFO[job].label}.` : `Choose a job to give "${ACCESS_INFO[access].label}".` };
  }
  if (access === "admin") return { role: "company_admin", roleId: null };
  if (access === "station") return { role: "floor", roleId: null };
  if (access === "all" || !job) return { role: "company_user", roleId: null };
  const roleId = await jobRole(orgId, job);
  return roleId ? { role: "company_user", roleId } : { error: "Could not prepare the access for this job. Try again." };
}
