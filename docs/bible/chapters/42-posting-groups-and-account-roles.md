---
id: posting-groups-and-account-roles
title: Posting groups and account roles
modules: [accounting, manufacturing]
code: [lib/accounting/account-roles.ts, lib/accounting/account-roles-server.ts, lib/ledger.ts, lib/inventory/valuation.ts, app/api/accounting/posting-groups, app/api/accounting/stock-vs-gl]
---
# Posting groups and account roles

## What this is
For stocked items the app never lets a line name its own ledger account. Code posts to a **role** ("finished goods inventory", "cost of sales, finished goods", "goods received not invoiced") and the item's **posting group** says which of the organisation's own accounts plays each role. The mapping is a one-time setup an accountant does, so that reports (balance sheet stock lines, margins by group) read the way the company wants. If a group is missing an account for a role it needs, stock cannot move for its items, and the error says where to fix it.

## Vocabulary
- **Role**: one of 18 named postings (below).
- **Posting group** (`inventory_posting_groups`): a named map of role to account (`posting_group_accounts`: group, role, account). Each group has a **type**.
- **Group type**: RM (raw material), WIP (semi-finished), FP (finished product), TRADING (trading goods, kind StockItem). Every organisation has exactly one **default** group per type, created on first use.
- **Override**: an item may carry its own inventory, cost-of-sales or sales account (`assetAccountId`, `cogsAccountId`, `incomeAccountId`) on top of its group. It is validated against the role it replaces.
- **Control account**: an account mapped to one of the four stock roles. Its balance must equal stock on hand.
- **Order account**: a role used by manufacturing and job-work orders (work in progress, labour, overhead, variance, scrap loss).
- **Synced org**: an organisation whose chart of accounts contains any account not created natively (`accounts.source <> 'native'`, i.e. from QuickBooks or Xero).

## How it works

### The 18 roles
| Role | Section | Account type it must be | What posts there |
|---|---|---|---|
| RM_INVENTORY | Inventory | Other Current Asset | raw material stock value |
| WIP_STOCK | Inventory | Other Current Asset | semi-finished stock value |
| WIP_OPEN_ORDERS | Inventory | Other Current Asset | value inside open manufacturing and job-work orders |
| FG_INVENTORY | Inventory | Other Current Asset | finished and trading goods stock value |
| GRNI | Purchasing | Other Current Liability | goods received not invoiced; the bill clears it |
| PURCHASE_PRICE_VARIANCE | Purchasing | Cost of Goods Sold | invoice price differences not taken into stock |
| SALES_FG | Sales | Income | finished and trading goods sales |
| SALES_SURPLUS | Sales | Income | sales of raw material and semi-finished items |
| SALES_RETURNS | Sales | Income | customer returns (contra income) |
| SCRAP_SALES | Sales | Other Income or Income | sale of non-stock scrap |
| COGS_FG | Cost of sales | Cost of Goods Sold | cost of finished and trading goods sold |
| COGS_SURPLUS | Cost of sales | Cost of Goods Sold | cost of raw material and semi-finished items sold |
| LABOUR_ABSORBED | Production | Cost of Goods Sold | labour charged into production |
| OVERHEAD_ABSORBED | Production | Cost of Goods Sold | overhead charged into production |
| PRODUCTION_VARIANCE | Production | Cost of Goods Sold | residual on closed orders; job-work yield gain |
| SCRAP_LOSS | Production | Cost of Goods Sold | loss beyond expected yield; job-work lost material |
| INVENTORY_ADJUSTMENT | Adjustments | Cost of Goods Sold | stock count gains and losses |
| INVENTORY_WRITEDOWN | Adjustments | Cost of Goods Sold | write-downs (value, expiry, damage) |

(lib/accounting/account-roles.ts `ROLES`, `ROLE_ACCOUNT_TYPES`.) The type check is strict: a mapped account must also be Active and not a header account.

