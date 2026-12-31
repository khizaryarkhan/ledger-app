import { auth } from "@/lib/auth";
import { NextResponse } from "next/server";
import { cookies, headers } from "next/headers";
import { db } from "@/db";
import { userOrganisations, reps, users, organisations, orgGroupUsers } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { bearerTokenFrom, verifyMobileToken, type MobileAccessClaims } from "@/lib/mobile-auth";
import { APP_METHOD_HEADER, APP_PATH_HEADER, MODULES, hasModule, moduleForApi } from "@/lib/modules";
import { canWriteShared, isWriteMethod, roleAllows } from "@/lib/roles";
import { jobRequestRefusal } from "@/lib/dyeing/job-duties";
import type { WorkRole } from "@/lib/dyeing/work-roles";
import { FLOOR_ROLE } from "@/lib/floor";
import { loadOrgRole } from "@/lib/roles-server";
import { isBlockExemptPath, isOrgBlocked } from "@/lib/subscription-block";

// Resolves the caller's session: the web app's NextAuth cookie session, or —
// when there is none — a mobile bearer token from the Authorization header.
// Returns a NextAuth-shaped session so downstream code (session.user.id, etc.)
// works unchanged for both paths. Bearer sessions carry `bearerOrgId`, the org
// the mobile client selected at login — requireOrg() below treats it exactly
// like the `active_org_id` cookie, and re-validates it against the DB either way.
async function resolveSession(): Promise<{ user: Record<string, any>; bearerOrgId?: string } | null> {
  const session = await auth();
  if (session?.user) return session as any;

  let authHeader: string | null = null;
  try { authHeader = headers().get("authorization"); } catch { /* not in a request context */ }
  const token = bearerTokenFrom(authHeader);
  if (!token) return null;

  const claims = await verifyMobileToken<MobileAccessClaims>(token, "mobile_access");
  if (!claims) return null;

  return {
    // `via: "mcp"` = minted by the MCP server for an AI connection's call (lib/mcp/api-call.ts).
    user: { id: claims.sub, role: claims.role, orgId: claims.orgId, repId: claims.repId, email: claims.email, via: (claims as any).via ?? null },
    bearerOrgId: claims.orgId,
  };
}

export async function requireAuth() {
  const session = await resolveSession();
  if (!session?.user) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }), session: null, orgId: null };
  }
  const orgId = (session.user as any).orgId as string | null;
  return { error: null, session, orgId };
}

export async function requireOrgAuth() {
  const { error, session, orgId } = await requireAuth();
  if (error) return { error, session: null, orgId: null };
  if (!orgId) {
    return { error: NextResponse.json({ error: "No organisation assigned" }, { status: 403 }), session: null, orgId: null };
  }
  return { error: null, session, orgId };
}

export function isSuperAdmin(session: any) {
  return (session?.user as any)?.role === "super_admin";
}

export function isPlatformAdmin(session: any) {
  const role = (session?.user as any)?.role;
  return role === "super_admin" || role === "platform_admin";
}

