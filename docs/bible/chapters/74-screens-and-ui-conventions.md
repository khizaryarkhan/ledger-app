---
id: screens-and-ui-conventions
title: Screens and UI conventions
modules: [all]
code: [components/form-kit.tsx, components/ui.tsx, components/list-view.tsx, components/list-chrome.tsx, components/sidebar.tsx, components/create-menu.tsx, lib/dialogs.ts, app/globals.css, tailwind.config.js, mobile/]
---
# Screens and UI conventions

## What this is
How the app looks and where things live, so an agent can tell a user "open this screen" correctly and recognise the standard shapes (side drawer, list page, report shell). The full list of screens is generated: see `generated/pages.md` (225 screens grouped by owning module). This chapter does not repeat it.

## Vocabulary
- **Workspace**: a top-level area in the sidebar switcher: Receivables, Payables, Supply Chain, Accounting, Resources, PAX Console, Reporting, Studio (each shown only if the org has the module).
- **Drawer**: the side panel from the right (`Drawer` in `components/form-kit.tsx`) used for every form.
- **List page**: a full-height screen with a fixed header and a scrolling table (`ListPage`, `ListPageHeader` in `components/list-view.tsx`).
- **Collections Board**: the reference screen, `/board` (`components/board-list.tsx`).
- **Document sheet**: the full-width New Document form for invoices, bills, orders and so on (`components/new-document-form.tsx`, route `/accounting/new/[type]`).