### Which roles each group type uses
Only roles something posts to are shown and required for that type:
- **RM** (8): RM_INVENTORY, SALES_SURPLUS, COGS_SURPLUS, GRNI, PURCHASE_PRICE_VARIANCE, WIP_OPEN_ORDERS, INVENTORY_ADJUSTMENT, INVENTORY_WRITEDOWN.
- **WIP** (11): WIP_STOCK, SALES_SURPLUS, COGS_SURPLUS, GRNI, WIP_OPEN_ORDERS, LABOUR_ABSORBED, OVERHEAD_ABSORBED, PRODUCTION_VARIANCE, SCRAP_LOSS, INVENTORY_ADJUSTMENT, INVENTORY_WRITEDOWN.
- **FP** (13): FG_INVENTORY, SALES_FG, COGS_FG, GRNI, PURCHASE_PRICE_VARIANCE, WIP_OPEN_ORDERS, LABOUR_ABSORBED, OVERHEAD_ABSORBED, PRODUCTION_VARIANCE, SCRAP_LOSS, SALES_RETURNS, INVENTORY_ADJUSTMENT, INVENTORY_WRITEDOWN.
- **TRADING** (8): FG_INVENTORY, SALES_FG, COGS_FG, GRNI, PURCHASE_PRICE_VARIANCE, SALES_RETURNS, INVENTORY_ADJUSTMENT, INVENTORY_WRITEDOWN.
- SCRAP_SALES belongs to **no** group: scrap is never stock. It is the income account of a non-stock item named "Scrap & offcuts" that is created when default accounts are provisioned.

(lib/accounting/account-roles.ts `GROUP_ROLES`.) TRADING uses the finished-goods roles but is a separate group so a distributor can have its own stock, sales and cost accounts.

### Which kind goes to which group
RawMaterial to RM, WorkInProgress to WIP, StockItem to TRADING, FinishedProduct (and any other tracked kind) to FP. Untracked kinds (NonInventory, Service, OtherCharge) have no group; their accounts are on the item itself. (`groupTypeForKind`)

### How an item resolves its accounts
1. The item's own group if it is set and of the right type; else the default group of its type. So an item is never unpostable merely because nobody picked a group.
2. Item-level overrides (inventory, cost of sales, sales) are applied on top, but only when valid for the role; an invalid override is ignored and reported, not used. An override equal to the group's own account is not stored (so a later group remap is not silently pinned).
3. The roles still unmapped are listed as `unmapped`. **Every stock-moving path loads items through `loadItemCostInfo`; if any required role is unmapped it throws before anything is planned or posted.** The message names the item, the group, up to four missing roles, and `/accounting/posting-groups`. (lib/inventory/valuation.ts, lib/accounting/account-roles-server.ts)

### What counts as "required"
Everything the group type uses, except the five **production roles** (WIP_OPEN_ORDERS, LABOUR_ABSORBED, OVERHEAD_ABSORBED, PRODUCTION_VARIANCE, SCRAP_LOSS) when the organisation does not have the Manufacturing module. If something does try to post to an unrequired unmapped role it is refused by name, never guessed. A group with no items says "not in use yet" and does not warn. Turning Manufacturing on later makes the production roles required again.

Four **shared roles** (GRNI, PURCHASE_PRICE_VARIANCE, INVENTORY_ADJUSTMENT, INVENTORY_WRITEDOWN) are offered once on the mapping screen and written to every group; storage is still per group and a group can keep its own.

### Order accounts for groups that lack the role
Manufacturing and job-work orders post order accounts from the **output** item's group (completion, close) or the **sent** item's group (job-work clearing). If that group's type has no such role (for example trading goods sent to a job worker, or a raw material produced by a job-work order), the **default Finished Goods group** is used. If that group has no account either, the posting is refused, naming the role. (`orderRoleAccount`)