// Returns orgId, role, repId for the ACTIVE org — strict membership-validated.
//
// Hardening (CRITICAL for multi-tenant safety):
// 1. Verifies users.status is "Active" on EVERY request (deactivated users blocked immediately)
// 2. Verifies user has a CURRENT user_organisations membership for the resolved orgId
//    (super_admin exempt — they can access any org via cookie)
// 3. Role and repId resolved against the active org, not the stale JWT
//
// Result: removing a user from user_organisations or setting status=Inactive
// blocks access immediately, regardless of what's in the JWT.
export async function requireOrg(opts: {
  allowEmployee?: boolean;
  /**
   * Set on /api/resources/me/** routes that act on OTHER people (approvals,
   * team reports). allowEmployee skips the custom-role gate because the rest
   * of /me is the caller's own timesheet; these are not, so a custom role on
   * a member base must still have Resources (view to read, edit to decide).
   * An employee-base custom role has no modules by design; its people scope
   * alone decides, as for a built-in employee login.
   */
  teamAction?: boolean;
  /** Set only on the Floor station's own actions: a `floor` login is refused everywhere else. */
  allowFloor?: boolean;
} = {}) {
  const session = await resolveSession();
  if (!session?.user) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }), session: null, orgId: null, role: null, repId: null };
  }
  const userId      = (session.user as any).id     as string;
  const jwtRepId    = (session.user as any).repId  as string | null ?? null;

  // STEP 1: Re-validate the user record on every request.
  // Catches: deactivated users, deleted users, role changes.
  const [userRow] = await db.select({
    id: users.id, status: users.status, role: users.role, orgId: users.orgId,
  }).from(users).where(eq(users.id, userId)).limit(1);

  if (!userRow) {
    return { error: NextResponse.json({ error: "Account no longer exists" }, { status: 401 }), session: null, orgId: null, role: null, repId: null };
  }
  if (userRow.status !== "Active") {
    return { error: NextResponse.json({ error: "Account is inactive" }, { status: 403 }), session: null, orgId: null, role: null, repId: null };
  }

  const isSuperAdmin = userRow.role === "super_admin";

  // STEP 2: Resolve which org the user is acting on.
  let activeOrgCookie: string | null = null;
  try {
    const cookieStore = cookies();
    activeOrgCookie = cookieStore.get("active_org_id")?.value || null;
  } catch { /* edge case */ }
  // Mobile bearer sessions carry no cookie — the org chosen at login stands in for it.
  if (!activeOrgCookie) activeOrgCookie = (session as any).bearerOrgId || null;
  // "Sign in as" is pinned to the organisation the ticket was issued for (the
  // admin's own org). Without this the cookie — or, with none, the target's
  // HOME org — decided, which showed another organisation's data to an admin
  // with no authority over it. No fallback either: not a member there = no access.
  const impersonating = !!(session.user as any).impersonatedBy;
  if (impersonating) activeOrgCookie = ((session.user as any).orgId as string | null) ?? null;

  let orgId: string | null = null;
  let orgRole: string | null = null;
  let customRoleId: string | null = null;

  // STEP 3: Validate membership for the requested org.
  // Super admin: can access any org if cookie is set, otherwise their default
  // Everyone else: MUST have a user_organisations row for the org they want to access
  if (isSuperAdmin) {
    orgId = activeOrgCookie || userRow.orgId;
  } else {
    // Try cookie first
    if (activeOrgCookie) {
      const [m] = await db.select({ orgId: userOrganisations.orgId, role: userOrganisations.role, roleId: userOrganisations.roleId })
        .from(userOrganisations)
        .where(and(eq(userOrganisations.userId, userId), eq(userOrganisations.orgId, activeOrgCookie)))
        .limit(1);
      if (m) { orgId = m.orgId; orgRole = m.role; customRoleId = m.roleId ?? null; }
    }
    // Try the JWT primary org — but ONLY if user still has a junction-table membership for it
    if (!orgId && userRow.orgId && !impersonating) {
      const [m] = await db.select({ orgId: userOrganisations.orgId, role: userOrganisations.role, roleId: userOrganisations.roleId })
        .from(userOrganisations)
        .where(and(eq(userOrganisations.userId, userId), eq(userOrganisations.orgId, userRow.orgId)))
        .limit(1);
      if (m) { orgId = m.orgId; orgRole = m.role; customRoleId = m.roleId ?? null; }
    }
    // Final fallback: ANY org the user is a member of. Without this, a user
    // linked to an org purely via user_organisations (e.g. an existing account
    // an admin attached to a new org) whose home users.orgId is null/another org
    // — and with no active_org cookie yet (fresh login) — would be locked out
    // with "no access to any organisation" despite holding a valid membership.
    // Safe: it only ever resolves an org the user has a real membership row for.
    if (!orgId && !impersonating) {
      const [m] = await db.select({ orgId: userOrganisations.orgId, role: userOrganisations.role, roleId: userOrganisations.roleId })
        .from(userOrganisations)
        .where(eq(userOrganisations.userId, userId))
        .orderBy(userOrganisations.orgId)
        .limit(1);
      if (m) { orgId = m.orgId; orgRole = m.role; customRoleId = m.roleId ?? null; }
    }
  }

  if (!orgId) {
    return { error: NextResponse.json({ error: "You do not have access to any organisation" }, { status: 403 }), session: null, orgId: null, role: null, repId: null };
  }

  // STEP 4: Final role — super_admin always wins; otherwise per-org role from junction
  const role = isSuperAdmin ? "super_admin" : (orgRole || userRow.role);

  // STEP 4b: the route must belong to a module this org has. One check here
  // covers every route (lib/modules.ts API_OWNERS), rather than each handler
  // remembering to name its module. Only owned routes pay for the lookup.
  // super_admin is not exempt: an org's modules decide what the org can do,
  // not what the viewer is allowed to see.
  let appPath: string | null = null;
  try { appPath = headers().get(APP_PATH_HEADER); } catch { /* not in a request context */ }

  // STEP 4a: an `employee` login exists only to fill its owner's own timesheet
  // and read their own reports. Deny by default; the only handlers that opt in
  // are /api/resources/me/** (they pass { allowEmployee: true }). This must not
  // depend on the x-app-path header: middleware leaves it unstamped on the
  // cron/public branches, so a client could otherwise spoof it.
  if (role === "employee" && !opts.allowEmployee) {
    return { error: NextResponse.json({ error: "This login can only be used for your own timesheet." }, { status: 403 }), session: null, orgId: null, role: null, repId: null };
  }

  // Same rule for a `floor` login (lib/floor.ts): deny by default, never by header.
  // An AI connection made before the person became floor staff must not keep working.
  if (role === FLOOR_ROLE && (!opts.allowFloor || (session.user as any).via === "mcp")) {
    return { error: NextResponse.json({ error: "This login can only be used for the floor station." }, { status: 403 }), session: null, orgId: null, role: null, repId: null };
  }

  const owner = appPath ? moduleForApi(appPath) : null;
  if (owner) {
    const [org] = await db.select({ enabledModules: organisations.enabledModules })
      .from(organisations).where(eq(organisations.id, orgId)).limit(1);
    if (!hasModule(org?.enabledModules, owner)) {
      return { error: NextResponse.json({ error: `${MODULES[owner].label} is not enabled for this organisation.` }, { status: 403 }), session: null, orgId: null, role: null, repId: null };
    }
  }

  // STEP 4b-bis: "Sign in as" is read-only (lib/impersonation.ts). Middleware
  // already refuses non-read methods; this is the second wall for any handler
  // reached some other way. A missing method counts as a write (fail closed).
  if ((session.user as any).impersonatedBy) {
    let m: string | null = null;
    try { m = headers().get(APP_METHOD_HEADER); } catch { /* not in a request context */ }
    if (isWriteMethod(m)) {
      return { error: NextResponse.json({ error: "Read-only: you are signed in as another user." }, { status: 403 }), session: null, orgId: null, role: null, repId: null };
    }
  }

  // STEP 4b-ter: a cancelled / never-paid / expired organisation may not CHANGE
  // anything through the API. The browser gate only hides screens; this is the
  // control. Reads stay open so that gate can load and explain, billing and
  // sign-out stay open so the org can pay, and platform admins are exempt (as on
  // screen). past_due is not blocked (dunning grace) and a temp-access grant lifts it.
  if (userRow.role !== "super_admin" && userRow.role !== "platform_admin") {
    let blockMethod: string | null = null;
    try { blockMethod = headers().get(APP_METHOD_HEADER); } catch { /* not in a request context */ }
    if (isWriteMethod(blockMethod) && !isBlockExemptPath(appPath) && await isOrgBlocked(orgId)) {
      return { error: NextResponse.json({ error: "This organisation's subscription is not active. Renew it in Settings → Billing to make changes." }, { status: 402 }), session: null, orgId: null, role: null, repId: null };
    }
  }

  // STEP 4c: a custom role (Settings → Roles) narrows what the org has bought.
  // No custom role = the built-in role, exactly as before. Runs for EVERY route,
  // not only module-owned ones: a shared route (Customers, documents, ledger…)
  // has no owner, so a view-only role must still be refused a write there.
  // Self-service routes (allowEmployee: own timesheet) are exempt by design.
  // The method is stamped by middleware; a missing one counts as a write.
  if (!isSuperAdmin && customRoleId && opts.allowEmployee && opts.teamAction) {
    const custom = await loadOrgRole(orgId, customRoleId);
    let method: string | null = null;
    try { method = headers().get(APP_METHOD_HEADER); } catch { /* not in a request context */ }
    if (custom && custom.baseRole !== "employee" && !roleAllows(custom, "resources", method)) {
      const access = custom.modules.resources ?? "none";
      const msg = access === "view"
        ? `Your role (${custom.name}) can view ${MODULES.resources.label} but not change it.`
        : `Your role (${custom.name}) does not include ${MODULES.resources.label}.`;
      return { error: NextResponse.json({ error: msg }, { status: 403 }), session: null, orgId: null, role: null, repId: null };
    }
  }
  let job: readonly WorkRole[] | null = null;   // the dye house job, or jobs, they are held to
  if (!isSuperAdmin && customRoleId && !opts.allowEmployee) {
    const custom = await loadOrgRole(orgId, customRoleId);
    job = custom?.job ?? null;
    let method: string | null = null;
    try { method = headers().get(APP_METHOD_HEADER); } catch { /* not in a request context */ }
    if (custom) {
      if (owner && !roleAllows(custom, owner, method)) {
        const access = custom.modules[owner] ?? "none";
        const msg = access === "view"
          ? `Your role (${custom.name}) can view ${MODULES[owner].label} but not change it.`
          : `Your role (${custom.name}) does not include ${MODULES[owner].label}.`;
        return { error: NextResponse.json({ error: msg }, { status: 403 }), session: null, orgId: null, role: null, repId: null };
      }
      if (!owner && isWriteMethod(method) && !canWriteShared(custom)) {
        return { error: NextResponse.json({ error: `Your role (${custom.name}) is view-only.` }, { status: 403 }), session: null, orgId: null, role: null, repId: null };
      }
      // A role made for dye house jobs does those jobs' work only. A route that holds several jobs' actions narrows further with `job`.
      const notTheirs = jobRequestRefusal(job, method, appPath);
      if (notTheirs) {
        return { error: NextResponse.json({ error: notTheirs }, { status: 403 }), session: null, orgId: null, role: null, repId: null };
      }
    }
  }

  // STEP 5: repId only valid if the rep belongs to the active org
  let repId: string | null = null;
  if (jwtRepId) {
    const [rep] = await db.select({ id: reps.id })
      .from(reps)
      .where(and(eq(reps.id, jwtRepId), eq(reps.orgId, orgId)))
      .limit(1);
    if (rep) repId = rep.id;
  }

  return { error: null, session, orgId, role, repId, job };
}

