---
id: people-roles-and-access
title: People, roles, access scope, impersonation, personal details and notifications
modules: [resources]
code: [lib/roles.ts, lib/roles-server.ts, lib/resources/access.ts, lib/resources/access-server.ts, lib/resources/people-rules.ts, lib/resources/nav.ts, lib/resources/personal-details*.ts, lib/impersonation.ts, lib/notifications/, lib/api.ts, app/api/org/roles, app/api/org/users, app/api/org/impersonate, app/api/resources/[id]/login, app/api/resources/designations]
---
# People, roles, access scope, impersonation, personal details and notifications

## What this is
Every member of an organisation is ONE person: a login (who they are when they sign in), a person record (`resources` row used for timesheets, reporting lines and planning) and a role (what they may open). This chapter explains who may see or do what. An AI agent always acts with the signed-in user's own permissions, never more; this chapter is how to predict what that user can and cannot do. Wrong guesses here become refused calls or, worse, wrong promises to the user.

## Vocabulary
- **Built-in role** (stored on the membership as `user_organisations.role`): `company_admin` (Admin), `company_user` (shown as "Full Access" / Standard), `rep` (Collector, own customers only), `employee` (Timesheet only). Platform roles `super_admin` and `platform_admin` exist above these.
- **Custom role** (`org_roles`): an organisation-defined role. One role per person per organisation. Holds a BASE type (`company_user`, `rep`, or `employee`), a per-module access grid (`none | view | edit`) and a people scope.
- **Base type**: the built-in role a custom role sits on. It is what the many existing role checks read.
- **Designation** (`resource_designations`): a named level on a person's record giving a scope `self | team | department | all`. Inactive designations grant nothing.
- **People scope** (`PeopleScope`): `self` (own time and reports), `team` (self + everyone who reports up to them, directly or indirectly), `department` (team + everyone with the same department text), `all` (everyone).
- **Actor**: the computed identity for timesheet access: person id, level, admin flag, department, people they lead through projects.
- **Capability** (menu): `self`, `approve`, `team`, `admin` (see How it works).
- **Impersonation / "sign in as"**: an admin temporarily viewing the app as another user, read-only.
- **Announcement**: an organisation-wide notice posted by an admin. **Notification**: a personal event addressed to one login.

## How it works
### 1. One person record per member
Creating a member or changing a role calls `ensurePersonRecord` (`lib/roles-server.ts`): if the login has no person row it creates one with capacity 8 hours a day, or ADOPTS an existing unlinked person with the exact same name when there is exactly one such. A real member with no person record is linked on first use (`resolveActor`, `lib/resources/access-server.ts`); a platform admin merely visiting an organisation does not get a record. Deactivating a member in Settings -> Team also deactivates the person record. A person record without a login is possible (created in Resources -> People first).

### 2. Who is signed in and what they may do: the request gate
Every API call passes `requireOrg()` (`lib/api.ts`) which, in order:
1. Re-reads the user from the database on every request. Missing or non-Active status = refused (a deactivated user loses access immediately, whatever the token says).
2. Resolves the ACTIVE organisation from the cookie and requires a real `user_organisations` membership (super admins are exempt and may enter any organisation). Role comes from the membership, not the stale token.
3. An `employee` role is refused everywhere unless the handler opts in with `allowEmployee`. Only `/api/resources/me/**` handlers opt in. This is deliberate: an employee login exists only for own timesheet, own reports, own details, own notifications.
4. If the route belongs to a module (`lib/modules.ts` `API_OWNERS`), the organisation must have that module, else 403. This applies to super admins too.
5. While signing in as another user, any non-read method is refused (see Sign in as).
6. A custom role narrows further: for a module-owned route the role needs that module at `edit` for writes and `view` or `edit` for reads. For a SHARED route with no owning module (customers, documents, ledger, products...), a write is allowed only if the role has `edit` on at least one module. The HTTP method is stamped by middleware; a missing method counts as a write (fails closed). Routes that act on OTHER people from the self-service area (`teamAction`: approvals, team reports) additionally require the custom role to hold Resources access, `view` to read and `edit` to decide; an employee-base custom role skips this and relies on its people scope.
7. The rep link is only honoured if that rep belongs to the active organisation.
A route that checks `requireOrg` is only the first wall. Many routes then check admin (`isAdminRole`: `company_admin`, `super_admin`, `platform_admin`) or the actor rules below.

