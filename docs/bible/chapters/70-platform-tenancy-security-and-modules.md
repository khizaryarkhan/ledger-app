---
id: platform-tenancy-security-and-modules
title: Platform, tenancy, security and modules
modules: [receivables, payables, studio, accounting, manufacturing, resources, pax_console, edi]
code: [lib/api.ts, lib/auth.ts, auth.config.ts, middleware.ts, lib/modules.ts, lib/modules-server.ts, lib/roles.ts, lib/crypto.ts, lib/audit.ts, lib/rate-limit.ts, lib/credentials.ts, lib/mfa.ts, lib/impersonation.ts, db/index.ts]
---
# Platform, tenancy, security and modules

## What this is
Prime Accountax is one application serving many organisations ("tenants"). Every record belongs to exactly one organisation, and every request is checked, on the server, for who is asking, which organisation they are acting in, which modules that organisation has bought and what their role allows. An agent must treat these checks as the ground truth of "what the user may do": if the app refuses, the answer is no.

## Vocabulary
- **Organisation (org)**: a tenant. Table `organisations`; people join through `user_organisations` (one row per person per org, carrying the role).
- **Module**: a product area an org has (`receivables`, `payables`, `studio`, `accounting`, `manufacturing`, `resources`, `pax_console`, `edi`). Stored in `organisations.enabled_modules`.
- **Built-in roles**: `super_admin`, `platform_admin` (platform staff), `company_admin`, `company_user` (shown as "Full Access"), `rep` (collector, own customers), `employee` (own timesheet only).
- **Custom role**: an org-defined role (`org_roles`) sitting on a base of `company_user`, `rep` or `employee`, with per-module access `none | view | edit` and a people scope.
- **Active org**: the org a request acts on; chosen by the `active_org_id` cookie (or the mobile token's org) and always re-validated.
- **Group**: a set of orgs (`organisations.group_id`) that can be read together (consolidated views); writes always target one org.

## How it works
1. **Middleware** (`middleware.ts`) runs first. It lets public paths through (login, portals, legal, marketing, webhooks, cron, MCP endpoints) and sends everything else to login if there is no cookie session and no `Authorization: Bearer` header. For authenticated requests it stamps two headers, `x-app-path` and `x-app-method`, overwriting anything the client sent. Role redirects: `rep` is confined to `/rep-portal` (plus API), `employee` to `/my-time`, `/admin` and `/api/admin` need `platform_admin` or `super_admin`.
2. **`requireOrg()`** (`lib/api.ts`) is the choke point for almost every API route. In order it: resolves the session (cookie or bearer token), re-reads the user from the database and refuses inactive or deleted users, resolves the active org (membership must exist in `user_organisations`; `super_admin` may use any org), refuses `employee` logins unless the route opts in, refuses a route whose owning module the org has not got, refuses writes while "signed in as" another user, applies the custom-role gate, and checks that a `repId` belongs to the active org. It returns `{ error, orgId, role, repId, session }`; callers must return `error` if set.
3. **Module gating**: `PAGE_OWNERS` and `API_OWNERS` in `lib/modules.ts` say which module owns which URL prefix, first match wins. The sidebar, the page guard `components/module-gate.tsx` and `requireOrg()` all read the same tables, so they cannot disagree. A URL with `owner: null` is shared (never gated).
4. **Custom roles** (`lib/roles.ts`, `lib/roles-server.ts`): after the module check, a role with `view` on a module may only call GET/HEAD/OPTIONS on it; `none` refuses. On shared routes (no owner) a write needs edit access on at least one module.
5. **Group reads**: `requireReadScope()` widens a GET to every org in the active group when a valid `active_group_id` is set and the user holds `org_group_users`; otherwise it equals single-org scope.
6. **Foreign keys from a request body** must be proven to belong to the org with `ownsInOrg()` / `userInOrg()`; a database FK only proves the row exists.

### Authentication
- Web: NextAuth credentials (email + password, optional TOTP MFA) with a JWT cookie session of 8 hours (`lib/auth.ts`). The password check, a login rate limit of 10 attempts per 15 minutes per email, the MFA gate and the "has an organisation" gate live in one function, `verifyCredentials()` (`lib/credentials.ts`), shared by web and mobile logins.
- MFA is opt-in per user; once enrolled it is required. The TOTP secret is stored encrypted; recovery codes are bcrypt-hashed and single use (`lib/mfa.ts`).
- Mobile: bearer JWT (`lib/mobile-auth.ts`), re-validated against the database like a cookie.
- AI connections: opaque OAuth tokens (see chapter 72). Internally every AI call is replayed as a bearer token of 60 seconds carrying `via: "mcp"`.
- Public token portals (customer `/portal`, `/owner-portal`, `/supplier-portal`, `/approver`) authenticate by an unguessable token in the URL, not by login.

### Sign in as
A super admin, or a company admin within their own org, can view the app as another member, read-only, for up to 60 minutes (`lib/impersonation.ts`, `POST /api/org/impersonate`). A 2-minute signed ticket starts it; middleware refuses every non-GET API call while it runs, and `requireOrg()` is the second wall.

### Secrets, rate limits, audit
- Secrets at rest (mailbox passwords, OAuth tokens, user AI keys, TOTP secrets, national ID / bank details) use AES-256-GCM, format `enc:v1:` + base64 (`lib/crypto.ts`). Legacy plaintext rows still read back as-is.
- `rateLimit(key, limit, windowSec)` is a Postgres counter in `rate_limits`; it fails open on a database error.
- `logEvent()` appends to `audit_events` and never throws; the event types are the `EventType` union in `lib/audit.ts`.

### No database transactions
The database is Neon over HTTP (`db/index.ts`, `drizzle-orm/neon-http`). Every query is its own request and `db.transaction()` throws. Consequences an agent must understand: a multi-step write is not atomic; code validates everything first, then writes in one multi-row statement where it can, or uses compensating deletes and loud logs; exactly-once actions (claiming a job, redeeming a code, applying a proposal) are one `UPDATE ... WHERE ... RETURNING`. A failure part-way can leave a partial result, which is why reconcile checks exist.

## Rules the system enforces
- Every request re-reads the user; deactivating a user or removing the membership blocks access immediately, whatever is in the JWT (lib/api.ts).
- A non-super-admin can only act in an org they hold a `user_organisations` row for; there is a fallback to any membership, never to a non-membership (lib/api.ts).
- `super_admin` is not exempt from module gating: an org's modules decide what the org can do (lib/api.ts).
- An `employee` login is refused everywhere except routes calling `requireOrg({ allowEmployee: true })`, which are `/api/resources/me/**` (lib/api.ts, middleware.ts).
- The `x-app-path` and `x-app-method` headers are always overwritten by middleware on authenticated routes and deleted on public/cron routes, so a client cannot spoof them (middleware.ts).
- A write-method request whose method header is missing counts as a write (fail closed) (lib/roles.ts `isWriteMethod`).
- Custom roles never base on admin; a role cannot name a module the org has not bought (lib/roles.ts `parseRoleInput`).
- A custom role only narrows what the org has bought: module gate first, role gate second (lib/api.ts).
- `/api/admin/**` and `/admin` are platform staff only; destructive platform routes use `requireSuperAdmin()`, which re-checks the database (lib/billing.ts, middleware.ts).
- Cron and webhook paths (`/api/cron`, `/api/webhooks`, `/api/inngest`) skip session auth and authenticate by their own secret or signature (middleware.ts).
- Login with no organisation membership marks the user Inactive and fails, except `super_admin` (lib/credentials.ts).
- Sessions last 8 hours (lib/auth.ts).
- Secrets are never returned to browsers; user AI keys return only the last four characters (lib/crypto.ts, lib/pax/keys.ts).
- The audit log write must never break the action it describes (lib/audit.ts).
- `*.vercel.app` in production shows a coming-soon page for non-API paths, so the app is served only on the real domain (middleware.ts).

## What it reads and writes
Tables: `users`, `user_organisations`, `organisations`, `org_roles`, `reps`, `org_groups`, `org_group_users`, `audit_events`, `rate_limits`, `user_organisations.role_id`. See generated/schema.md.

## Screens and routes
Settings → Team (people, "Sign in as"), Settings → Roles (`/api/org/roles`), org switcher (`/api/auth/switch-org`), `/api/org/settings` (returns the org's modules, narrowed by the viewer's role, plus branding), `/api/org/users`. Module list: generated/modules.md.

## Ask the user when…
- A request touches an org other than the active one, or "all my companies": ask which org; group views are read-only consolidations.
- A refusal says a module is not enabled: tell the user an admin must enable it; never try another route to get round it.
- A user asks for something their role may not do: say it is likely a role limit and suggest asking an admin, rather than retrying.

## Never do / the system refuses
- Never try to read or change another organisation's data, or pass an id the user did not give you.
- Never attempt to change roles, passwords, MFA, billing or users on a user's behalf: those routes are on the AI deny-list (chapter 72).
- Never rely on the JWT or on anything the browser sends for authority: the server re-reads the database.

## Known gaps, not built
- `/api/mobile/**` is not module-gated (the mobile client has no module awareness yet) (lib/modules.ts allowlist in tests/module-gating.test.ts).
- Per-action rights inside a module (approve, post, void, send) beyond view/edit do not exist; only some routes check `company_admin`.
- Rate limiting fails open; a database outage disables it.
- If no `ENCRYPTION_KEY` or `AUTH_SECRET` is set, `lib/crypto.ts` stores plaintext with a warning.
- No refresh-token reuse detection for AI connections.

## Discrepancies
- CLAUDE.md says the core four modules "are not honoured"; the code now gates all eight modules via `requireOrg()` and `PAGE_OWNERS` (lib/modules.ts, lib/api.ts).
- CLAUDE.md puts `requireSuperAdmin()` and `requirePlatformAdmin()` under `lib/api.ts`/`lib/billing.ts` interchangeably: they are in `lib/billing.ts` (lib/billing.ts).
- CLAUDE.md calls "Full Access" a role key; the stored value is `company_user` (lib/roles.ts).