/** Roles that may change an organisation's integrations, mailbox and templates. */
export const ORG_ADMIN_ROLES = ["company_admin", "super_admin"] as const;
export function isOrgAdminRole(role: string | null | undefined): boolean {
  return !!role && (ORG_ADMIN_ROLES as readonly string[]).includes(role);
}

/**
 * requireOrg() plus an admin check, for routes that change who the organisation
 * is connected to (QuickBooks/Xero/Sage, the shared mailbox) or what it sends
 * (email templates). Hiding the button on the screen is not a control: the
 * server has to refuse a collector who calls the route directly.
 */
export async function requireOrgAdmin(opts: Parameters<typeof requireOrg>[0] = {}) {
  const res = await requireOrg(opts);
  if (res.error) return res;
  if (!isOrgAdminRole(res.role)) {
    return { error: NextResponse.json({ error: "Admins only" }, { status: 403 }), session: null, orgId: null, role: null, repId: null };
  }
  return res;
}

/**
 * Consolidated (group) read scope. Resolves the set of org ids the caller may
 * view for their ACTIVE group (the `active_group_id` cookie set by the org
 * switcher). Group access comes from `org_group_users` (super_admin sees any
 * group). Used ONLY by consolidated read endpoints — per-org routes keep using
 * requireOrg(), so this never widens single-org access.
 */