### 3. Custom roles (Settings -> Roles)
Managed by `/api/org/roles` (admins only, `ROLE_ADMINS`). Parsing rules (`lib/roles.ts`):
- Name required, at most 60 characters, not equal to a built-in role name, unique per organisation.
- Base must be `company_user`, `rep` or `employee`. `company_admin` can NEVER be a custom base, so the role screen cannot mint admins.
- Modules named must be real module keys and must be modules the ORGANISATION has bought; a role only narrows what the organisation has.
- An `employee` base cannot name any module ("Timesheet only").
- People scope one of `self | team | department | all`.
Editing a role re-syncs every holder's membership role and, for the home organisation, `users.role`. A role cannot switch to or from the Collector (`rep`) base while anyone holds it (create a new role). A role held by anyone cannot be deleted. Saving and deleting are audited (`org_role_saved`, `org_role_deleted`). The module list shown to each user (sidebar, Create menu) is narrowed by their role; this is display only, `requireOrg` is the control.

### 3a. Setting up a dye house's people (Dyeing -> Setup -> Users, `/supply-chain/users`, admin only)

Press New user, give the name, the sign-in email and tick the **job** or jobs they do (Store keeper, Planner, Lab and so on). The jobs decide their work list and menu. Then choose what they **can open**: Their job only (the work lists, screens and actions of the ticked jobs; everybody else's work is closed and the server refuses it, saying whose it is), Floor station only (one touch screen, no menu, no costs), Everything, or Admin. They get an email with a link to set their password (24 hours), or the admin sets one. The page lists jobs that nobody does yet. **Switch to** opens the app exactly as that user sees it, read-only for up to 60 minutes; Return to my account comes back. An admin cannot switch to another admin. Who does what is fixed: Store keeper receives and returns goods and keeps our own stock; Planner takes orders, makes dye lots and plans batches; Lab tests fabric, settles lab dips and keeps formulas; Buyer orders from suppliers; Dye kitchen weighs; Machine operator starts and finishes batches; Dye master checks the bath colour and drains; Finishing records finishing steps; Quality checks and tests; Dispatch delivers; Accounts bills and sees money. A step that belongs to another job shows as "Waiting for: Planner" with no button. One person may cover several jobs: they may do what any of them may do, and My Work shows all their lists together or one at a time. Manager covers every job, so it stands alone. Only Accounts sees invoices, customer letters, rates and costs. "Their job only" is a role made the first time it is used; Settings -> Roles can change its areas, not its duties. A combination of jobs (Lab + Buyer) has a role of its own: it starts from each job's role, and a later change to one of them has to be made on the combination too. (lib/dyeing/job-duties.ts) (lib/dyeing/user-access.ts, app/api/org/users/route.ts)

### 4. Changing someone's role or status (Settings -> Team, `/api/org/users`, admin only)
- Nobody can change their OWN role.
- The organisation must always keep one active admin: demoting, deactivating or deleting the last active admin is refused (`wouldRemoveLastAdmin`, `lib/roles.ts`).
- Role legacy value `ed` is accepted and stored as `rep` with tier `ed` (collections hierarchy); treat it as a Collector.
- Changing the role also ensures the person record exists. A custom role's base wins over the plain `role` field in the request.

### 5. Scope tiers: who sees whom (timesheets, reports, planning)
Computed in `lib/resources/access.ts` from the actor:
- An organisation admin is level `all` whatever the designation.
- A non-admin with NO linked person record is level `none`: sees nothing, logs nothing, approves nothing.
- Otherwise level = the custom role's people scope if the member has a custom role, else the designation's tier (inactive designation or none = `self`).
- Visible people = union of: self; for `team` and `department` everyone who reports to them (any depth); for `department` also everyone whose department text equals theirs; PLUS, at every tier including `self`, everyone assigned to or who has logged time on any project the person LEADS (`ledPeopleIds`). `all` = everyone.
- May open team reports or the planning board (`canOpenTeamReports`): any lead, or level `team | department | all` (admins always).
- May approve anything (`mayApproveAnyone`, drives the Approvals menu): admin, level `all`, level `team`, anyone who leads a project, or a `department` person who has reports.
- `department` never grants approval over people outside one's own reporting chain.
Approval detail is in chapter 60.

### 6. Menu capabilities (Resources)
`lib/resources/nav.ts` defines the menu as data. `self` (everyone with Resources): Dashboard, My Timesheet, Notifications, My Details, My Reports. `approve`: Timesheet Approval, Hours Over Plan. `team`: Resource Planning, Equipment, Timesheet Compliance, Utilization, Team Reports, Machine Utilisation (also needs Manufacturing). `admin`: Post Timesheets, Resource Cost, People, Designations, Timesheet Types, Leave Balances, Holiday Calendars, Payroll Settings. An admin sees everything. Hiding a link is never the control: the page's API enforces the same rule. Capabilities come from the organisation's own designations, roles and project leads, never from job titles.

### 7. Employee logins (timesheet-only)
An admin can give a person without a login a timesheet-only login: Resources -> People -> "Give login" (`POST /api/resources/[id]/login`, admins only): needs a valid email not used by any account and a password of at least 8 characters. It creates a user with role `employee`. Only logins with role `employee` whose only membership is this organisation can be reset or removed from there; a member's login (Admin, Standard, Collector) is managed in Settings -> Team and these routes refuse it. Employee logins are confined to the `/my-time` pages and `/api/resources/me/**`. Self-service routes always derive the person from the session, never from a request id.

### 8. Sign in as (read-only)
`POST /api/org/impersonate` (same-origin only) mints a 2-minute signed ticket; NextAuth re-checks everything against the database before switching identity (`lib/impersonation.ts`, `lib/auth.ts`).
- Who: a super admin may sign in as any member of the active organisation except a super or platform admin; a company admin only as a non-admin member of their OWN organisation (never another admin). Not as oneself. The target must be an Active member of the organisation. Accepts `userId` or a person `resourceId` (resolved to its login server-side).
- The session is pinned to the organisation the ticket was issued for, lasts at most 60 minutes, cannot be chained, and is READ-ONLY: middleware refuses every non-GET/HEAD/OPTIONS API call (except NextAuth's own auth routes, which is how "stop" works) and `requireOrg` refuses writes as a second wall. MCP/PAX consent and settings also refuse an impersonated session.
- Starting is audited (`impersonation_started`); stopping is not.
- The route is on the AI deny-list: an agent can never start it.

### 9. Personal and bank details (privacy)
`person_details` holds personal, employment, emergency-contact and bank details per person (`lib/resources/personal-details.ts`).
- Plain fields (name, address, dates, emergency contact, employment number and so on) are stored as typed.
- SECRET fields (national ID, tax number, bank account number, bank sort/routing code) are encrypted at rest and NEVER returned in full: a read returns only `{ set, last4 }` (last four characters only if the value is longer than six). To change one, type it again; an empty value clears it; omitting it keeps it.
- Admin route `/api/resources/[id]/personal-details` (GET and PUT) is organisation admins only. Self-service route `/api/resources/me/personal-details` finds the person from the SESSION, never from a request id, and works for any role including employee; the person's record must be active.
- A person may NOT change their own employment record (employee number, job title, employment type, start date, end date): the attempt is REFUSED with 403, not silently ignored.
- Date of birth cannot be in the future; end date cannot be before start date; emails must look like emails; text at most 160 characters.
- Audit rows list field NAMES changed, never values.
- The path segment `personal-details` is on the AI deny-list: no model can read or write it.

### 10. Notifications and announcements
Rules in `lib/notifications/rules.ts`; reading in `lib/notifications/server.ts`.
- **Events (stored)**: kinds `time_returned` (to the person whose time was returned), `return_reply` (to whoever returned it), `enquiry_assigned` (to the person who must answer an hours-over-plan enquiry), and `gateway_problem` (EDI gateway alerts to admins, produced elsewhere). Addressed to a login, never a role. Unique per (user, kind, source), so a retry never notifies twice. A notification is recorded after the real action and can never fail it (`notify` swallows its own errors). A person with no login gets nothing.
- **Attention (derived live, never stored)**: approvals waiting on you, returns you have not acknowledged, enquiries open and assigned to you. These cannot go stale because they are counted from the same rules the screens use.
- **Announcements**: an organisation admin posts a title (at most 200 characters) and text (at most 10,000), optional pin and a last-day-shown date (not in the past). Pinned ones sort first. They are shown to everyone in the organisation with the module. Admin routes `/api/resources/announcements` are admins only and are an AI "sensitive" route (a broadcast).
- The feed is `GET /api/resources/me/notifications` (own only); marking read is scoped to the caller inside every query.
- The unread badge = unread events + unread live announcements.
- The employee portal shows a link only when the portal has a matching page (`portalHref`).

## Rules the system enforces
- A deactivated user is blocked on the very next request (`lib/api.ts`).
- Membership of the active organisation is required; role is taken from the membership (`lib/api.ts`).
- An employee-role login is refused on every route that does not opt in with `allowEmployee` (`lib/api.ts`).
- Module-owned routes need the module for the organisation first, then the custom role's module access (`lib/api.ts`, `lib/roles.ts`).
- View-only means GET/HEAD/OPTIONS only; unknown method counts as a write (`lib/roles.ts`).
- Shared routes may be written only by a role with `edit` somewhere (`lib/roles.ts`).
- Admin is never a custom base type; a role cannot name modules the organisation lacks; Timesheet-only roles cannot name modules (`lib/roles.ts`).
- The last active admin cannot be demoted, deactivated or deleted; nobody changes their own role (`lib/roles.ts`, `app/api/org/users/route.ts`).
- A role with holders cannot be deleted, nor switch to or from Collector (`app/api/org/roles/[id]/route.ts`).
- Role management, user management, announcements, designations, People edit, employee login, personal details (admin route), cost report and posting are admin-only (`app/api/org/roles`, `app/api/org/users`, `app/api/resources/**`).
- Time and reports are scoped by the visible-people set; a person with no linked record sees nothing (`lib/resources/access.ts`).
- A person never approves their own time unless an admin; project time is approved by the project's active lead (chapter 60) (`lib/resources/access.ts`).
- Sign in as is read-only, time-limited, non-chaining, and refuses admin targets for company admins (`lib/impersonation.ts`, `lib/api.ts`, `middleware.ts`).
- Secret personal fields are encrypted and never returned whole; self-service cannot edit employment fields (`lib/resources/personal-details*.ts`).
- Cost rate per hour is hidden from non-admins in every people list and board (`stripCostRate`, `boardSafeResource`).
- Employee logins can only be created for an unused email and a password of 8 to 128 characters (`lib/resources/people-rules.ts`).
- Org roles, users, impersonation, personal details and login routes are refused to AI connections; announcements and login need the separate "sensitive" grant (`lib/mcp/policy.ts`).

## What it reads and writes
`users`, `user_organisations` (role, `role_id`), `org_roles`, `resources` (person record, manager, designation, department, login link), `resource_designations`, `person_details`, `notifications`, `announcements`, `announcement_reads`, `audit_events`, `timesheet_returns`. See docs/bible/generated/schema.md.

## Screens and routes
Screens: Settings -> Team, Settings -> Roles, `/supply-chain/users`, `/resources/people`, `/resources/designations`, `/resources/my-details`, `/resources/notifications`, employee portal `/my-time/*`. Routes: `/api/org/users`, `/api/org/roles` and `/api/org/roles/[id]`, `/api/org/impersonate`, `/api/resources` and `/api/resources/[id]`, `/api/resources/[id]/login`, `/api/resources/[id]/personal-details`, `/api/resources/designations`, `/api/resources/announcements`, `/api/resources/me`, `/api/resources/me/notifications`, `/api/resources/me/personal-details`.

## Ask the user when...
- A request implies seeing someone else's time or hours and the user's scope is unknown: do not assume `team`; try the call and report a refusal in plain words.
- "Make X an admin" or any role change: confirm who and what role; it changes access to everything. Never do it for oneself.
- "Give X a login": confirm the email; the password is entered by the user, never invented or repeated back.
- The user asks about bank or national-ID details: say only the last four characters exist for the app to show; offer no full values.
- Two people share a name: ask which.
- The user wants to post an announcement: confirm text, pin and end date; it reaches everyone.

## Never do / the system refuses
- Never try to reach another user's data by passing their person id to a self-service route; those routes ignore request ids and use the session.
- Never create, change or delete roles, users, logins, passwords or impersonation sessions through an agent; those routes are denied to AI connections.
- Never read, repeat or store bank, national ID or tax numbers.
- Never treat hidden menu items as permission; always rely on the API answer.
- Never promise the user a capability their role lacks: a view-only role cannot write anywhere, a Timesheet-only role cannot open any module.

## Known gaps, not built
- No per-action rights inside a module (approve, post, void, send) beyond view/edit and the admin flag.
- No email or push delivery of notifications; announcements cannot be aimed at a subset; no attachments.
- No project-manager approval beyond the lead rule; no entity tier.
- No document uploads for personal details.
- Not verified in this pass: login redirect behaviour in a browser, the Settings -> Team screen, and whether every legacy route outside `/api/resources` applies the same admin helper.

## Discrepancies
- CLAUDE.md names `company_user` "Standard" in some places and "Full Access" in others; `SYSTEM_ROLES` calls it "Full Access" and `BASE_ROLE_LABEL` calls it "Standard". Same role.
- CLAUDE.md lists the notification kinds as three; the code also has `gateway_problem` (`lib/notifications/rules.ts`).
- CLAUDE.md says the impersonation route lets a company admin sign in as "a non-admin member"; the code blocks target roles `company_admin` and `super_admin`, and also blocks platform admins by their global role (`app/api/org/impersonate/route.ts`, `lib/impersonation.ts`).
- CLAUDE.md says Resources -> People holds "Give login"; the code only allows it for people who have no login yet and refuses to manage a member's login there (`app/api/resources/[id]/login/route.ts`).
- CLAUDE.md says a custom role with view-only blocks writes on shared routes "unless it can edit one module"; confirmed, but note this means a role with edit on any single module can write to ALL shared routes (customers, ledger documents, products) (`canWriteShared`, `lib/roles.ts`).
- The Team role-change route accepts the value `ed`, which CLAUDE.md does not document here (`app/api/org/users/route.ts`).