## How it works
### Where to find things
- Sidebar workspace switcher: `components/sidebar.tsx`. Each workspace has its own menu; some links point into another module's URL (shared screens such as Customers, Suppliers, Projects, Products & Services) and keep the user in their current workspace.
- Create menu (`components/create-menu.tsx`): create-new entry per workspace. No menu group may be called "Other", "More" or "Misc" (one named exception: Accounting's "Others").
- Settings (`/settings/*`): team, roles, AI connections, billing, accounting setup, integrations. Org admins only for most.
- Reports: the hub `/accounting/reports`, plus receivables reports under `/reports` and `/ar-report`.
- Customer Inbox `/conversations`, Email History `/email-history`, Job History `/batch/history`.
- Employee self-service lives under `/my-time/*` (a separate minimal shell) and, for people in the main app, under `/resources/*`.
- The rep portal is `/rep-portal`; token portals for customers, owners, suppliers and approvers are public pages.
- Admin portal: `/admin/*` (platform staff only).

### Standard shapes
1. **Forms open in a side drawer**, not a centred dialog. `Drawer` takes `size` (md, lg, xl, 2xl), `footer`, `pad`, `elevated`. The primary action belongs in the pinned `footer` (use `DrawerFooter`), never at the end of the scrolling body. `components/ui.tsx`'s `Modal` also renders a Drawer; its `center` option is the only centred dialog and means exactly one thing: a short yes/no confirmation with no form.
2. **Questions and notices** use `askConfirm()` and `tell()` from `lib/dialogs.ts`, never native browser popups.
3. **Field styling** comes from `form-kit`: `Field`, `Section`, `SelectField`, `CellSelect`, `CalcInput`, and the tokens `control`, `controlInset`, `controlCompact`, `cell`, `th`. Inside a drawer (panel `bg-stone-900`) use `controlInset`, not `control`, or fields vanish into the panel. Selects use the custom chevron, never the OS arrow.
4. **Numeric fields on the New Document form are calculators** (`CalcInput`): a plain number commits as you type; an expression such as `100+5` evaluates on blur or Enter; the parser is hand written, not `eval`.
5. **List pages match the Board shell**: `flex flex-col h-[calc(100vh-44px)]` (44px is the app top bar), header `px-6 py-4 border-b border-stone-800 bg-stone-950`, `h1` `text-xl font-semibold` (not bold), subtitle `text-sm text-stone-400`, scrolling body below, compact `h-8 text-xs` toolbar controls. The shared table (sort, column filters, chips, footer totals) is `useListView` and friends; search, period filter, row selection and Excel export are in `components/list-chrome.tsx`. Invoices is the reference list. No breadcrumb back to a parent once a screen is reached via the sidebar.
6. **Reports** render inside `ReportShell` (`components/ui.tsx`): fixed header (back link, title, refresh, Export menu), scrolling body. Export (Excel, PDF, Print) appears only if the report passes an export model built from the same data the screen shows.
7. **Colour means exception.** On the Board, a filled chip is used only for Disputed, Escalated and On Hold; Broken commitment is hotter than Disputed; everything else is quiet text with a dot.
8. **Theme**: Dark, Light or System through CSS variables (`:root` is dark, `[data-theme="light"]` light). Tailwind colours resolve through `rgb(var(--...))`. Never build class names at runtime.
9. **Dates and money** are displayed only through `lib/format.ts` (date-only values never pass through a local `Date`).
10. **Text size floor**: nothing on the Board is below 11px; radii stop at `rounded-lg`; guard tests flag off-scale text sizes and larger radii.

### Mobile
`mobile/` is a separate React Native (Expo) app for floor operations (Receiving, Shipping) and a Receivables rep view (overview, invoices with promise/dispute/note/stage actions, escalations, customers). It uses the same backend through bearer tokens (`/api/mobile/auth/*`, `lib/mobile-auth.ts`). The mobile app has no production workflow. Not module-gated.

## Rules the system enforces
- Every dialog in the app is one of two shared components, the Drawer or the centred confirm Modal; inline `fixed inset-0` overlays and private `Drawer` copies fail a guard test (tests/architecture.test.ts).
- A drawer's primary action is pinned in the footer so a long form cannot scroll it out of reach (components/form-kit.tsx).
- `new-document-form.tsx` and `accounting/transactions/[id]` are deliberately full-width sheets, not drawers; the two command palettes and the subscription gate are deliberately not drawers (components named, allowlist in tests/architecture.test.ts).
- No native `confirm()`/`alert()` (tests/no-native-dialogs.test.ts).
- A module an org lacks hides its workspace and, if visited by URL, shows the module gate rather than the page (components/module-gate.tsx, lib/modules.ts).
- A custom role hides modules it has no access to; this is display only, `requireOrg()` is the control (lib/api.ts).

## What it reads and writes
Screens read the app's own `/api` routes through `components/data-provider.tsx` (a client context that loads customers, invoices, reps, org settings and similar on every page) and per-screen fetches. See generated/routes.md.

## Screens and routes
Main entry points: `/dashboard`, `/board`, `/invoices`, `/customers`, `/payables/dashboard`, `/payables/bills`, `/accounting/dashboard`, `/accounting/new/[type]`, `/accounting/transactions/[id]`, `/accounting/reports/*`, `/supply-chain/*`, `/resources/*`, `/pax-console`, `/settings/*`, `/batch` (Data Studio). Exact list: generated/pages.md.

- `/guide` is the in-app user guide for customers, loaded from `/api/guide/customer` (a built-in default when none is stored). (app/(app)/guide/page.tsx)
- `/group` shows open receivables consolidated across every organisation in the active group, with a roll-up per organisation, from `/api/group/receivables`; only group members (or a super admin) reach it, via `requireGroupScope()`. Totals are given per currency, but the per-organisation roll-up and the ageing buckets add amounts across currencies without converting them, so read those only for a single-currency group. Outstanding is total minus paid, not the provider balance. (app/(app)/group/page.tsx, app/api/group/receivables/route.ts)

## Ask the user when…
- A user says "the invoices screen" or "the customer screen": several exist (Receivables invoices list, native documents under Accounting, Payables bills); ask which workspace or module.
- A user cannot find a screen: first check whether their org has the module and their role allows it; do not invent paths.

## Never do / the system refuses
- Never direct a user to a URL that is not in generated/pages.md.
- Never tell a user a button exists unless the screen is in that list and the module is on for them.
- Never suggest bypassing a drawer or gate to reach a route.

## Known gaps, not built
- Most newer screens have not been clicked through in a browser by the engineering team (see "Not verified" notes in CLAUDE.md per feature).
- Page-by-page visual consistency to the Board shell is incomplete: Chart of Accounts, Products & Services, the Reports hub and report shells are done; most other screens are not yet (CLAUDE.md sweep section).
- No mobile production or approval workflow.

## Discrepancies
- CLAUDE.md says the Board has no breadcrumb and uses a `font-bold`-free `h1`; `ListPageHeader` in code uses `text-[20px] font-semibold` (components/list-view.tsx), the same weight, a pixel size rather than `text-xl`.
- CLAUDE.md lists `Modal` as separate from `Drawer`; in code `Modal` renders `Drawer` unless `center` is set (components/ui.tsx).