// Internal: if the caller has a VALID, AUTHORISED active group (active_group_id
// cookie), return that group's org set; otherwise null. Authorisation mirrors
// org_group_users (super_admin sees any group). Never throws.
async function resolveActiveGroup(session: any): Promise<{ groupId: string; orgIds: string[]; role: string } | null> {
  let activeGroupId: string | null = null;
  try { activeGroupId = cookies().get("active_group_id")?.value || null; } catch { /* edge */ }
  if (!activeGroupId) return null;

  const userId = (session?.user as any)?.id as string | undefined;
  const isSuper = (session?.user as any)?.role === "super_admin";
  if (!userId) return null;

  let role = "ho_manager";
  if (!isSuper) {
    const [grant] = await db.select({ role: orgGroupUsers.role })
      .from(orgGroupUsers)
      .where(and(eq(orgGroupUsers.userId, userId), eq(orgGroupUsers.groupId, activeGroupId)))
      .limit(1);
    if (!grant) return null;            // group selected but not authorised → no group scope
    role = grant.role;
  }

  const orgs = await db.select({ id: organisations.id })
    .from(organisations)
    .where(eq(organisations.groupId, activeGroupId));
  return { groupId: activeGroupId, orgIds: orgs.map((o) => o.id), role };
}

// Strict group scope for the dedicated consolidated endpoints — errors if there
// is no valid active group.
export async function requireGroupScope() {
  const session = await auth();
  if (!session?.user) {
    return { error: NextResponse.json({ error: "Unauthorized" }, { status: 401 }), orgIds: [] as string[], groupId: null as string | null, role: null as string | null, session: null };
  }
  // This path does not go through requireOrg(), so it refuses floor logins itself (a head-office grant can outlive a re-role).
  const [u] = await db.select({ role: users.role }).from(users).where(eq(users.id, (session.user as any).id)).limit(1);
  if (u?.role === FLOOR_ROLE) {
    return { error: NextResponse.json({ error: "This login can only be used for the floor station." }, { status: 403 }), orgIds: [] as string[], groupId: null as string | null, role: null as string | null, session };
  }
  const g = await resolveActiveGroup(session);
  if (!g) {
    return { error: NextResponse.json({ error: "No group selected, or you don't have access to it" }, { status: 400 }), orgIds: [] as string[], groupId: null as string | null, role: null as string | null, session };
  }
  return { error: null, orgIds: g.orgIds, groupId: g.groupId, role: g.role, session };
}