### Provisioning
- Default groups are created lazily the first time an item is posted or saved, for every organisation, native or synced. **No accounts are created automatically.** All roles start unmapped.
- "Create missing default accounts" (`POST /api/accounting/posting-groups/provision`, admin only, `?dryRun=1` to preview) creates the template accounts (blank account codes, flagged system default, grouped under an "Inventories" header) and maps unmapped roles. It first **adopts** an existing matching account: one already tagged to the role, or an existing system account of the matching subtype (for example GR/IR clearing), or one with the exact default name, provided its type is valid. It is idempotent: an existing mapping is never replaced. For a synced org the accounts are created locally and nothing is pushed to QuickBooks or Xero.
- The default account names include "Raw Materials Inventory", "Semi-finished Goods Inventory", "Finished Goods Inventory", "Work in Progress – Open Orders", "Goods Received Not Invoiced", plus "Trading Goods Inventory", "Sales – Trading Goods", "Cost of Sales – Trading Goods" for the trading group.
- The template version is stored on the organisation. A release that adds a role leaves existing organisations with it unmapped; their posting blocks until they map it. Existing accounts are never altered silently.

### Changing the mapping (remap)
`PATCH /api/accounting/posting-groups/[id]` with `roles`, `effectiveDate`, and `confirm`:
- Every account is type-checked against its role. A role cannot be cleared once set. A role the group type does not use is refused.
- Remapping a **stock role** (the four inventory roles) while the old account holds value returns **409 with the reclass for confirmation**. With `confirm: true` the reclass entry (source type Reclass, series Journal, dated the effective date) is posted first, then the mapping is saved, so a refused entry leaves the mapping unchanged.
  - If the old account serves only that role of that group, its **whole balance** moves.
  - If it is shared with other roles, groups or item overrides, only **this group's stock value** moves.
  - A shared WIP open-orders account that holds value is **refused** until orders are received or closed.
- Remapping a non-stock role only changes where future postings go.
- Groups: create (copies the default group of its type, name unique), rename, delete only if non-default and no item uses it. All admin-only.

### Control accounts
- An account mapped to RM_INVENTORY, WIP_STOCK, WIP_OPEN_ORDERS or FG_INVENTORY cannot take a hand-entered journal: manual journals, opening entries, deposits and transfers are refused for it (mirrored provider entries are exempt). So is any account with the subtype PayrollClearing. (lib/ledger.ts `assertNoControlAccounts`)
- On sales and purchase documents, an **account line** (a line that is not a stocked item) cannot post to a stock-role account: stock enters the books only with an item, a lot and a quantity. (lib/accounting/documents.ts)
- Header accounts can never be posted to. (lib/ledger.ts)

### Item-level accounting save
`prepareItemAccounting` runs on every item create and every item save that touches accounting. For a tracked item it validates the chosen group (must exist and match the item's type) and each override against its role. For an untracked item it requires income when sellable and expense when purchasable, and type-checks both (Income or Other Income for sale; Other Charge may also use Other Current Liability for deposits; Expense, Cost of Goods Sold or Other Expense for purchase). An existing item missing its mapping is therefore blocked on its next edit.

### Proving it
`GET /api/accounting/stock-vs-gl` and `/accounting/reports/stock-vs-gl` compare, per account mapped to a stock role, the stock value of the items resolving to it against the ledger balance, and open job-work value against the WIP open-orders account. It never provisions or seeds anything. Reconcile check `inventory_vs_gl` does the same inside `/admin/reconcile`.

## Rules the system enforces
- Posting names a role; a group maps it to an account; a line never names a stock account. (lib/accounting/account-roles-server.ts, lib/accounting/documents.ts)
- A tracked item cannot move stock while any required role of its group is unmapped. (lib/inventory/valuation.ts `loadItemCostInfo`)
- Each mapped account must match its role's allowed type, be Active and not a header. (lib/accounting/account-roles.ts `accountTypeError`, `roleAccountError`)
- Only roles the group type uses may be mapped on it. (lib/accounting/account-roles-server.ts `updateGroupMapping`)
- A remap of a stock role returns the reclass for confirmation and posts it before saving the mapping. (lib/accounting/account-roles-server.ts `planReclass`, `updateGroupMapping`)
- A shared work-in-progress account holding value cannot be remapped. (lib/accounting/account-roles-server.ts `planReclass`)
- A default group cannot be deleted; a group in use cannot be deleted; group names are unique. (lib/accounting/account-roles-server.ts)
- An item's group must be of the item's own type. (lib/accounting/account-roles-server.ts `prepareItemAccounting`)
- Production roles are required only with the Manufacturing module. (lib/accounting/account-roles.ts `requiredRoles`, `orgRoleScope`)
- Hand-entered journals cannot touch stock-role accounts. (lib/ledger.ts)
- Writes to posting groups and provisioning are admin-only (company_admin, super_admin). (app/api/accounting/posting-groups)
- Nothing is ever pushed to QuickBooks or Xero by provisioning. (lib/accounting/account-roles-server.ts)

## What it reads and writes
Reads and writes: `inventory_posting_groups`, `posting_group_accounts`, `accounts` (adds template accounts with `default_role`, `is_system_default`), `ap_items` (`posting_group_id`, three override fields, the scrap item), `organisations.inventory_template_version`, `journal_entries` and `journal_lines` (reclass). Reads for proof: `inventory_lots`, `inventory_movements`, `job_work_orders`, `job_work_receipts`.

## Screens and routes
Page: `/accounting/posting-groups` (Accounting, Setup). Item pages show the group read-only plus an admin override control.
Routes: `GET,POST /api/accounting/posting-groups`, `PATCH,DELETE /api/accounting/posting-groups/[id]`, `POST /api/accounting/posting-groups/provision`, `GET /api/accounting/stock-vs-gl`, `/api/inventory/items` and `/items/[id]` (save-time validation).

## Ask the user when…
- A posting is refused with "can't move stock yet: its posting group has no account for …": do not map accounts for the user. Ask which of their own accounts plays each role, or whether to use "Create missing default accounts" (it creates new accounts in their chart).
- Whether a new item belongs in the default group of its type or a special group, and whether its kind is stocked (tracked) or not.
- Before a remap of a stock role: explain that a reclass journal moves the old balance and ask the effective date and confirmation.
- Whether scrap sales should use the non-stock scrap item, rather than selling raw material as stock.
- When someone wants a stocked item to post to a different stock, sales or cost account than its group: that is an item override, only an admin may set it, and the account must be of the role's type. Ask whether remapping the whole group is what they mean instead.

## Never do / the system refuses
- Never post a line, journal or transfer to a stock-role account by hand. Use a goods receipt, bill with items, shipment, count, MO or job-work order.
- Never map an account of the wrong type (for example an Expense account to a stock role, an Income account to cost of sales).
- Never delete a default group, or a group items still use.
- Never remap a shared WIP open-orders account while it holds value.
- Never create accounts on the user's behalf without them asking; provisioning is an explicit admin action.
- Never assume a synced (QuickBooks or Xero) org will have these accounts in its own books: local accounts only.

## Known gaps, not built
- No separate Finance Admin permission; company_admin and super_admin do this work.
- The ledger guard that blocks hand-entered journals covers only accounts mapped through posting-group roles (and PayrollClearing). An item-level inventory override account is not treated as a control account there: `inventoryControlAccountIds` is defined but nothing calls it.
- Labour and overhead rates exist only on work centres; no per-item rates.

## Discrepancies
- CLAUDE.md says control-account protection also covers item-level inventory overrides (via `inventoryControlAccountIds`). The code does not use that function; only role-mapped accounts and the PayrollClearing subtype are guarded. Code wins.
- CLAUDE.md's 2026-09 text says native organisations get the 18-account template automatically; a later correction in the same file, confirmed in code (`ensureInventoryAccounting` always calls `withAccounts: false`), says accounts are created only on request for every organisation.
- CLAUDE.md says SCRAP_SALES is "on no group"; confirmed. It is in the role list (18 roles) but never mapped through a group.