// Read scope for the MAIN APP. When a valid group is active, reads span every
// org in the group (consolidated "one account" view); otherwise they scope to
// the single active org exactly as before. Use this in GET list endpoints and
// filter with inArray(table.orgId, orgIds). WRITES must keep using requireOrg()
// (a write always targets one org).
export async function requireReadScope() {
  const base = await requireOrg();
  if (base.error) return { ...base, orgIds: [] as string[], isGroup: false, groupId: null as string | null };
  const g = base.session ? await resolveActiveGroup(base.session) : null;
  if (g && g.orgIds.length > 0) {
    return { ...base, orgIds: g.orgIds, isGroup: true, groupId: g.groupId };
  }
  return { ...base, orgIds: [base.orgId!], isGroup: false, groupId: null as string | null };
}

/**
 * Verify a client-supplied foreign-key id belongs to the caller's org.
 *
 * Postgres FK constraints only prove a row EXISTS — not that it's same-org. So
 * a POST/PATCH that accepts customerId/projectId/repId/assigneeId from the body
 * could otherwise link to another tenant's row (IDOR). Call this for every such
 * id before persisting. A null/undefined id is treated as "not provided" → true
 * (the field is optional); pass a concrete id to enforce ownership.
 *
 * `table` must expose `id` and `orgId` columns (all tenant-owned tables do).
 */
export async function ownsInOrg(
  table: { id: any; orgId: any },
  id: string | null | undefined,
  orgId: string,
): Promise<boolean> {
  if (!id) return true;
  const [row] = await db
    .select({ id: table.id })
    .from(table as any)
    .where(and(eq(table.id, id), eq(table.orgId, orgId)))
    .limit(1);
  return !!row;
}

/**
 * Verify a client-supplied user id is a member of the caller's org. Use for
 * assignee/owner fields that reference `users` (which aren't org-scoped rows).
 * Null/undefined → true (optional field not provided).
 */
export async function userInOrg(userId: string | null | undefined, orgId: string): Promise<boolean> {
  if (!userId) return true;
  const [m] = await db
    .select({ userId: userOrganisations.userId })
    .from(userOrganisations)
    .where(and(eq(userOrganisations.userId, userId), eq(userOrganisations.orgId, orgId)))
    .limit(1);
  return !!m;
}

export function requireRole(role: string, minRole: string) {
  const hierarchy = ["company_user", "company_admin", "super_admin"];
  return hierarchy.indexOf(role) >= hierarchy.indexOf(minRole);
}

/**
 * Who may post a FLOOR inventory transaction — a goods receipt, a shipment, or
 * a production build.
 *
 * These record physical stock movement and are done by warehouse/production
 * staff, who are ordinary `company_user`s, not finance admins. Gating them on
 * company_admin made the whole receiving/production/shipping flow unusable for
 * the people who actually do the work (and made the mobile app pointless).
 *
 * What stays admin-only, deliberately:
 *  - turning a receipt/shipment into a money document (Bill → A/P,
 *    Invoice → A/R): `receiving/bill`, `shipping/invoice`
 *  - voiding/reversing a posted document: the `[id]` routes
 *  - master data: items, SKUs, supplier SKUs, BOMs, BOM lines
 *
 * So an operator can say "this stock physically arrived / shipped / was built",
 * but cannot create a payable, a receivable, or unwind posted history.
 * `rep` and `platform_admin` are intentionally excluded (they aren't org
 * operators); requireRole's hierarchy already yields false for them.
 */
export function canPostInventoryTxn(role: string | null | undefined): boolean {
  return !!role && requireRole(role, "company_user");
}

/** The Floor station's actions: anyone who may post inventory, and the floor login that exists for exactly this. */
export function canWorkFloor(role: string | null | undefined): boolean {
  return role === FLOOR_ROLE || canPostInventoryTxn(role);
}

export function ok(data: any) { return NextResponse.json(data); }
export function bad(message: string, status = 400) { return NextResponse.json({ error: message }, { status }); }
