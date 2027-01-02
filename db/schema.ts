import { pgTable, text, varchar, integer, real, numeric, timestamp, boolean, jsonb, uuid, uniqueIndex, index, serial, date, primaryKey, smallint, bigint, type AnyPgColumn } from "drizzle-orm/pg-core";
import { relations, sql } from "drizzle-orm";

// =========================================================================
// ORGANISATIONS
// =========================================================================
export const organisations = pgTable("organisations", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  slug: varchar("slug", { length: 64 }).notNull().unique(),
  status: varchar("status", { length: 32 }).notNull().default("Active"),
  accountId: uuid("account_id").notNull(), // → crm_accounts.id (Phase 4: required; backfilled)
  groupId: uuid("group_id"), // → org_groups.id; NULL = standalone (not part of a Head Office group)
  classificationLevel: varchar("classification_level", { length: 32 }).notNull().default("customer"), // 'customer' | 'project'
  colRefSeq: integer("col_ref_seq").notNull().default(0),
  dateFormat: varchar("date_format", { length: 32 }).notNull().default("DD MMM YYYY"), // date format preference
  currency: varchar("currency", { length: 8 }).notNull().default("EUR"), // HOME/reporting currency
  multicurrencyEnabled: boolean("multicurrency_enabled").notNull().default(false), // allow foreign-currency entry
  fiscalYearStartMonth: integer("fiscal_year_start_month").notNull().default(1), // 1-12; e.g. 7 = July (Pakistan FY)
  bookCloseDate: varchar("book_close_date", { length: 16 }), // lock date — entries on/before are locked (except closing)
  logoUrl: text("logo_url"), // org logo URL
  displayName: varchar("display_name", { length: 255 }), // optional display name override
  // ── Company details printed on outbound business documents ───────────────
  // Invoices/POs/quotes must state who issued them, from where, under what tax
  // registration, and how to pay. Counterparties (customers/suppliers) already
  // carried these; the org itself did not.
  addressStreet: varchar("address_street", { length: 255 }),
  addressLine2: varchar("address_line2", { length: 255 }),
  addressCity: varchar("address_city", { length: 128 }),
  addressState: varchar("address_state", { length: 128 }),
  addressPostcode: varchar("address_postcode", { length: 32 }),
  addressCountry: varchar("address_country", { length: 64 }),
  // EDI (0139): ISO 3166-1 alpha-2 code beside the country name, and the org's GS1 GLN.
  addressCountryCode: varchar("address_country_code", { length: 2 }),
  gln: varchar("gln", { length: 13 }),
  // SSCC (0143): the GS1 Company Prefix the org's GS1 office assigned (never
  // invented here), its chosen extension digit, and the next serial reference.
  // The counter only goes UP, so an SSCC is never handed out twice.
  gs1CompanyPrefix: varchar("gs1_company_prefix", { length: 12 }),
  ssccExtensionDigit: smallint("sscc_extension_digit").notNull().default(0),
  ssccNextSerial: bigint("sscc_next_serial", { mode: "number" }).notNull().default(1),
  phone: varchar("phone", { length: 64 }),
  email: varchar("email", { length: 255 }),
  website: varchar("website", { length: 255 }),
  taxNumber: varchar("tax_number", { length: 64 }),            // VAT / GST / NTN
  registrationNumber: varchar("registration_number", { length: 64 }), // company reg no.
  // Remittance block — how to pay this invoice.
  bankName: varchar("bank_name", { length: 255 }),
  bankAccountName: varchar("bank_account_name", { length: 255 }),
  bankAccountNumber: varchar("bank_account_number", { length: 64 }),
  bankIban: varchar("bank_iban", { length: 64 }),
  bankSwift: varchar("bank_swift", { length: 32 }),
  bankBranch: varchar("bank_branch", { length: 255 }),
  documentTerms: text("document_terms"),   // T&Cs block
  documentFooter: text("document_footer"), // small print under the footer rule
  documentAccentColor: varchar("document_accent_color", { length: 16 }), // brand accent on printed docs
  stages: jsonb("stages"), // customisable collection stages array
  disabledRules: jsonb("disabled_rules").notNull().default([]), // automation rule IDs that are paused
  showPaymentHistory: boolean("show_payment_history").notNull().default(false), // show payment history tab on customer portal
  // Opt-OUT for QBO "Pay now" links in emails/PDFs/the customer portal.
  // Default true because the links are already self-gating: QBO only mints one
  // when the company has online payments enabled, so an org that can't take
  // online payments shows nothing regardless. This exists for the org that CAN
  // but would rather customers didn't self-pay.
  payLinksEnabled: boolean("pay_links_enabled").notNull().default(true),
  // Org-admin switches for AI connections (0126): off = no AI connection may
  // change / delete anything, whatever it was granted. Read on every MCP call.
  aiWritesEnabled: boolean("ai_writes_enabled").notNull().default(true),
  aiDeletesEnabled: boolean("ai_deletes_enabled").notNull().default(true),
  reportingEnabled: boolean("reporting_enabled").notNull().default(false), // enables the Reporting module in the sidebar
  // Which product modules this org has access to — see lib/modules.ts. Default
  // covers every pre-existing org (core AR/AP/Studio/Accounting); vertical
  // modules like "manufacturing" are opt-in, assigned by a platform admin.
  enabledModules: jsonb("enabled_modules").notNull().default(["receivables", "payables", "studio", "accounting"]),
  // Shows a Dyeing organisation as its own product (0184, lib/dyehouse-edition.ts): hides other module tabs. Platform admin sets it.
  dyehouseEdition: boolean("dyehouse_edition").notNull().default(false),
  // Version of the inventory-accounting seed template this org was provisioned
  // from (lib/accounting/account-roles.ts TEMPLATE_VERSION). null = not yet.
  inventoryTemplateVersion: integer("inventory_template_version"),
  // Cron run tracking — updated at the end of every cron execution
  lastCronRun:   timestamp("last_cron_run"),
  lastCronStats: jsonb("last_cron_stats"), // { escalated, emailsSent, skipped, errors[] }
  // White-label Phase 1: <subdomain>.primeaccountax.com resolves to this org
  // on pre-auth pages only (login, etc — see middleware.ts + app/login/page.tsx).
  // NULL = no custom subdomain, org just uses the default app.
  subdomain: varchar("subdomain", { length: 63 }),
  // Whose books are authoritative for this org — 'native' | 'qbo' | 'xero'.
  // Previously guessed two different, disagreeing ways: isSyncedOrg() (by
  // chart source) and detectProvider() (by which token exists) — they already
  // disagreed for one real tenant that holds a Xero token but keeps its books
  // natively. This column is the single explicit answer; see
  // lib/accounting/ledger-authority.ts. A platform admin sets it on
  // /admin/customers/[orgId]; it defaults to 'native' for a brand-new org.
  bookOfRecord: varchar("book_of_record", { length: 16 }).notNull().default("native"),
  // Payroll posting cadence for Resources/Timesheets (lib/payroll/pay-periods.ts).
  // NULL = not configured yet — "Post timesheets" falls back to asking the admin
  // for an explicit range every time. Each frequency uses only the one anchor it
  // actually needs; the others stay null for that org.
  payrollFrequency:          varchar("payroll_frequency", { length: 16 }),        // weekly | biweekly | semi_monthly | monthly
  payrollWeekEndDay:         integer("payroll_week_end_day"),                     // ISO weekday 1-7; weekly & biweekly
  payrollBiweeklyAnchor:     date("payroll_biweekly_anchor"),                     // one known period-end date; fixes which alternating week is week 1
  payrollSemimonthlyCutoff:  integer("payroll_semimonthly_cutoff"),               // day-of-month ending the first half (commonly 15)
  payrollMonthCutoff:        integer("payroll_month_cutoff"),                     // day-of-month; null = calendar month-end
  // How capacity is entered/shown (day | week | month). Storage stays hours/day — see lib/resources/capacity-unit.ts.
  capacityUnit:              varchar("capacity_unit", { length: 8 }).notNull().default("day"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  subdomainUnique: uniqueIndex("organisations_subdomain_unique").on(t.subdomain).where(sql`${t.subdomain} IS NOT NULL`),
}));
export type Organisation = typeof organisations.$inferSelect;

// Group Accounts — a Head Office / group spine that branch organisations map into.
// A group is a first-class entity (name, branding, joint-account view). Membership
// lives on organisations.group_id. head_office_org_id optionally designates which
// member acts as the operating Head Office (NULL = pure container group).
export const orgGroups = pgTable("org_groups", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: varchar("name", { length: 255 }).notNull(),
  headOfficeOrgId: uuid("head_office_org_id"), // → organisations.id; NULL = pure container
  currency: varchar("currency", { length: 8 }).notNull().default("EUR"),
  logoUrl: text("logo_url"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type OrgGroup = typeof orgGroups.$inferSelect;

// Group-level access — which users may see a Group Account's consolidated view.
// role: 'ho_manager' (full across the group) | 'ho_finance' (receivables across
// the group). Independent of a user's per-org membership in user_organisations,
// so a person can be a branch user AND hold Head-Office access here.
export const orgGroupUsers = pgTable("org_group_users", {
  id: uuid("id").defaultRandom().primaryKey(),
  groupId: uuid("group_id").notNull(), // → org_groups.id
  userId: uuid("user_id").notNull(),   // → users.id
  role: varchar("role", { length: 32 }).notNull().default("ho_finance"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type OrgGroupUser = typeof orgGroupUsers.$inferSelect;

// =========================================================================
// REPS — defined before users so users can FK to reps
// =========================================================================
export const reps = pgTable("reps", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }).notNull(),
  email: varchar("email", { length: 255 }),
  tier: varchar("tier", { length: 16 }).notNull().default("rep"), // 'rep' | 'rd' | 'ed'
  managerId: uuid("manager_id").references((): any => reps.id, { onDelete: "set null" }), // ED/RD this rep reports to
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type Rep = typeof reps.$inferSelect;

// =========================================================================
// REGIONS — defined before customers/projects
// =========================================================================
export const regions = pgTable("regions", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }).notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Org-managed country list — same shape and lifecycle as regions: created by
// the org in Settings → Team, assigned to customers/projects, bulk
// reclassifiable. Replaces the old free-text country field.
export const countries = pgTable("countries", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }).notNull(),
  // EDI (0139): the ISO 3166-1 code this name means, so a party picking from the list gets a code.
  isoCode: varchar("iso_code", { length: 2 }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ orgIdx: index("countries_org_idx").on(t.orgId) }));
export type Country = typeof countries.$inferSelect;
export type Region = typeof regions.$inferSelect;

// =========================================================================
// USER → ORGANISATION membership (many-to-many)
// =========================================================================
export const userOrganisations = pgTable("user_organisations", {
  id:     uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  orgId:  uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  role:   varchar("role", { length: 32 }).notNull().default("company_user"),
  // The custom role this member holds (org_roles). NULL = their built-in role.
  // When set, `role` above holds that custom role's base access type, so every
  // existing company_admin/company_user/rep/employee check keeps working.
  roleId: uuid("role_id").references((): any => orgRoles.id, { onDelete: "set null" }),
  // 0186, 0193: the job or jobs ("store+buyer") they do in the dye house (lib/dyeing/work-roles.ts). Chooses what they see first, never what they may do.
  workRole: varchar("work_role", { length: 160 }),
});
export type UserOrganisation = typeof userOrganisations.$inferSelect;

// Custom roles an org admin defines (lib/roles.ts is the rule set). Built-in
// roles are code, not rows. `modules` maps a ModuleKey to "view" | "edit";
// a module absent from the map is not open to the role.
export const orgRoles = pgTable("org_roles", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:        varchar("name", { length: 60 }).notNull(),
  baseRole:    varchar("base_role", { length: 32 }).notNull(),
  modules:     jsonb("modules").$type<Record<string, string>>().notNull().default({}),
  peopleScope: varchar("people_scope", { length: 16 }).notNull().default("self"),
  // 0192, 0193: "dyehouse:<job>+<job>" on the role made for one or more dye house jobs (lib/dyeing/user-access.ts). NULL = made by hand.
  preset:      varchar("preset", { length: 160 }),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
  updatedAt:   timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  presetUq: uniqueIndex("org_roles_org_preset_unique").on(t.orgId, t.preset).where(sql`${t.preset} is not null`),
  // The real guard is org_roles_org_name_unique on (org_id, lower(name)) in
  // migration 0130 — this drizzle version can't declare an expression index.
  orgIdx: index("org_roles_org_idx").on(t.orgId),
}));
export type OrgRoleRow = typeof orgRoles.$inferSelect;

// =========================================================================
// USERS
// =========================================================================
export const users = pgTable("users", {
  id: uuid("id").defaultRandom().primaryKey(),
  email: varchar("email", { length: 255 }).notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  name: varchar("name", { length: 255 }).notNull(),
  role: varchar("role", { length: 32 }).notNull().default("company_user"),
  orgId: uuid("org_id").references(() => organisations.id, { onDelete: "cascade" }),
  repId: uuid("rep_id").references(() => reps.id, { onDelete: "set null" }),
  status: varchar("status", { length: 32 }).notNull().default("Active"),
  resetToken: text("reset_token"),
  resetTokenExpiry: timestamp("reset_token_expiry"),
  schedulingUrl: text("scheduling_url"), // rep's Calendly (or similar) booking link
  // TOTP multi-factor auth (currently enforced for super_admins who enrol).
  // mfaSecret is encrypted at rest (lib/crypto); recovery codes are bcrypt-hashed.
  mfaEnabled: boolean("mfa_enabled").notNull().default(false),
  mfaSecret: text("mfa_secret"),
  mfaRecoveryCodes: jsonb("mfa_recovery_codes").$type<string[]>().default([]),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const sessions = pgTable("sessions", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  expiresAt: timestamp("expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// =========================================================================
// PENDING REGISTRATIONS — self-service signup before payment
// =========================================================================
export const pendingRegistrations = pgTable("pending_registrations", {
  id:               uuid("id").defaultRandom().primaryKey(),
  companyName:      varchar("company_name",  { length: 255 }).notNull(),
  adminName:        varchar("admin_name",    { length: 255 }).notNull(),
  adminEmail:       varchar("admin_email",   { length: 255 }).notNull(),
  otp:              varchar("otp",           { length: 6 }).notNull(),
  otpExpiry:        timestamp("otp_expiry").notNull(),
  emailVerified:    boolean("email_verified").notNull().default(false),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSessionId:  text("stripe_session_id"),
  // 'pending' | 'email_verified' | 'paid' | 'completed'
  status:           varchar("status", { length: 32 }).notNull().default("pending"),
  createdAt:        timestamp("created_at").notNull().defaultNow(),
});
export type PendingRegistration = typeof pendingRegistrations.$inferSelect;

// =========================================================================
// SUBSCRIPTIONS — Stripe billing per org
// =========================================================================
export const subscriptions = pgTable("subscriptions", {
  id:                     uuid("id").defaultRandom().primaryKey(),
  orgId:                  uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  stripeCustomerId:       text("stripe_customer_id"),
  stripeSubscriptionId:   text("stripe_subscription_id"),
  stripePriceId:          text("stripe_price_id"),
  status:                 varchar("status", { length: 32 }).notNull().default("active"),
  // 'active' | 'trialing' | 'past_due' | 'cancelled' | 'unpaid' | 'incomplete' | 'incomplete_expired'
  currentPeriodStart:     timestamp("current_period_start"),
  currentPeriodEnd:       timestamp("current_period_end"),
  cancelAt:               timestamp("cancel_at"),
  cancelAtPeriodEnd:      boolean("cancel_at_period_end").notNull().default(false),
  trialEnd:               timestamp("trial_end"),
  billingEmail:           varchar("billing_email", { length: 255 }),
  planName:               varchar("plan_name", { length: 128 }),
  planAmount:             integer("plan_amount"),         // amount in pence/cents
  planInterval:           varchar("plan_interval", { length: 16 }), // 'month' | 'year'
  planCurrency:           varchar("plan_currency", { length: 8 }),
  lastPaymentStatus:      varchar("last_payment_status", { length: 32 }), // 'paid' | 'failed' | null
  lastPaymentAmount:      integer("last_payment_amount"),
  lastPaymentDate:        timestamp("last_payment_date"),
  paymentMethodBrand:     varchar("payment_method_brand", { length: 32 }), // 'visa' | 'mastercard' etc
  paymentMethodLast4:     varchar("payment_method_last4", { length: 4 }),
  stripeUpdatedAt:        timestamp("stripe_updated_at"), // last time Stripe data was synced
  createdAt:              timestamp("created_at").notNull().defaultNow(),
  // ── Hybrid billing ─────────────────────────────────────────────────────
  // 'stripe' = auto-managed by Stripe webhooks
  // 'manual' = Super Admin controlled (bank transfer, offline payment, etc.)
  source:              varchar("source", { length: 16 }).notNull().default("stripe"),
  manualExpiresAt:     timestamp("manual_expires_at"),
  manualPaymentStatus: varchar("manual_payment_status", { length: 32 }),
  manualInvoiceRef:    varchar("manual_invoice_ref", { length: 128 }),
  manualNotes:         text("manual_notes"),
  managedByAdminId:    uuid("managed_by_admin_id").references(() => users.id, { onDelete: "set null" }),
  managedAt:           timestamp("managed_at"),
}, (t) => ({
  idx_subscriptions_org_id: index("idx_subscriptions_org_id").on(t.orgId),
}));
export type Subscription = typeof subscriptions.$inferSelect;

// =========================================================================
// CANCELLATION REQUESTS
// =========================================================================
export const cancellationRequests = pgTable("cancellation_requests", {
  id:                       uuid("id").defaultRandom().primaryKey(),
  organizationId:           uuid("organization_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  stripeCustomerId:         text("stripe_customer_id"),
  stripeSubscriptionId:     text("stripe_subscription_id"),
  requestedByUserId:        uuid("requested_by_user_id").references(() => users.id, { onDelete: "set null" }),
  requestedByEmail:         varchar("requested_by_email", { length: 255 }),
  reason:                   text("reason"),
  // 'pending' | 'approved' | 'rejected' | 'cancelled'
  status:                   varchar("status", { length: 32 }).notNull().default("pending"),
  requestedAt:              timestamp("requested_at").notNull().defaultNow(),
  reviewedAt:               timestamp("reviewed_at"),
  reviewedByAdminId:        uuid("reviewed_by_admin_id").references(() => users.id, { onDelete: "set null" }),
  // 'immediate' | '30_days' | '60_days' | '90_days' | 'period_end' | 'rejected'
  adminDecision:            varchar("admin_decision", { length: 32 }),
  cancellationEffectiveDate: timestamp("cancellation_effective_date"),
  internalNotes:            text("internal_notes"),
  stripeActionStatus:       varchar("stripe_action_status", { length: 32 }), // 'pending' | 'applied' | 'failed'
  createdAt:                timestamp("created_at").notNull().defaultNow(),
  updatedAt:                timestamp("updated_at").notNull().defaultNow(),
});
export type CancellationRequest = typeof cancellationRequests.$inferSelect;

// =========================================================================
// LANDING PAGE REQUESTS / LEADS
// =========================================================================
export const landingPageRequests = pgTable("landing_page_requests", {
  id:               uuid("id").defaultRandom().primaryKey(),
  fullName:         varchar("full_name", { length: 255 }).notNull(),
  companyName:      varchar("company_name", { length: 255 }),
  email:            varchar("email", { length: 255 }).notNull(),
  phone:            varchar("phone", { length: 64 }),
  country:          varchar("country", { length: 100 }),
  companySize:      varchar("company_size", { length: 64 }),
  interestedService: varchar("interested_service", { length: 128 }),
  message:          text("message"),
  source:           varchar("source", { length: 64 }).notNull().default("landing_page"),
  // 'new' | 'contacted' | 'qualified' | 'converted' | 'rejected' | 'archived'
  status:           varchar("status", { length: 32 }).notNull().default("new"),
  accountId:        uuid("account_id").notNull(), // → crm_accounts.id (Phase 4: required; backfilled)
  assignedToAdminId: uuid("assigned_to_admin_id").references(() => users.id, { onDelete: "set null" }),
  adminNotes:       text("admin_notes"),
  utmSource:        varchar("utm_source", { length: 128 }),
  utmMedium:        varchar("utm_medium", { length: 128 }),
  utmCampaign:      varchar("utm_campaign", { length: 128 }),
  campaignId:       uuid("campaign_id"), // → crm_campaigns.id (attribution; soft link)
  // Unified pipeline: a lead carries its own deal value once it reaches a deal
  // stage (proposal+). Replaces the separate opportunities object. Major units.
  value:            integer("value"),
  dealCurrency:     varchar("deal_currency", { length: 3 }),
  expectedCloseDate: timestamp("expected_close_date"),
  createdAt:        timestamp("created_at").notNull().defaultNow(),
  updatedAt:        timestamp("updated_at").notNull().defaultNow(),
});
export type LandingPageRequest = typeof landingPageRequests.$inferSelect;

// =========================================================================
// LEAD NOTES (threaded chat per lead — platform admin only)
// =========================================================================
export const leadNotes = pgTable("lead_notes", {
  id:        uuid("id").defaultRandom().primaryKey(),
  leadId:    uuid("lead_id").notNull().references(() => landingPageRequests.id, { onDelete: "cascade" }),
  authorId:  uuid("author_id").references(() => users.id, { onDelete: "set null" }),
  authorName: varchar("author_name", { length: 255 }).notNull(),
  body:      text("body").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type LeadNote = typeof leadNotes.$inferSelect;

// =========================================================================
// LEAD EMAIL TEMPLATES (platform admin — reusable lead outreach templates)
// =========================================================================
export const leadEmailTemplates = pgTable("lead_email_templates", {
  id:        uuid("id").defaultRandom().primaryKey(),
  name:      varchar("name", { length: 255 }).notNull(),
  subject:   varchar("subject", { length: 500 }).notNull(),
  body:      text("body").notNull(),
  stage:     varchar("stage", { length: 32 }),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type LeadEmailTemplate = typeof leadEmailTemplates.$inferSelect;

// =========================================================================
// LEAD TASKS (follow-up tasks per lead — platform admin only)
// =========================================================================
export const leadTasks = pgTable("lead_tasks", {
  id:          uuid("id").defaultRandom().primaryKey(),
  // Account-scoped: a task belongs to a company. leadId is optional (kept for the
  // lead cockpit + back-compat); accountId is the durable owner so tasks work for
  // any company — including customers with no lead record.
  leadId:      uuid("lead_id").references(() => landingPageRequests.id, { onDelete: "cascade" }),
  accountId:   uuid("account_id"),
  title:       varchar("title", { length: 500 }).notNull(),
  dueDate:     timestamp("due_date"),
  assignedTo:  uuid("assigned_to").references(() => users.id, { onDelete: "set null" }),
  createdBy:   uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  completedAt: timestamp("completed_at"),
  // Richer tasks (P2): priority drives queue ordering; type drives the icon.
  priority:    varchar("priority", { length: 12 }).notNull().default("normal"), // low | normal | high
  type:        varchar("type", { length: 16 }).notNull().default("todo"),       // todo | call | email | follow_up
  createdAt:   timestamp("created_at").notNull().defaultNow(),
});
export type LeadTask = typeof leadTasks.$inferSelect;

// =========================================================================
// EMAIL SEQUENCES (drip campaigns for leads — platform admin only)
// =========================================================================
export const leadSequences = pgTable("lead_sequences", {
  id:          uuid("id").defaultRandom().primaryKey(),
  name:        varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  isActive:    boolean("is_active").notNull().default(true),
  createdBy:   uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
  updatedAt:   timestamp("updated_at").notNull().defaultNow(),
});
export type LeadSequence = typeof leadSequences.$inferSelect;

export const leadSequenceSteps = pgTable("lead_sequence_steps", {
  id:         uuid("id").defaultRandom().primaryKey(),
  sequenceId: uuid("sequence_id").notNull().references(() => leadSequences.id, { onDelete: "cascade" }),
  stepNumber: integer("step_number").notNull(),
  delayDays:  integer("delay_days").notNull().default(1),
  subject:    varchar("subject", { length: 500 }).notNull(),
  body:       text("body").notNull(),
});
export type LeadSequenceStep = typeof leadSequenceSteps.$inferSelect;

export const leadSequenceEnrollments = pgTable("lead_sequence_enrollments", {
  id:          uuid("id").defaultRandom().primaryKey(),
  leadId:      uuid("lead_id").notNull().references(() => landingPageRequests.id, { onDelete: "cascade" }),
  sequenceId:  uuid("sequence_id").notNull().references(() => leadSequences.id, { onDelete: "cascade" }),
  status:      varchar("status", { length: 50 }).notNull().default("active"),
  enrolledAt:  timestamp("enrolled_at").notNull().defaultNow(),
  enrolledBy:  uuid("enrolled_by").references(() => users.id, { onDelete: "set null" }),
  completedAt: timestamp("completed_at"),
});
export type LeadSequenceEnrollment = typeof leadSequenceEnrollments.$inferSelect;

export const leadSequenceSends = pgTable("lead_sequence_sends", {
  id:           uuid("id").defaultRandom().primaryKey(),
  enrollmentId: uuid("enrollment_id").notNull().references(() => leadSequenceEnrollments.id, { onDelete: "cascade" }),
  stepId:       uuid("step_id").notNull().references(() => leadSequenceSteps.id, { onDelete: "cascade" }),
  scheduledAt:  timestamp("scheduled_at").notNull(),
  sentAt:       timestamp("sent_at"),
  status:       varchar("status", { length: 50 }).notNull().default("pending"),
  errorMessage: text("error_message"),
});
export type LeadSequenceSend = typeof leadSequenceSends.$inferSelect;

// =========================================================================
// GUIDE PAGES (editable in-app help — one row per guide: 'customer' | 'admin')
// =========================================================================
export const guidePages = pgTable("guide_pages", {
  id:        uuid("id").defaultRandom().primaryKey(),
  key:       varchar("key", { length: 32 }).notNull().unique(), // 'customer' | 'admin'
  title:     varchar("title", { length: 255 }).notNull(),
  subtitle:  text("subtitle"),
  sections:  jsonb("sections").notNull().default([]), // GuideSection[] (icon stored as name)
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
});
export type GuidePage = typeof guidePages.$inferSelect;

// =========================================================================
// OPPORTUNITIES / DEALS (admin sales pipeline — admin.primeaccountax.com)
// A deal sits on a Lead (landing_page_requests) and, once won, can link to the
// billing organisation. Value is stored in MAJOR currency units (e.g. 5000 = €5,000).
// =========================================================================
export const opportunities = pgTable("opportunities", {
  id:               uuid("id").defaultRandom().primaryKey(),
  leadId:           uuid("lead_id").references(() => landingPageRequests.id, { onDelete: "set null" }),
  orgId:            uuid("org_id").references(() => organisations.id, { onDelete: "set null" }),
  accountId:        uuid("account_id").notNull(), // → crm_accounts.id (Phase 4: required; backfilled)
  title:            varchar("title", { length: 255 }).notNull(),
  value:            integer("value").notNull().default(0),
  currency:         varchar("currency", { length: 3 }).notNull().default("USD"),
  confidence:       integer("confidence").notNull().default(50), // 0-100
  stage:            varchar("stage", { length: 40 }).notNull().default("discovery"),
  status:           varchar("status", { length: 20 }).notNull().default("open"), // open | won | lost
  expectedCloseDate: timestamp("expected_close_date"),
  wonAt:            timestamp("won_at"),
  lostAt:           timestamp("lost_at"),
  lostReason:       text("lost_reason"),
  ownerId:          uuid("owner_id").references(() => users.id, { onDelete: "set null" }),
  createdBy:        uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  // Billing link — the deal's own record of what was invoiced (single source of
  // truth on the deal; Stripe remains the source of truth for the money itself).
  stripeInvoiceId:  varchar("stripe_invoice_id", { length: 255 }),
  invoiceUrl:       text("invoice_url"),
  invoiceTotal:     integer("invoice_total"),   // smallest unit (cents)
  invoiceCurrency:  varchar("invoice_currency", { length: 3 }),
  invoiceStatus:    varchar("invoice_status", { length: 20 }), // open | paid | void | ...
  invoicedAt:       timestamp("invoiced_at"),
  createdAt:        timestamp("created_at").notNull().defaultNow(),
  updatedAt:        timestamp("updated_at").notNull().defaultNow(),
});
export type Opportunity = typeof opportunities.$inferSelect;

// =========================================================================
// LEAD CONTACTS (people belonging to a Lead/company — the CRM relational spine)
// =========================================================================
export const leadContacts = pgTable("lead_contacts", {
  id:        uuid("id").defaultRandom().primaryKey(),
  leadId:    uuid("lead_id").notNull().references(() => landingPageRequests.id, { onDelete: "cascade" }),
  name:      varchar("name", { length: 255 }).notNull(),
  email:     varchar("email", { length: 255 }),
  phone:     varchar("phone", { length: 64 }),
  title:     varchar("title", { length: 255 }),
  isPrimary: boolean("is_primary").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});
export type LeadContact = typeof leadContacts.$inferSelect;

// =========================================================================
// CRM ACCOUNTS (the company spine — one row per real company, whole lifecycle)
// Everything (leads, contacts, opportunities, the billing org, subscription)
// links to this. matchKey enforces dedup (domain → normalized name → email).
// =========================================================================
export const crmAccounts = pgTable("crm_accounts", {
  id:              uuid("id").defaultRandom().primaryKey(),
  // Human-friendly sequential reference (display: PA-00001). Auto-assigned by the
  // DB sequence on insert; the canonical, patterned Organisation/Account ID.
  refSeq:          serial("ref_seq"),
  name:            varchar("name", { length: 255 }).notNull(),
  matchKey:        varchar("match_key", { length: 255 }).notNull().unique(),
  domain:          varchar("domain", { length: 255 }),
  billingEmail:    varchar("billing_email", { length: 255 }),
  phone:           varchar("phone", { length: 64 }),
  country:         varchar("country", { length: 100 }),
  industry:        varchar("industry", { length: 128 }),
  // lead | prospect | qualified | customer | churned | archived
  lifecycleStage:  varchar("lifecycle_stage", { length: 32 }).notNull().default("lead"),
  organisationId:  uuid("organisation_id").references(() => organisations.id, { onDelete: "set null" }),
  stripeCustomerId: text("stripe_customer_id"),
  ownerAdminId:    uuid("owner_admin_id").references(() => users.id, { onDelete: "set null" }),
  status:          varchar("status", { length: 20 }).notNull().default("active"),
  // Set when the first invoice/subscription is created — flips a Won deal out of
  // the Accounts action-queue and into the Customers book (the "billed" trigger).
  firstInvoicedAt: timestamp("first_invoiced_at"),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
  updatedAt:       timestamp("updated_at").notNull().defaultNow(),
});
export type CrmAccount = typeof crmAccounts.$inferSelect;

// =========================================================================
// CRM ACTIVITIES — the durable, typed activity timeline (admin portal).
// One row per event on an account: email sent/received, call logged, note,
// task created/completed, status/stage change, sequence enrolled/sent, deal
// created/moved, invoice issued, payment received, account created, owner set.
// This is the single source of truth for "what happened" on a company — the
// Account 360 timeline reads from here. Write via lib/admin/activities.logActivity.
// =========================================================================
export const crmActivities = pgTable("crm_activities", {
  id:            uuid("id").defaultRandom().primaryKey(),
  accountId:     uuid("account_id").references(() => crmAccounts.id, { onDelete: "cascade" }),
  leadId:        uuid("lead_id"),         // soft link (no FK — leads may be pruned)
  orgId:         uuid("org_id"),          // soft link
  opportunityId: uuid("opportunity_id"),  // soft link
  // email_sent | email_received | call_logged | note_added | task_created |
  // task_completed | status_changed | sequence_enrolled | sequence_sent |
  // deal_created | deal_moved | invoice_issued | payment_received |
  // account_created | owner_assigned | customer_activated
  type:          varchar("type", { length: 40 }).notNull(),
  title:         varchar("title", { length: 300 }).notNull(),
  body:          text("body"),
  meta:          jsonb("meta"),           // type-specific extras (amounts, ids, links)
  actorId:       uuid("actor_id"),        // admin who did it (null = system/automation)
  actorName:     varchar("actor_name", { length: 255 }),
  occurredAt:    timestamp("occurred_at").notNull().defaultNow(),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
});
export type CrmActivity = typeof crmActivities.$inferSelect;

// =========================================================================
// CRM EMAILS — durable, threaded email store (admin portal). Every outbound
// 1:1 / sequence email and every captured inbound reply is persisted here and
// linked to its account, so the conversation lives in the CRM (not just the
// mailbox). Threaded by a normalized-subject key + RFC Message-ID / In-Reply-To.
// =========================================================================
export const crmEmails = pgTable("crm_emails", {
  id:            uuid("id").defaultRandom().primaryKey(),
  accountId:     uuid("account_id").references(() => crmAccounts.id, { onDelete: "cascade" }),
  leadId:        uuid("lead_id"),   // soft link
  orgId:         uuid("org_id"),    // soft link
  direction:     varchar("direction", { length: 8 }).notNull(),   // outbound | inbound
  threadKey:     varchar("thread_key", { length: 255 }).notNull(), // normalized subject (groups a conversation)
  messageId:     varchar("message_id", { length: 998 }),           // RFC Message-ID (dedup)
  inReplyTo:     varchar("in_reply_to", { length: 998 }),
  fromAddr:      varchar("from_addr", { length: 320 }).notNull(),
  toAddr:        text("to_addr").notNull(),
  cc:            text("cc"),
  subject:       varchar("subject", { length: 500 }),
  snippet:       varchar("snippet", { length: 500 }),
  bodyHtml:      text("body_html"),
  bodyText:      text("body_text"),
  mailboxUserId: uuid("mailbox_user_id"), // the admin mailbox involved
  occurredAt:    timestamp("occurred_at").notNull().defaultNow(), // sent/received time
  createdAt:     timestamp("created_at").notNull().defaultNow(),
});
export type CrmEmail = typeof crmEmails.$inferSelect;

// =========================================================================
// CRM CAMPAIGNS — first-class marketing campaigns + attribution. A lead is
// attributed to a campaign when its utm_campaign / utm_source / source matches
// the campaign's utmKey (or by manual assignment). Powers source/campaign ROI.
// =========================================================================
export const crmCampaigns = pgTable("crm_campaigns", {
  id:        uuid("id").defaultRandom().primaryKey(),
  name:      varchar("name", { length: 200 }).notNull(),
  channel:   varchar("channel", { length: 32 }).notNull().default("other"), // email | ads | social | event | referral | content | other
  utmKey:    varchar("utm_key", { length: 120 }),  // matched against utm_campaign / utm_source / source
  status:    varchar("status", { length: 16 }).notNull().default("active"),  // active | ended
  startDate: varchar("start_date", { length: 16 }),
  endDate:   varchar("end_date", { length: 16 }),
  budget:    integer("budget"),       // minor units (optional)
  notes:     text("notes"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type CrmCampaign = typeof crmCampaigns.$inferSelect;

// =========================================================================
// FORECAST SNAPSHOTS — a daily point-in-time capture of pipeline & funnel
// metrics, so leaders can see TRENDS (is pipeline growing? win rate moving?).
// One row per day (idempotent re-capture). Written by the forecast cron.
// =========================================================================
export const forecastSnapshots = pgTable("forecast_snapshots", {
  id:               uuid("id").defaultRandom().primaryKey(),
  snapshotDate:     varchar("snapshot_date", { length: 16 }).notNull(), // YYYY-MM-DD
  openPipeline:     integer("open_pipeline").notNull().default(0),       // major units
  weightedPipeline: integer("weighted_pipeline").notNull().default(0),
  wonValue:         integer("won_value").notNull().default(0),
  openDeals:        integer("open_deals").notNull().default(0),
  customers:        integer("customers").notNull().default(0),
  activeLeads:      integer("active_leads").notNull().default(0),
  mrr:              integer("mrr").notNull().default(0),                 // minor units
  byStage:          jsonb("by_stage"),
  createdAt:        timestamp("created_at").notNull().defaultNow(),
});
export type ForecastSnapshot = typeof forecastSnapshots.$inferSelect;

// =========================================================================
// CRM QUOTES (CPQ) — a priced proposal for an account/deal with line items.
// Lives in the CRM; an accepted quote can be converted into a Stripe invoice
// via the existing billing flow. Amounts in MINOR units (cents).
// =========================================================================
export const crmQuotes = pgTable("crm_quotes", {
  id:            uuid("id").defaultRandom().primaryKey(),
  refSeq:        serial("ref_seq"), // display: Q-00001
  accountId:     uuid("account_id").references(() => crmAccounts.id, { onDelete: "cascade" }),
  opportunityId: uuid("opportunity_id"), // soft link
  orgId:         uuid("org_id"),         // soft link
  status:        varchar("status", { length: 16 }).notNull().default("draft"), // draft|sent|accepted|declined|expired
  currency:      varchar("currency", { length: 3 }).notNull().default("USD"),
  lineItems:     jsonb("line_items").notNull().default([]), // [{description, qty, unitPrice}]
  subtotal:      integer("subtotal").notNull().default(0),
  total:         integer("total").notNull().default(0),
  validUntil:    varchar("valid_until", { length: 16 }),
  notes:         text("notes"),
  invoiceId:     varchar("invoice_id", { length: 255 }), // set when converted to a Stripe invoice
  createdBy:     uuid("created_by"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
  updatedAt:     timestamp("updated_at").notNull().defaultNow(),
});
export type CrmQuote = typeof crmQuotes.$inferSelect;

// =========================================================================
// CATALOG ITEMS (reusable products/services for invoices — admin portal)
// =========================================================================
export const catalogItems = pgTable("catalog_items", {
  id:          uuid("id").defaultRandom().primaryKey(),
  name:        varchar("name", { length: 255 }).notNull(),
  description: text("description"),
  unitAmount:  integer("unit_amount").notNull().default(0), // smallest unit (cents)
  currency:    varchar("currency", { length: 3 }).notNull().default("eur"),
  taxRate:     integer("tax_rate"), // optional %, basis points not needed yet
  active:      boolean("active").notNull().default(true),
  createdBy:   uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
  updatedAt:   timestamp("updated_at").notNull().defaultNow(),
});
export type CatalogItem = typeof catalogItems.$inferSelect;

// =========================================================================
// STRIPE WEBHOOK EVENTS (idempotency guard + audit/replay of webhooks)
// =========================================================================
export const stripeWebhookEvents = pgTable("stripe_webhook_events", {
  id:            uuid("id").defaultRandom().primaryKey(),
  stripeEventId: varchar("stripe_event_id", { length: 255 }).notNull().unique(),
  eventType:     varchar("event_type", { length: 100 }).notNull(),
  status:        varchar("status", { length: 20 }).notNull().default("processing"), // processing | processed | error
  error:         text("error"),
  payload:       jsonb("payload"),
  receivedAt:    timestamp("received_at").notNull().defaultNow(),
  processedAt:   timestamp("processed_at"),
});
export type StripeWebhookEvent = typeof stripeWebhookEvents.$inferSelect;

// =========================================================================
// ADMIN EMAIL ACCOUNTS (per platform-admin mailbox — IMAP/SMTP, admin portal)
// Each admin connects their own @primeaccountax.com mailbox to send/receive
// inside the portal. The password is encrypted at rest via lib/crypto.
// =========================================================================
export const adminEmailAccounts = pgTable("admin_email_accounts", {
  id:           uuid("id").defaultRandom().primaryKey(),
  userId:       uuid("user_id").notNull().unique().references(() => users.id, { onDelete: "cascade" }),
  emailAddress: varchar("email_address", { length: 255 }).notNull(),
  fromName:     varchar("from_name", { length: 255 }),
  imapHost:     varchar("imap_host", { length: 255 }).notNull(),
  imapPort:     integer("imap_port").notNull().default(993),
  smtpHost:     varchar("smtp_host", { length: 255 }).notNull(),
  smtpPort:     integer("smtp_port").notNull().default(465),
  username:     varchar("username", { length: 255 }).notNull(),
  passwordEnc:  text("password_enc").notNull(), // AES-256-GCM via lib/crypto
  status:       varchar("status", { length: 20 }).notNull().default("connected"), // connected | error
  lastError:    text("last_error"),
  lastCheckedAt: timestamp("last_checked_at"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
});
export type AdminEmailAccount = typeof adminEmailAccounts.$inferSelect;

// =========================================================================
// BILLING AUDIT LOG
// =========================================================================
export const billingAuditLogs = pgTable("billing_audit_logs", {
  id:                     uuid("id").defaultRandom().primaryKey(),
  organizationId:         uuid("organization_id").references(() => organisations.id, { onDelete: "set null" }),
  cancellationRequestId:  uuid("cancellation_request_id").references(() => cancellationRequests.id, { onDelete: "set null" }),
  actorUserId:            uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
  actorRole:              varchar("actor_role", { length: 32 }),
  action:                 varchar("action", { length: 64 }).notNull(), // e.g. 'cancellation_requested' | 'cancellation_approved' | 'subscription_reactivated'
  previousStatus:         varchar("previous_status", { length: 32 }),
  newStatus:              varchar("new_status", { length: 32 }),
  stripeEventId:          varchar("stripe_event_id", { length: 128 }),
  stripeActionStatus:     varchar("stripe_action_status", { length: 32 }),
  metadata:               jsonb("metadata"),
  createdAt:              timestamp("created_at").notNull().defaultNow(),
});
export type BillingAuditLog = typeof billingAuditLogs.$inferSelect;

// =========================================================================
// TEMPORARY ACCESS REQUESTS
// =========================================================================
export const tempAccessRequests = pgTable("temp_access_requests", {
  id:                  uuid("id").defaultRandom().primaryKey(),
  orgId:               uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  requestedByUserId:   uuid("requested_by_user_id").references(() => users.id, { onDelete: "set null" }),
  requestedByEmail:    varchar("requested_by_email", { length: 255 }),
  reason:              text("reason"),
  // 'pending' | 'approved' | 'rejected'
  status:              varchar("status", { length: 32 }).notNull().default("pending"),
  reviewedByAdminId:   uuid("reviewed_by_admin_id").references(() => users.id, { onDelete: "set null" }),
  reviewedAt:          timestamp("reviewed_at"),
  expiresAt:           timestamp("expires_at"),   // set by admin on approval
  adminNotes:          text("admin_notes"),
  createdAt:           timestamp("created_at").notNull().defaultNow(),
  updatedAt:           timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  idx_temp_access_org_id: index("idx_temp_access_org_id").on(t.orgId),
}));
export type TempAccessRequest = typeof tempAccessRequests.$inferSelect;

// =========================================================================
// CUSTOMERS
// =========================================================================
export const customers = pgTable("customers", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }).notNull(),
  code: varchar("code", { length: 64 }).notNull(),
  country: varchar("country", { length: 64 }),
  currency: varchar("currency", { length: 8 }).notNull().default("EUR"),
  paymentTerms: integer("payment_terms").notNull().default(30),
  taxNumber: varchar("tax_number", { length: 64 }),
  riskRating: varchar("risk_rating", { length: 16 }).notNull().default("Low"),
  status: varchar("status", { length: 32 }).notNull().default("Active"),
  creditLimit: real("credit_limit"),
  accountOwnerId: uuid("account_owner_id").references(() => users.id),
  collectionOwnerId: uuid("collection_owner_id").references(() => users.id),
  repId: uuid("rep_id").references(() => reps.id, { onDelete: "set null" }),
  regionId: uuid("region_id").references(() => regions.id, { onDelete: "set null" }),
  countryId: uuid("country_id").references(() => countries.id, { onDelete: "set null" }),
  notes: text("notes"),
  paymentMethod: varchar("payment_method", { length: 64 }),
  phone: varchar("phone", { length: 64 }),
  mobile: varchar("mobile", { length: 64 }),
  email: varchar("email", { length: 255 }),
  website: varchar("website", { length: 255 }),
  firstName: varchar("first_name", { length: 128 }),
  lastName: varchar("last_name", { length: 128 }),
  companyName: varchar("company_name", { length: 255 }),
  addressStreet: varchar("address_street", { length: 255 }),
  addressLine2: varchar("address_line2", { length: 255 }),
  addressCity: varchar("address_city", { length: 128 }),
  addressState: varchar("address_state", { length: 128 }),
  addressPostcode: varchar("address_postcode", { length: 32 }),
  qboId: varchar("qbo_id", { length: 64 }),
  xeroId: varchar("xero_id", { length: 64 }),   // Xero ContactID
  sageIntacctId: varchar("sage_intacct_id", { length: 64 }), // Sage Intacct CUSTOMERID
  chaseByProject: boolean("chase_by_project").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  // code is unique within an org — two orgs can share the same QBO customer code
  orgCodeUnique: uniqueIndex("customers_org_code_unique").on(t.orgId, t.code),
}));

// =========================================================================
// PARTIES — the one physical table behind both `customers` (Receivables)
// and `apSuppliers` (Payables), added in migration 0079_unify_parties.sql.
// `customers`/`apSuppliers` above are now compatibility VIEWS over this
// table (INSTEAD OF triggers keep INSERT/UPDATE/DELETE/.returning() working
// exactly as before) — every existing query against those two tables is
// unaffected and does not need to change. New code that genuinely needs to
// treat a customer and a supplier the same way (e.g. a cross-module "party"
// picker) should query `parties` directly, filtering on `partyType`.
// =========================================================================
export const parties = pgTable("parties", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyType: varchar("party_type", { length: 16 }).notNull(), // 'customer' | 'supplier'
  name: varchar("name", { length: 255 }).notNull(),
  code: varchar("code", { length: 64 }),
  displayName: varchar("display_name", { length: 255 }), // supplier-only concept
  country: varchar("country", { length: 64 }),
  // EDI (0139): ISO 3166-1 alpha-2 code for the party's address, and its GS1 GLN.
  // On `parties` only; the customers / ap_suppliers views are not recreated.
  countryCode: varchar("country_code", { length: 2 }),
  gln: varchar("gln", { length: 13 }),
  currency: varchar("currency", { length: 8 }).notNull().default("EUR"),
  paymentTerms: integer("payment_terms").notNull().default(30),
  taxNumber: varchar("tax_number", { length: 64 }),
  riskRating: varchar("risk_rating", { length: 16 }).notNull().default("Low"),
  status: varchar("status", { length: 32 }).notNull().default("Active"),
  creditLimit: real("credit_limit"), // customer-only concept
  accountOwnerId: uuid("account_owner_id").references(() => users.id),
  collectionOwnerId: uuid("collection_owner_id").references(() => users.id),
  repId: uuid("rep_id").references(() => reps.id, { onDelete: "set null" }),
  regionId: uuid("region_id").references(() => regions.id, { onDelete: "set null" }),
  countryId: uuid("country_id").references(() => countries.id, { onDelete: "set null" }),
  notes: text("notes"),
  paymentMethod: varchar("payment_method", { length: 64 }),
  phone: varchar("phone", { length: 64 }),
  mobile: varchar("mobile", { length: 64 }),
  email: varchar("email", { length: 255 }),
  website: varchar("website", { length: 255 }),
  firstName: varchar("first_name", { length: 128 }),
  lastName: varchar("last_name", { length: 128 }),
  companyName: varchar("company_name", { length: 255 }), // customer-only concept
  address: text("address"), // supplier legacy free-text address
  addressStreet: varchar("address_street", { length: 255 }),
  addressLine2: varchar("address_line2", { length: 255 }),
  addressCity: varchar("address_city", { length: 128 }),
  addressState: varchar("address_state", { length: 128 }),
  addressPostcode: varchar("address_postcode", { length: 32 }),
  qboId: varchar("qbo_id", { length: 64 }),
  xeroId: varchar("xero_id", { length: 64 }),
  sageIntacctId: varchar("sage_intacct_id", { length: 64 }),
  source: varchar("source", { length: 16 }).notNull().default("native"), // 'native' | 'qbo' | 'xero' | 'sage'
  lastSyncedAt: timestamp("last_synced_at"),
  chaseByProject: boolean("chase_by_project").notNull().default(false), // customer-only concept
  // Supplier-only (0114): default lead time when the item's supplier link has
  // none. Not exposed through the ap_suppliers view — read parties directly.
  leadTimeDays: integer("lead_time_days"),
  // Trading terms (0142), on parties only. ourAccountNumber = the number THIS
  // party knows us by. Early-payment discount (both or neither) and default
  // Incoterm (ICC 2020) + named place; copied onto each PO/SO when created.
  // Rules: lib/party-terms.ts.
  ourAccountNumber: varchar("our_account_number", { length: 64 }),
  discountPercent: numeric("discount_percent", { precision: 5, scale: 2 }),
  discountDays: integer("discount_days"),
  incoterm: varchar("incoterm", { length: 3 }),
  incotermPlace: varchar("incoterm_place", { length: 128 }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  orgCustomerCodeUnique: uniqueIndex("parties_org_customer_code_unique").on(t.orgId, t.code)
    .where(sql`${t.partyType} = 'customer'`),
  orgTypeIdx: index("idx_parties_org_type").on(t.orgId, t.partyType),
}));
export type Party = typeof parties.$inferSelect;

// =========================================================================
// CONTACTS
// =========================================================================
export const contacts = pgTable("contacts", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  customerId: uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }).notNull(),
  title: varchar("title", { length: 255 }),
  email: varchar("email", { length: 255 }).notNull(),
  phone: varchar("phone", { length: 64 }),
  type: varchar("type", { length: 32 }).notNull().default("Billing"),
  isPrimary: boolean("is_primary").notNull().default(false),
  isEscalation: boolean("is_escalation").notNull().default(false),
  receivesAuto: boolean("receives_auto").notNull().default(true),
  status: varchar("status", { length: 32 }).notNull().default("Active"),
  // When to next send an automated email to this contact. NULL = send on next cron run.
  nextSendAt: timestamp("next_send_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// =========================================================================
// PROJECTS
// =========================================================================
export const projects = pgTable("projects", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  customerId: uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 255 }).notNull(),
  code: varchar("code", { length: 64 }).notNull(),
  ownerId: uuid("owner_id").references(() => users.id),
  // Who approves time booked to this project (Resources, Phase A 2026-11-02).
  // Deliberately NOT `ownerId`: lib/qbo-sync.ts stamps that with whoever ran the
  // sync, so it is a creator stamp, not a lead — routing approvals through it
  // would send every synced project's time to one arbitrary person. Null = no
  // lead named, and the person's line manager approves exactly as before.
  leadResourceId: uuid("lead_resource_id").references((): any => resources.id, { onDelete: "set null" }),
  repId: uuid("rep_id").references(() => reps.id, { onDelete: "set null" }),
  regionId: uuid("region_id").references(() => regions.id, { onDelete: "set null" }),
  countryId: uuid("country_id").references(() => countries.id, { onDelete: "set null" }),
  status: varchar("status", { length: 32 }).notNull().default("Active"),
  qboId: varchar("qbo_id", { length: 64 }), // QBO sub-customer Id
  xeroId: varchar("xero_id", { length: 64 }), // Xero tracking category / job Id (future)
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// =========================================================================
// INVOICES
// =========================================================================
export const invoices = pgTable("invoices", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  invoiceNumber: varchar("invoice_number", { length: 64 }).notNull(), // display only — not unique
  customerId: uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  invoiceDate: varchar("invoice_date", { length: 16 }).notNull(),
  dueDate: varchar("due_date", { length: 16 }).notNull(),
  currency: varchar("currency", { length: 8 }).notNull().default("EUR"),
  amount: real("amount").notNull(),
  taxAmount: real("tax_amount").notNull().default(0),
  total: real("total").notNull(),
  paid: real("paid").notNull().default(0),
  paymentTerms: integer("payment_terms").notNull().default(30),
  paymentStatus: varchar("payment_status", { length: 32 }).notNull().default("Unpaid"),
  collectionStage:   varchar("collection_stage",   { length: 64 }).notNull().default("New"),
  collectionOwnerId: uuid("collection_owner_id").references(() => users.id),
  escalatedToUserId: uuid("escalated_to_user_id").references(() => users.id),
  escalatedToName:   varchar("escalated_to_name",  { length: 255 }),
  escalatedToEmail:  varchar("escalated_to_email", { length: 255 }),
  escalationType:    varchar("escalation_type", { length: 64 }),  // label from lib/escalation-types.ts — the "why"
  escalationNote:    text("escalation_note"),                     // optional context from the rep for the assignee
  escalatedAt:       timestamp("escalated_at"),                   // when the invoice entered Escalated
  poNumber: varchar("po_number", { length: 64 }),
  notes: text("notes"),
  disputeReason: text("dispute_reason"),
  disputeDate: varchar("dispute_date", { length: 16 }),
  promiseDate: varchar("promise_date", { length: 16 }),
  lastFollowupDate: varchar("last_followup_date", { length: 16 }),
  nextActionDate: varchar("next_action_date", { length: 16 }), // board "chase again on" queue date
  billingEmail: text("billing_email"), // QBO BillEmail — may contain multiple comma-separated addresses
  qboId: varchar("qbo_id", { length: 64 }), // QBO internal transaction ID — unique source of truth
  qboBalance: real("qbo_balance"),
  qboCustomerId: varchar("qbo_customer_id", { length: 64 }),
  qboSyncedAt: timestamp("qbo_synced_at"),
  // Soft delete. Set when QuickBooks reports the invoice deleted (or it has
  // vanished from a full QBO fetch). Deleted invoices are hidden everywhere
  // rather than removed: if deletion detection ever misfires mid-sync, nothing
  // real is destroyed. NOT the same as paymentStatus "Written Off", which is a
  // genuine AR concept (debt pursued and given up on) — deletions used to be
  // mislabelled that way, which is what surfaced this.
  deletedAt: timestamp("deleted_at"),
  xeroId: varchar("xero_id", { length: 64 }), // Xero InvoiceID / CreditNoteID
  xeroBalance: real("xero_balance"),            // AmountDue from Xero
  xeroCustomerId: varchar("xero_customer_id", { length: 64 }), // Xero ContactID
  xeroSyncedAt: timestamp("xero_synced_at"),
  xeroTenantId: varchar("xero_tenant_id", { length: 64 }), // which Xero org this came from
  sageIntacctId: varchar("sage_intacct_id", { length: 64 }), // Sage Intacct RECORDNO (prefix CM- for credit memos)
  sageIntacctBalance: real("sage_intacct_balance"),
  sageIntacctCustomerId: varchar("sage_intacct_customer_id", { length: 64 }),
  sageIntacctSyncedAt: timestamp("sage_intacct_synced_at"),
  txnType: varchar("txn_type", { length: 32 }).default("Invoice"),
  journalEntryId: uuid("journal_entry_id"), // native invoices: the GL entry this row bridges
  paidAt: varchar("paid_at", { length: 16 }), // Date payment was received (YYYY-MM-DD) — NULL if unpaid
  // ── Customer Response Portal derived/cached state ──────────────────────
  promiseAmount:     real("promise_amount"),                              // current promise amount (null = full)
  promiseSource:     varchar("promise_source", { length: 24 }),           // Customer Portal | Rep | Accountant
  hasOpenDispute:    boolean("has_open_dispute").notNull().default(false),
  automationsPaused: boolean("automations_paused").notNull().default(false), // true while a dispute is open
  lineItems: jsonb("line_items").default([]), // [{description, qty, unitPrice, amount}] cached from source system
  source:    varchar("source", { length: 16 }).notNull().default("native"), // 'native' | 'qbo' | 'xero' | 'sage'
  // Raw Class / Location / custom-field values read off the QuickBooks invoice (lib/data-points/rules.ts
  // SourceTags). NULL = never captured; {} = captured, nothing recorded. Data points mapping resolves
  // these against the admin's mapping, so changing a mapping never needs another QuickBooks read.
  sourceTags: jsonb("source_tags"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  // qboId is unique per org — prevents duplicate QBO invoices on re-sync
  orgQboIdUnique: uniqueIndex("invoices_org_qbo_id_unique")
    .on(t.orgId, t.qboId)
    .where(sql`${t.qboId} IS NOT NULL`),
  orgSageIdUnique: uniqueIndex("invoices_org_sage_id_unique")
    .on(t.orgId, t.sageIntacctId)
    .where(sql`${t.sageIntacctId} IS NOT NULL`),
}));

// =========================================================================
// CUSTOMER RESPONSE PORTAL
// A tokenised, no-login portal sent to customers by email. Lets them set
// promise-to-pay dates and/or raise disputes on their open invoices.
//
// Promises and disputes are modelled as first-class EVENTS (one row each)
// rather than single fields on the invoice, so we keep a full audit timeline
// and can capture multiple sources (Customer Portal / Rep / Accountant).
// The invoices table caches the current derived state for fast filtering.
// =========================================================================

// One token = one "request" covering a snapshot of the customer's open
// invoices. The customer responds once; submitting marks it Completed and the
// link dies. A new request issues a fresh token.
export const customerPortalTokens = pgTable("customer_portal_tokens", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  customerId:  uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  token:       varchar("token", { length: 80 }).notNull().unique(), // url-safe random string
  // Snapshot of which invoice IDs this request covers (jsonb array of uuids)
  invoiceIds:  jsonb("invoice_ids").notNull().default([]),
  status:      varchar("status", { length: 16 }).notNull().default("Active"), // Active | Completed | Expired
  createdBy:   uuid("created_by").references(() => users.id, { onDelete: "set null" }), // staff who issued it (null = automation)
  expiresAt:   timestamp("expires_at").notNull(),
  lastViewedAt:timestamp("last_viewed_at"),
  completedAt: timestamp("completed_at"),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
});
export type CustomerPortalToken = typeof customerPortalTokens.$inferSelect;

// Owner escalation portal — a tokenised, no-login page sent to the internal
// owner of escalated invoices. Unlike the customer portal, the link stays
// alive until expiry (owners comment repeatedly as they work their list).
export const ownerPortalTokens = pgTable("owner_portal_tokens", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  ownerUserId:  uuid("owner_user_id").references(() => users.id, { onDelete: "set null" }),
  ownerName:    varchar("owner_name",  { length: 255 }).notNull(),
  ownerEmail:   varchar("owner_email", { length: 255 }).notNull(),
  token:        varchar("token", { length: 80 }).notNull().unique(),
  invoiceIds:   jsonb("invoice_ids").notNull().default([]),
  status:       varchar("status", { length: 16 }).notNull().default("Active"), // Active | Expired
  createdBy:    uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  expiresAt:    timestamp("expires_at").notNull(),
  lastViewedAt: timestamp("last_viewed_at"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
});
export type OwnerPortalToken = typeof ownerPortalTokens.$inferSelect;

// A promise-to-pay event. `amount` supports partial promises.
export const invoicePromises = pgTable("invoice_promises", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  invoiceId:   uuid("invoice_id").notNull().references(() => invoices.id, { onDelete: "cascade" }),
  customerId:  uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  promiseDate: varchar("promise_date", { length: 16 }).notNull(),       // YYYY-MM-DD
  amount:      real("amount"),                                          // null = full balance
  source:      varchar("source", { length: 24 }).notNull(),            // Customer Portal | Rep | Accountant
  enteredBy:   uuid("entered_by").references(() => users.id, { onDelete: "set null" }), // null when from portal
  note:        text("note"),
  status:      varchar("status", { length: 16 }).notNull().default("Active"), // Active | Met | Broken | Superseded
  tokenId:     uuid("token_id").references(() => customerPortalTokens.id, { onDelete: "set null" }),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
});
export type InvoicePromise = typeof invoicePromises.$inferSelect;

// A dispute event.
export const invoiceDisputes = pgTable("invoice_disputes", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  invoiceId:   uuid("invoice_id").notNull().references(() => invoices.id, { onDelete: "cascade" }),
  customerId:  uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  category:    varchar("category", { length: 32 }).notNull(), // Wrong Amount | Already Paid | Goods/Service | Duplicate | Other
  reason:      text("reason"),
  source:      varchar("source", { length: 24 }).notNull(),  // Customer Portal | Rep | Accountant
  raisedBy:    uuid("raised_by").references(() => users.id, { onDelete: "set null" }), // null when from portal
  assignedTo:  uuid("assigned_to").references(() => users.id, { onDelete: "set null" }), // owner accountable for actioning
  status:      varchar("status", { length: 16 }).notNull().default("Open"), // Open | Under Review | Resolved | Rejected
  outcome:     varchar("outcome", { length: 32 }), // Invoice corrected | Credit issued | Customer agreed to pay | Written off | Rejected
  resolution:  text("resolution"),
  resolvedBy:  uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
  resolvedAt:  timestamp("resolved_at"),
  tokenId:     uuid("token_id").references(() => customerPortalTokens.id, { onDelete: "set null" }),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
});
export type InvoiceDispute = typeof invoiceDisputes.$inferSelect;

// =========================================================================
// PAYMENTS (QBO Receive Payment)
// One row per QBO Payment. The payment may apply to one or more invoices
// or credit memos via payment_applications. Used to:
//   - reconcile AR at any historical point in time
//   - compute true DSO (days from invoice to payment receipt)
//   - drive the Cash Collections report
// =========================================================================
export const payments = pgTable("payments", {
  id:                uuid("id").defaultRandom().primaryKey(),
  orgId:             uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  qboId:             varchar("qbo_id", { length: 64 }),
  customerId:        uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
  qboCustomerId:     varchar("qbo_customer_id", { length: 64 }),

  // Payment header
  txnDate:           varchar("txn_date", { length: 16 }).notNull(), // YYYY-MM-DD — QBO Payment.TxnDate
  totalAmount:       real("total_amount").notNull(),
  unappliedAmount:   real("unapplied_amount").notNull().default(0),
  currency:          varchar("currency", { length: 8 }).notNull().default("EUR"),
  exchangeRate:      real("exchange_rate"), // for non-base currency; null = 1.0

  // QBO descriptive fields
  paymentMethod:     varchar("payment_method", { length: 64 }),  // e.g. "Cash", "Cheque", "EFT"
  paymentRef:        varchar("payment_ref", { length: 128 }),    // QBO PaymentRefNum (cheque number etc)
  depositAccountId:  varchar("deposit_account_id", { length: 64 }), // QBO bank account it landed in
  depositAccountName:varchar("deposit_account_name", { length: 255 }),
  privateNote:       text("private_note"),

  // Sync metadata
  qboSyncedAt:       timestamp("qbo_synced_at"),
  createdAt:         timestamp("created_at").notNull().defaultNow(),
  updatedAt:         timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  // qboId is unique per org — prevents duplicate QBO payments on re-sync.
  // NOTE: orgCustomerIdx (unique on orgId+customerId+txnDate) was removed
  // because it caused silent data loss when the same customer makes two
  // separate payments on the same day (a legitimate, common scenario).
  orgQboIdUnique: uniqueIndex("payments_org_qbo_id_unique")
    .on(t.orgId, t.qboId)
    .where(sql`${t.qboId} IS NOT NULL`),
}));
export type Payment = typeof payments.$inferSelect;

// =========================================================================
// PAYMENT_APPLICATIONS — how each payment was applied
// One row per (payment, target) where target is an invoice or credit memo.
// targetType discriminates which table the targetQboId points to.
// =========================================================================
export const paymentApplications = pgTable("payment_applications", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  paymentId:     uuid("payment_id").notNull().references(() => payments.id, { onDelete: "cascade" }),
  // Linked transaction — Invoice, CreditMemo, or JournalEntry. CMs live in
  // the invoices table with txn_type='CreditMemo'; JEs live in journal_entry_ar_lines.
  invoiceId:     uuid("invoice_id").references(() => invoices.id, { onDelete: "set null" }),
  targetQboId:   varchar("target_qbo_id", { length: 64 }).notNull(), // raw QBO id of the linked txn
  targetType:    varchar("target_type", { length: 32 }).notNull(),   // "Invoice" | "CreditMemo" | "JournalEntry"
  // Sub-line identifier on the target transaction. Critical for Journal
  // Entries: a single JE can have multiple AR lines (potentially to different
  // customers). The application targets a specific line, identified by
  // Payment.Line.LinkedTxn.TxnLineId. May be null if the QBO payload omits it
  // (in which case the aging engine falls back to customer+account matching).
  targetLineId:  varchar("target_line_id", { length: 64 }),
  amountApplied: real("amount_applied").notNull(),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  // Include targetLineId so multi-line JEs can have one application per line.
  paymentTargetUnique: uniqueIndex("payment_applications_payment_target_line_unique")
    .on(t.paymentId, t.targetQboId, t.targetType, t.targetLineId),
}));
export type PaymentApplication = typeof paymentApplications.$inferSelect;

// =========================================================================
// REFUND RECEIPTS (QBO RefundReceipt — money paid out to a customer)
// Reduces a customer's AR or unapplied credits. Less common than Payments
// but needed for accurate historical AR.
// =========================================================================
export const refundReceipts = pgTable("refund_receipts", {
  id:                uuid("id").defaultRandom().primaryKey(),
  orgId:             uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  qboId:             varchar("qbo_id", { length: 64 }),
  customerId:        uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
  qboCustomerId:     varchar("qbo_customer_id", { length: 64 }),

  txnDate:           varchar("txn_date", { length: 16 }).notNull(),
  totalAmount:       real("total_amount").notNull(),
  currency:          varchar("currency", { length: 8 }).notNull().default("EUR"),

  paymentMethod:     varchar("payment_method", { length: 64 }),
  refundFromAccountId:  varchar("refund_from_account_id", { length: 64 }),
  refundFromAccountName:varchar("refund_from_account_name", { length: 255 }),
  privateNote:       text("private_note"),

  qboSyncedAt:       timestamp("qbo_synced_at"),
  createdAt:         timestamp("created_at").notNull().defaultNow(),
  updatedAt:         timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  orgQboIdUnique: uniqueIndex("refund_receipts_org_qbo_id_unique")
    .on(t.orgId, t.qboId)
    .where(sql`${t.qboId} IS NOT NULL`),
}));
export type RefundReceipt = typeof refundReceipts.$inferSelect;

// =========================================================================
// DEPOSITS — AR-affecting deposit lines.
// In QBO a Deposit transaction can include lines that post to the AR account
// for a specific customer (typical for recording funds received outside of a
// regular Payment, or recording an overpayment as a customer credit). One row
// per AR-affecting line. The `amount` is signed: negative reduces customer
// AR (customer credit on account), positive increases it.
// =========================================================================
export const deposits = pgTable("deposits", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  qboId:           varchar("qbo_id", { length: 64 }).notNull(),       // QBO Deposit.Id
  qboLineId:       varchar("qbo_line_id", { length: 64 }),            // QBO Line.Id within the Deposit

  customerId:      uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
  qboCustomerId:   varchar("qbo_customer_id", { length: 64 }),

  accountId:       varchar("account_id", { length: 64 }),             // QBO AR Account.Id
  accountName:     varchar("account_name", { length: 255 }),

  txnDate:         varchar("txn_date", { length: 16 }).notNull(),     // YYYY-MM-DD
  amount:          real("amount").notNull(),                          // SIGNED — negative = AR credit
  currency:        varchar("currency", { length: 8 }).notNull().default("EUR"),

  // 'Deposit' (QBO Deposit entity) | 'Purchase' (QBO Purchase / Cheque Expense with AR line)
  txnSource:       varchar("txn_source", { length: 32 }).notNull().default("Deposit"),

  description:     text("description"),
  privateNote:     text("private_note"),

  qboSyncedAt:     timestamp("qbo_synced_at"),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
  updatedAt:       timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  orgQboLineUnique: uniqueIndex("deposits_org_qbo_line_unique")
    .on(t.orgId, t.qboId, t.qboLineId)
    .where(sql`${t.qboLineId} IS NOT NULL`),
}));
export type Deposit = typeof deposits.$inferSelect;

// =========================================================================
// JOURNAL ENTRY AR LINES
// One row per Journal Entry LINE that posts to the Accounts Receivable account.
// JEs are the QBO mechanism for AR write-offs, audit adjustments, inter-company
// transfers, etc. Without capturing these, customer AR balances can be wildly
// overstated (e.g. a customer with €1.5M of invoices and a -€1.5M JE
// adjustment should show ~€0 AR, not €1.5M).
//
// We store only the AR-affecting lines — full JE structure isn't needed for
// AR Aging. `amount` is signed:
//   positive = debit to AR (increases what the customer owes)
//   negative = credit to AR (decreases / writes off)
// =========================================================================
export const journalEntryArLines = pgTable("journal_entry_ar_lines", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  qboJournalId:    varchar("qbo_journal_id", { length: 64 }).notNull(),  // QBO JournalEntry.Id
  qboLineId:       varchar("qbo_line_id", { length: 64 }),               // QBO Line.Id (unique per line)
  docNumber:       varchar("doc_number", { length: 64 }),                // user-facing JE number

  customerId:      uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
  qboCustomerId:   varchar("qbo_customer_id", { length: 64 }),

  accountId:       varchar("account_id", { length: 64 }),      // QBO Account.Id (AR account)
  accountName:     varchar("account_name", { length: 255 }),

  txnDate:         varchar("txn_date", { length: 16 }).notNull(), // YYYY-MM-DD
  amount:          real("amount").notNull(),                     // SIGNED: + = debit AR, - = credit AR
  currency:        varchar("currency", { length: 8 }).notNull().default("EUR"),
  exchangeRate:    real("exchange_rate"),

  description:     text("description"),
  voided:          boolean("voided").notNull().default(false),

  qboSyncedAt:     timestamp("qbo_synced_at"),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
  updatedAt:       timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  // Uniqueness is (orgId, qboJournalId, qboLineId) — the JE line is the
  // idempotency key for re-sync. orgCustomerDateIdx (unique on orgId+customerId
  // +txnDate) was removed because a single JE date can have multiple AR lines
  // for the same customer (e.g. reversal pairs), and the constraint caused
  // silent data loss on conflict.
  orgJournalLineUnique: uniqueIndex("je_ar_lines_org_journal_line_unique")
    .on(t.orgId, t.qboJournalId, t.qboLineId),
}));
export type JournalEntryArLine = typeof journalEntryArLines.$inferSelect;

// =========================================================================
// COMMUNICATIONS (emails + notes)
// =========================================================================
export const communications = pgTable("communications", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  customerId: uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  invoiceId: uuid("invoice_id").references(() => invoices.id, { onDelete: "cascade" }),
  contactId: uuid("contact_id").references(() => contacts.id, { onDelete: "set null" }),
  direction: varchar("direction", { length: 16 }).notNull(),
  channel: varchar("channel", { length: 16 }).notNull(),
  subject: varchar("subject", { length: 512 }),
  sender: varchar("sender", { length: 255 }),
  recipients: text("recipients"),
  body: text("body"),
  sentAt: timestamp("sent_at").notNull().defaultNow(),
  matchedBy: varchar("matched_by", { length: 64 }),
  isDraft: boolean("is_draft").notNull().default(false),
  authorId: uuid("author_id").references(() => users.id),
  refNumber: varchar("ref_number", { length: 32 }),
  stageAtSend: varchar("stage_at_send", { length: 64 }),
  messageId: text("message_id"),
  inReplyTo: text("in_reply_to"),
  /** Who was copied on an outbound email (comma separated). Null = not recorded. */
  cc: text("cc"),
  /** What an outbound bulk email included, comma separated: statement, invoices, portal. Null = not recorded. */
  attachments: varchar("attachments", { length: 64 }),
});

// =========================================================================
// TASKS
// =========================================================================
export const tasks = pgTable("tasks", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  customerId: uuid("customer_id").references(() => customers.id, { onDelete: "cascade" }),
  invoiceId: uuid("invoice_id").references(() => invoices.id, { onDelete: "cascade" }),
  title: varchar("title", { length: 512 }).notNull(),
  description: text("description"),
  assigneeId: uuid("assignee_id").references(() => users.id),
  dueDate: varchar("due_date", { length: 16 }),
  priority: varchar("priority", { length: 16 }).notNull().default("Medium"),
  completed: boolean("completed").notNull().default(false),
  labels: jsonb("labels").$type<string[]>().default([]),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// =========================================================================
// EMAIL TEMPLATES
// One template per collection stage per org.
// subject / body support placeholders: {name} {invoiceLines} {ref}
// =========================================================================
export const emailTemplates = pgTable("email_templates", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:            varchar("name", { length: 255 }).notNull(),
  subject:         varchar("subject", { length: 512 }).notNull(),
  body:            text("body").notNull(),
  collectionStage: varchar("collection_stage", { length: 64 }),  // null = unassigned draft
  // Optional narrower match on top of collectionStage — a label from
  // lib/escalation-types.ts. Null = matches the stage generically (every
  // escalation type falls back to this when no type-specific template exists).
  escalationType:  varchar("escalation_type", { length: 64 }),
  isActive:        boolean("is_active").notNull().default(true),
  isDefault:       boolean("is_default").notNull().default(false),
  // How often (in days) the cron should send this template to each contact.
  // e.g. 7 = weekly, 14 = fortnightly, 30 = monthly.
  // The cron checks the communications table to see when this contact was last auto-emailed.
  sendIntervalDays: integer("send_interval_days").notNull().default(7),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
  updatedAt:       timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  // One template per (org, collection stage, escalation type) — see migration
  // 0104. The real DB index wraps escalation_type in COALESCE(...,'') so two
  // GENERIC (escalation_type IS NULL) templates for the same stage collide
  // too; drizzle's index builder can't express that COALESCE, so — same
  // precedent as stock_locations_org_code_unique's lower(code) — this plain
  // column list only documents which columns are covered, not the exact SQL.
  orgStageTypeUnique: uniqueIndex("email_templates_org_stage_type_unique")
    .on(t.orgId, t.collectionStage, t.escalationType)
    .where(sql`${t.collectionStage} IS NOT NULL`),
}));

// =========================================================================
// ESTIMATES (QBO Estimates / quotes)
// =========================================================================
export const estimates = pgTable("estimates", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  customerId:     uuid("customer_id").notNull().references(() => customers.id, { onDelete: "cascade" }),
  projectId:      uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  estimateNumber: varchar("estimate_number", { length: 64 }).notNull(),
  estimateDate:   varchar("estimate_date", { length: 16 }).notNull(),
  expiryDate:     varchar("expiry_date", { length: 16 }),
  currency:       varchar("currency", { length: 8 }).notNull().default("GBP"),
  amount:         real("amount").notNull().default(0),    // subtotal ex tax
  taxAmount:      real("tax_amount").notNull().default(0),
  total:          real("total").notNull().default(0),
  // QBO TxnStatus: Pending | Accepted | Closed | Rejected
  status:         varchar("status", { length: 32 }).notNull().default("Pending"),
  billingEmail:   text("billing_email"),
  notes:          text("notes"),
  lineItems:      jsonb("line_items").default([]),
  qboId:          varchar("qbo_id", { length: 64 }),
  qboCustomerId:  varchar("qbo_customer_id", { length: 64 }),
  qboSyncedAt:    timestamp("qbo_synced_at"),
  source:         varchar("source", { length: 16 }).notNull().default("qbo"),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
  updatedAt:      timestamp("updated_at").notNull().defaultNow(),
});

// =========================================================================
// BATCH FUNCTIONS — QBO bulk upload / download / delete / modify job log
// =========================================================================
export const batchJobs = pgTable("batch_jobs", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId:     uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  // upload | download | delete | modify
  operation:  varchar("operation", { length: 16 }).notNull(),
  entityId:   varchar("entity_id", { length: 48 }).notNull(),   // registry id, e.g. "invoice"
  entityLabel: varchar("entity_label", { length: 64 }).notNull(),
  fileName:   text("file_name"),
  status:     varchar("status", { length: 16 }).notNull().default("running"), // queued | running | done | failed
  totalRows:  integer("total_rows").notNull().default(0),
  successCount: integer("success_count").notNull().default(0),
  errorCount: integer("error_count").notNull().default(0),
  // Per-row results: [{ row, ok, qboId?, error? }] — also stores created IDs for undo.
  results:    jsonb("results").default([]),
  // Staged input for the background worker: { operation, mapping, overrides, rawRows }.
  // Cleared once the job finishes so finished rows don't bloat the table.
  input:      jsonb("input"),
  // Whether this job's created records have been reversed (undo).
  undoneAt:   timestamp("undone_at"),
  // Chunked imports: how many docs are truly committed (the resume cursor), and
  // a short lease so two chunk requests never process the same cursor at once.
  processedCount: integer("processed_count").notNull().default(0),
  leaseUntil: timestamp("lease_until"),
  // The most recent chunk-level error (setup failure, or an exception outside
  // a per-row commitOneDoc call) — overwritten each retry, not a log. Only
  // chunk-level failures land here; a normal per-row failure is already
  // captured in `results`. Lets a stuck job be diagnosed from what actually
  // blocked it instead of only reap.ts's post-hoc generic message.
  lastChunkError: text("last_chunk_error"),
  createdAt:  timestamp("created_at").notNull().defaultNow(),
  finishedAt: timestamp("finished_at"),
});

// Shared, cross-job concurrency semaphore for the QBO Batch endpoint — one
// row per org. Confirmed live 2026-09-06 (Foodready.ai, a real production
// QBO connection used for testing): Intuit's OWN documented production
// limits (help.developer.intuit.com/s/article/API-call-limits-and-throttling)
// are 10 concurrent requests/second per realm+app, and — far stricter than
// the general 500/min figure — only 40 Batch-endpoint requests per MINUTE,
// per realm. Two Data Studio jobs against the same org each independently
// ramping their own concurrency (lib/batch/lease.ts) blew past both limits
// the moment they overlapped, since neither job has any visibility into what
// the other is doing. lib/batch/qbo-rate-limiter.ts is the fix: every
// qboBatch call must acquire a slot here first, regardless of which job or
// chunk invocation is asking, so the whole org's traffic stays under
// Intuit's real ceiling even when multiple jobs run at once. The 40/min
// pacing half reuses the existing generic lib/rate-limit.ts (fixed-window,
// Postgres-backed, fail-open) rather than duplicating that primitive — this
// table only needs to hold what that one can't: a releasable in-flight
// count, not just an ever-incrementing window counter.
export const qboRateLimits = pgTable("qbo_rate_limits", {
  // Keyed by QBO's own realmId, NOT our internal org id — this is Intuit's
  // constraint on the realm, not ours on the org, and qboPost/qboBatch/
  // qboQueryAll only ever have a realmId in hand (OrgQboToken), never orgId.
  // No FK: realmId is an external Intuit identifier, not one of our rows.
  realmId:   varchar("realm_id", { length: 64 }).primaryKey(),
  // Incremented on acquire, decremented on release (success or failure) —
  // never left stuck above 0 by a crash: qbo-rate-limiter.ts's release()
  // floors at 0, and acquire() itself resets a stale (>180s untouched) row
  // rather than trusting a count a dead process never released.
  inFlight:  integer("in_flight").notNull().default(0),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Saved column mappings for recurring imports (per org + entity).
export const batchImportMappings = pgTable("batch_import_mappings", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  entityId:  varchar("entity_id", { length: 48 }).notNull(),
  name:      varchar("name", { length: 120 }).notNull(),
  // { canonicalColumn: fileHeader }
  mapping:   jsonb("mapping").notNull().default({}),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// =========================================================================
// REMINDER SCHEDULES
// =========================================================================
export const reminderSchedules = pgTable("reminder_schedules", {
  id: uuid("id").defaultRandom().primaryKey(),
  invoiceId: uuid("invoice_id").notNull().references(() => invoices.id, { onDelete: "cascade" }),
  scheduledFor: varchar("scheduled_for", { length: 16 }).notNull(),
  templateId: uuid("template_id").references(() => emailTemplates.id),
  status: varchar("status", { length: 32 }).notNull().default("Pending"),
  sentAt: timestamp("sent_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// =========================================================================
// AUDIT EVENTS — append-only track & trace log
// =========================================================================
export const auditEvents = pgTable("audit_events", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  customerId: uuid("customer_id").references(() => customers.id, { onDelete: "cascade" }),
  projectId:  uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  invoiceId:  uuid("invoice_id").references(() => invoices.id, { onDelete: "set null" }),
  // QBO form-parity, Phase 5 (2026-10-25) — Audit history per document. The
  // SAME polymorphic discriminator Print/Download, Email/Send and
  // Attachments already use ("ledger" | "trade" + journal_entries.id or
  // trade_documents.id), reused here rather than a fourth parallel one, so
  // one table serves Receivables/Payables workflow events (its original
  // purpose, customerId/projectId/invoiceId above) AND per-document history
  // for every native/trade document type, including ones with no invoiceId
  // at all (a Bill, a Payment, a Journal Entry). No FK on docId — same
  // tradeoff transaction_links.fromId/toId and document_attachments.docId
  // already accept, for the same reason (polymorphic across two tables).
  docType:    varchar("doc_type", { length: 16 }),
  docId:      uuid("doc_id"),
  eventType:  varchar("event_type", { length: 32 }).notNull(),
  actorId:    uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
  actorName:  varchar("actor_name", { length: 255 }),
  meta:       jsonb("meta").notNull().default({}),
  occurredAt: timestamp("occurred_at").notNull().defaultNow(),
}, (t) => ({
  audit_events_doc_idx: index("audit_events_doc_idx").on(t.orgId, t.docType, t.docId),
}));
export type AuditEvent = typeof auditEvents.$inferSelect;

// =========================================================================
// RECURRING TEMPLATES — QBO form-parity, Phase 6 "Make Recurring" (2026-10-25)
// =========================================================================
/**
 * A saved document (Invoice/Bill/Expense/SalesReceipt/CreditNote/
 * RefundReceipt/VendorCredit) turned into a template that auto-posts a new
 * copy on a schedule. `payload` is the SAME `PostDocInput` shape stored in
 * `journal_entries.sourcePayload` — minus `date`/`docNumber`, which a fresh
 * run always sets itself (a new date, a freshly allocated number) — so
 * generating an occurrence is just `postDocument(orgId, {...payload, date},
 * createdBy)`, reusing the one posting engine rather than a second one.
 * `sourceType` is scoped to the "ledger" document family only — trade
 * documents (Estimate/PO/SO) aren't made recurring in this phase.
 */
export const recurringTemplates = pgTable("recurring_templates", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sourceType:      varchar("source_type", { length: 24 }).notNull(),
  templateName:    varchar("template_name", { length: 255 }).notNull(),
  payload:         jsonb("payload").notNull(),
  frequency:       varchar("frequency", { length: 16 }).notNull(),      // daily | weekly | monthly | yearly
  interval:        integer("interval").notNull().default(1),            // every N <frequency> units
  startDate:       varchar("start_date", { length: 16 }).notNull(),
  endType:         varchar("end_type", { length: 16 }).notNull().default("never"), // never | after | on
  endAfterCount:   integer("end_after_count"),
  endOnDate:       varchar("end_on_date", { length: 16 }),
  occurrencesCreated: integer("occurrences_created").notNull().default(0),
  nextRunDate:     varchar("next_run_date", { length: 16 }).notNull(),
  active:          boolean("active").notNull().default(true),
  autoSend:        boolean("auto_send").notNull().default(false),
  lastRunAt:       timestamp("last_run_at"),
  lastRunEntryId:  uuid("last_run_entry_id"),
  createdBy:       uuid("created_by"),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  recurring_templates_due_idx: index("recurring_templates_due_idx").on(t.orgId, t.active, t.nextRunDate),
}));
export type RecurringTemplate = typeof recurringTemplates.$inferSelect;

// =========================================================================
// QBO SYNC LOG
// =========================================================================
export const qboSyncLog = pgTable("qbo_sync_log", {
  id: uuid("id").defaultRandom().primaryKey(),
  // Org-scoped so every user in the org sees the same sync history. userId
  // remains for audit (which user triggered the sync) but is not the
  // visibility key.
  orgId:  uuid("org_id").references(() => organisations.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  syncedAt: timestamp("synced_at").notNull().defaultNow(),
  status: varchar("status", { length: 16 }).notNull().default("success"),
  qboTotalAR: real("qbo_total_ar"),
  ledgerTotalAR: real("ledger_total_ar"),
  difference: real("difference"),
  customersCreated: integer("customers_created").default(0),
  invoicesCreated: integer("invoices_created").default(0),
  invoicesUpdated: integer("invoices_updated").default(0),
  invoicesClosed: integer("invoices_closed").default(0),
  creditsCreated: integer("credits_created").default(0),
  errorMessage: text("error_message"),
  durationMs: integer("duration_ms"),
});
export type QboSyncLog = typeof qboSyncLog.$inferSelect;

// =========================================================================
// QBO WEBHOOK EVENTS — every webhook delivery is logged here
// Used to detect missed events and visualise webhook health per org
// =========================================================================
export const qboWebhookEvents = pgTable("qbo_webhook_events", {
  id:               uuid("id").defaultRandom().primaryKey(),
  receivedAt:       timestamp("received_at").notNull().defaultNow(),
  realmId:          varchar("realm_id", { length: 64 }).notNull(),
  orgId:            uuid("org_id").references(() => organisations.id, { onDelete: "set null" }),
  // 'received' = signature valid, processed
  // 'invalid_signature' = HMAC mismatch, rejected
  // 'unknown_realm' = no org with that realmId
  // 'error' = sync threw an exception
  status:           varchar("status", { length: 32 }).notNull().default("received"),
  entityCount:      integer("entity_count").notNull().default(0),
  entities:         jsonb("entities"), // [{ name, id, operation }]
  errorMessage:     text("error_message"),
  processingMs:     integer("processing_ms"),
});
export type QboWebhookEvent = typeof qboWebhookEvents.$inferSelect;

// =========================================================================
// ORG SMTP SETTINGS
// =========================================================================
export const orgSmtpSettings = pgTable("org_smtp_settings", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId: uuid("org_id").notNull().unique().references(() => organisations.id, { onDelete: "cascade" }),
  host: varchar("host", { length: 255 }).notNull(),
  port: integer("port").notNull().default(2525),
  user: varchar("user", { length: 255 }).notNull(),
  pass: text("pass").notNull(),
  fromEmail: varchar("from_email", { length: 255 }).notNull(),
  fromName: varchar("from_name", { length: 255 }),
  // ccEmail / ccEnabled kept for migration compat; new code reads from orgEmailSettings
  ccEmail: varchar("cc_email", { length: 255 }),
  ccEnabled: boolean("cc_enabled").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// =========================================================================
// ORG EMAIL DEFAULTS (transport-agnostic — applies to Gmail, MS, and SMTP)
// =========================================================================
export const orgEmailSettings = pgTable("org_email_settings", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().unique().references(() => organisations.id, { onDelete: "cascade" }),
  ccEmail:   varchar("cc_email", { length: 500 }),
  ccEnabled: boolean("cc_enabled").notNull().default(false),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// =========================================================================
// QBO TOKENS
// =========================================================================
export const qboTokens = pgTable("qbo_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  realmId: varchar("realm_id", { length: 64 }).notNull(),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token").notNull(),
  accessTokenExpiresAt: timestamp("access_token_expires_at").notNull(),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at").notNull(),
  companyName: varchar("company_name", { length: 255 }),
  orgId: uuid("org_id").references(() => organisations.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type QboToken = typeof qboTokens.$inferSelect;

// =========================================================================
// XERO SYNC LOG
// =========================================================================
export const xeroSyncLog = pgTable("xero_sync_log", {
  id:               uuid("id").defaultRandom().primaryKey(),
  orgId:            uuid("org_id").references(() => organisations.id, { onDelete: "cascade" }),
  userId:           uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  syncedAt:         timestamp("synced_at").notNull().defaultNow(),
  status:           varchar("status", { length: 16 }).notNull().default("success"),
  customersCreated: integer("customers_created").default(0),
  invoicesCreated:  integer("invoices_created").default(0),
  invoicesUpdated:  integer("invoices_updated").default(0),
  invoicesClosed:   integer("invoices_closed").default(0),
  creditsCreated:   integer("credits_created").default(0),
  errorMessage:     text("error_message"),
  durationMs:       integer("duration_ms"),
});
export type XeroSyncLog = typeof xeroSyncLog.$inferSelect;

// =========================================================================
// XERO WEBHOOK EVENTS
// =========================================================================
export const xeroWebhookEvents = pgTable("xero_webhook_events", {
  id:           uuid("id").defaultRandom().primaryKey(),
  receivedAt:   timestamp("received_at").notNull().defaultNow(),
  tenantId:     varchar("tenant_id", { length: 64 }).notNull(),
  orgId:        uuid("org_id").references(() => organisations.id, { onDelete: "set null" }),
  status:       varchar("status", { length: 32 }).notNull().default("received"),
  entityCount:  integer("entity_count").notNull().default(0),
  entities:     jsonb("entities"),
  errorMessage: text("error_message"),
  processingMs: integer("processing_ms"),
});
export type XeroWebhookEvent = typeof xeroWebhookEvents.$inferSelect;

// =========================================================================
// XERO TOKENS
// =========================================================================
export const xeroTokens = pgTable("xero_tokens", {
  id:                    uuid("id").defaultRandom().primaryKey(),
  userId:                uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  orgId:                 uuid("org_id").references(() => organisations.id, { onDelete: "cascade" }),
  tenantId:              varchar("tenant_id", { length: 64 }).notNull(), // Xero organisation tenant ID
  tenantName:            varchar("tenant_name", { length: 255 }),
  accessToken:           text("access_token").notNull(),
  refreshToken:          text("refresh_token").notNull(),
  accessTokenExpiresAt:  timestamp("access_token_expires_at").notNull(),
  refreshTokenExpiresAt: timestamp("refresh_token_expires_at").notNull(), // 60-day rolling window
  createdAt:             timestamp("created_at").notNull().defaultNow(),
  updatedAt:             timestamp("updated_at").notNull().defaultNow(),
});
export type XeroToken = typeof xeroTokens.$inferSelect;

// =========================================================================
// GMAIL / GOOGLE SHEETS / MICROSOFT TOKENS — DEPRECATED, PENDING REMOVAL.
// Replaced by `oauthConnections` below (2026-10, audited for schema hygiene
// before onboarding new orgs: these three were byte-for-byte identical in
// shape, differing only by which provider they stored a token for). No
// application code reads or writes these three any more — kept only as a
// rollback safety net, same precedent as `customers_legacy`/`ap_suppliers_legacy`.
// Drop in a follow-up migration once confirmed working in production.
// =========================================================================
export const gmailTokens = pgTable("gmail_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId:  uuid("org_id").references(() => organisations.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  email: varchar("email", { length: 255 }).notNull(),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token").notNull(),
  accessTokenExpiresAt: timestamp("access_token_expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type GmailToken = typeof gmailTokens.$inferSelect;

export const googleSheetsTokens = pgTable("google_sheets_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId:  uuid("org_id").references(() => organisations.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  email: varchar("email", { length: 255 }).notNull(),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token").notNull(),
  accessTokenExpiresAt: timestamp("access_token_expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// Data Studio scheduled imports — re-import a Google Sheet on a cadence.
export const scheduledImports = pgTable("scheduled_imports", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  entityId:      varchar("entity_id", { length: 48 }).notNull(),
  name:          varchar("name", { length: 120 }).notNull(),
  spreadsheetId: text("spreadsheet_id").notNull(),   // the Google Sheet id
  sheetRange:    text("sheet_range").notNull().default("Sheet1"), // tab or A1 range
  mapping:       jsonb("mapping").notNull().default({}),
  cadence:       varchar("cadence", { length: 16 }).notNull().default("daily"), // hourly | daily | weekly
  active:        boolean("active").notNull().default(true),
  lastRunAt:     timestamp("last_run_at"),
  lastJobId:     uuid("last_job_id"),
  createdBy:     uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
  updatedAt:     timestamp("updated_at").notNull().defaultNow(),
});

// DEPRECATED, PENDING REMOVAL — see the comment above gmailTokens.
export const microsoftTokens = pgTable("microsoft_tokens", {
  id: uuid("id").defaultRandom().primaryKey(),
  orgId:  uuid("org_id").references(() => organisations.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  email: varchar("email", { length: 255 }).notNull(),
  accessToken: text("access_token").notNull(),
  refreshToken: text("refresh_token").notNull(),
  accessTokenExpiresAt: timestamp("access_token_expires_at").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});
export type MicrosoftToken = typeof microsoftTokens.$inferSelect;

// =========================================================================
// OAUTH CONNECTIONS — one table for every provider's connected-mailbox/sheet
// token (gmail | google_sheets | microsoft), replacing the three identical
// per-provider tables above. Every existing lookup was already by orgId
// alone (never userId), so the one thing this adds beyond consolidation is a
// real uniqueness guarantee: nothing previously stopped two rows existing
// for the same org, since none of the three old tables had a unique index.
// =========================================================================
export const oauthConnections = pgTable("oauth_connections", {
  id:                   uuid("id").defaultRandom().primaryKey(),
  orgId:                uuid("org_id").references(() => organisations.id, { onDelete: "cascade" }),
  provider:             varchar("provider", { length: 16 }).notNull(), // gmail | google_sheets | microsoft
  userId:               uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  email:                varchar("email", { length: 255 }).notNull(),
  accessToken:          text("access_token").notNull(),
  refreshToken:         text("refresh_token").notNull(),
  accessTokenExpiresAt: timestamp("access_token_expires_at").notNull(),
  createdAt:            timestamp("created_at").notNull().defaultNow(),
  updatedAt:            timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  orgProviderUnique: uniqueIndex("oauth_connections_org_provider_unique").on(t.orgId, t.provider),
}));
export type OauthConnection = typeof oauthConnections.$inferSelect;

// =========================================================================
// SAGE INTACCT CREDENTIALS
// =========================================================================
export const sageIntacctCredentials = pgTable("sage_intacct_credentials", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId:      uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  companyId:   varchar("company_id", { length: 128 }).notNull(),  // Sage company ID
  sageUserId:  varchar("sage_user_id", { length: 128 }).notNull(), // Sage web services user
  password:    text("password").notNull(),                          // encrypted user password
  entityId:    varchar("entity_id", { length: 64 }),               // optional multi-entity location ID
  companyName: varchar("company_name", { length: 255 }),           // fetched from Sage on connect
  createdAt:   timestamp("created_at").notNull().defaultNow(),
  updatedAt:   timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  sage_intacct_credentials_org_unique: uniqueIndex("sage_intacct_credentials_org_unique").on(t.orgId),
}));
export type SageIntacctCredential = typeof sageIntacctCredentials.$inferSelect;

// =========================================================================
// SAGE SYNC LOG
// =========================================================================
export const sageSyncLog = pgTable("sage_sync_log", {
  id:               uuid("id").defaultRandom().primaryKey(),
  orgId:            uuid("org_id").references(() => organisations.id, { onDelete: "cascade" }),
  userId:           uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  syncedAt:         timestamp("synced_at").notNull().defaultNow(),
  status:           varchar("status", { length: 16 }).notNull().default("success"),
  customersCreated: integer("customers_created").default(0),
  invoicesCreated:  integer("invoices_created").default(0),
  invoicesUpdated:  integer("invoices_updated").default(0),
  invoicesClosed:   integer("invoices_closed").default(0),
  creditsCreated:   integer("credits_created").default(0),
  suppliersCreated: integer("suppliers_created").default(0),
  billsCreated:     integer("bills_created").default(0),
  billsUpdated:     integer("bills_updated").default(0),
  errorMessage:     text("error_message"),
  durationMs:       integer("duration_ms"),
});
export type SageSyncLog = typeof sageSyncLog.$inferSelect;

// =========================================================================
// RELATIONS
// =========================================================================
export const customersRelations = relations(customers, ({ many, one }) => ({
  contacts: many(contacts),
  projects: many(projects),
  invoices: many(invoices),
  communications: many(communications),
  accountOwner: one(users, { fields: [customers.accountOwnerId], references: [users.id], relationName: "accountOwner" }),
  collectionOwner: one(users, { fields: [customers.collectionOwnerId], references: [users.id], relationName: "collectionOwner" }),
  rep: one(reps, { fields: [customers.repId], references: [reps.id] }),
  region: one(regions, { fields: [customers.regionId], references: [regions.id] }),
  country: one(countries, { fields: [customers.countryId], references: [countries.id] }),
}));

export const contactsRelations = relations(contacts, ({ one }) => ({
  customer: one(customers, { fields: [contacts.customerId], references: [customers.id] }),
}));

export const projectsRelations = relations(projects, ({ one, many }) => ({
  customer: one(customers, { fields: [projects.customerId], references: [customers.id] }),
  owner: one(users, { fields: [projects.ownerId], references: [users.id] }),
  invoices: many(invoices),
  rep: one(reps, { fields: [projects.repId], references: [reps.id] }),
  region: one(regions, { fields: [projects.regionId], references: [regions.id] }),
  country: one(countries, { fields: [projects.countryId], references: [countries.id] }),
}));

export const invoicesRelations = relations(invoices, ({ one, many }) => ({
  customer: one(customers, { fields: [invoices.customerId], references: [customers.id] }),
  project: one(projects, { fields: [invoices.projectId], references: [projects.id] }),
  collectionOwner: one(users, { fields: [invoices.collectionOwnerId], references: [users.id] }),
  communications: many(communications),
  tasks: many(tasks),
}));

export const communicationsRelations = relations(communications, ({ one }) => ({
  customer: one(customers, { fields: [communications.customerId], references: [customers.id] }),
  invoice: one(invoices, { fields: [communications.invoiceId], references: [invoices.id] }),
  contact: one(contacts, { fields: [communications.contactId], references: [contacts.id] }),
  author: one(users, { fields: [communications.authorId], references: [users.id] }),
}));

export const tasksRelations = relations(tasks, ({ one }) => ({
  customer: one(customers, { fields: [tasks.customerId], references: [customers.id] }),
  invoice: one(invoices, { fields: [tasks.invoiceId], references: [invoices.id] }),
  assignee: one(users, { fields: [tasks.assigneeId], references: [users.id] }),
}));

// =========================================================================
// RATE LIMITS — fixed-window limiter backed by Postgres (see lib/rate-limit.ts)
// =========================================================================
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});


// =========================================================================
// AP — SUPPLIERS
// =========================================================================
export const apSuppliers = pgTable("ap_suppliers", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:          varchar("name", { length: 255 }).notNull(),
  displayName:   varchar("display_name", { length: 255 }),
  code:          varchar("code", { length: 64 }),
  email:         varchar("email", { length: 255 }),
  phone:         varchar("phone", { length: 64 }),
  mobile:        varchar("mobile", { length: 64 }),
  website:       varchar("website", { length: 255 }),
  firstName:     varchar("first_name", { length: 128 }),
  lastName:      varchar("last_name", { length: 128 }),
  address:       text("address"),
  addressStreet: varchar("address_street", { length: 255 }),
  addressLine2:  varchar("address_line2", { length: 255 }),
  addressCity:   varchar("address_city", { length: 128 }),
  addressState:  varchar("address_state", { length: 128 }),
  addressPostcode: varchar("address_postcode", { length: 32 }),
  country:       varchar("country", { length: 64 }),
  currency:      varchar("currency", { length: 8 }).notNull().default("EUR"),
  paymentTerms:  integer("payment_terms").notNull().default(30),
  taxNumber:     varchar("tax_number", { length: 64 }),
  status:        varchar("status", { length: 32 }).notNull().default("Active"),
  riskRating:    varchar("risk_rating", { length: 16 }).notNull().default("Low"),
  notes:         text("notes"),
  qboId:          varchar("qbo_id", { length: 64 }),
  xeroId:         varchar("xero_id", { length: 64 }),
  sageIntacctId:  varchar("sage_intacct_id", { length: 64 }),
  source:         varchar("source", { length: 16 }).notNull().default("native"), // 'native' | 'qbo' | 'xero' | 'sage'
  lastSyncedAt:   timestamp("last_synced_at"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
  updatedAt:     timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  idx_ap_suppliers_org_id: index("idx_ap_suppliers_org_id").on(t.orgId),
}));
export type ApSupplier = typeof apSuppliers.$inferSelect;

// =========================================================================
// AP — SUPPLIER CONTACTS
// =========================================================================
export const apSupplierContacts = pgTable("ap_supplier_contacts", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  supplierId:  uuid("supplier_id").notNull().references(() => apSuppliers.id, { onDelete: "cascade" }),
  name:        varchar("name", { length: 255 }).notNull(),
  title:       varchar("title", { length: 255 }),
  email:       varchar("email", { length: 255 }),
  phone:       varchar("phone", { length: 64 }),
  type:        varchar("type", { length: 32 }).notNull().default("Primary"),
  isPrimary:   boolean("is_primary").notNull().default(false),
  status:      varchar("status", { length: 32 }).notNull().default("Active"),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
  updatedAt:   timestamp("updated_at").notNull().defaultNow(),
});
export type ApSupplierContact = typeof apSupplierContacts.$inferSelect;

// =========================================================================
// AP — CHART OF ACCOUNTS (synced from QBO/Xero)
// =========================================================================
// Chart of Accounts — the canonical account list the GL posts to (QBO shape).
// Formerly `ap_accounts`; renamed in migration 0037. `type`/`subtype` mirror
// QBO's AccountType/AccountSubType; `classification` is the 5-way grouping
// (Asset/Liability/Equity/Revenue/Expense) that P&L vs Balance Sheet reports
// key on; `parent_id` supports sub-accounts; `code` is the account number.
export const accounts = pgTable("accounts", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  externalId:     varchar("external_id", { length: 64 }),        // null for native records
  source:         varchar("source", { length: 16 }).notNull().default("native"), // 'native' | 'qbo' | 'xero' | 'sage'
  code:           varchar("code", { length: 64 }),               // account number
  name:           varchar("name", { length: 255 }).notNull(),
  classification: varchar("classification", { length: 32 }),     // Asset | Liability | Equity | Revenue | Expense
  type:           varchar("type", { length: 64 }),               // QBO AccountType
  subtype:        varchar("subtype", { length: 64 }),            // QBO AccountSubType
  parentId:       uuid("parent_id"),                             // → accounts.id (sub-account)
  currency:       varchar("currency", { length: 8 }),
  status:         varchar("status", { length: 32 }).notNull().default("Active"),
  isSystem:       boolean("is_system").notNull().default(false), // QBO-style protected account — cannot be deleted
  // Seeded by the inventory-accounting template (lib/accounting/account-roles.ts):
  // the role it was created to play. Renameable and renumberable; never re-typed.
  isSystemDefault: boolean("is_system_default").notNull().default(false),
  defaultRole:    varchar("default_role", { length: 32 }),
  isHeader:       boolean("is_header").notNull().default(false),     // grouping only — never posted to
  syncToken:      varchar("sync_token", { length: 32 }),         // provider optimistic-concurrency version
  raw:            jsonb("raw"),
  lastSyncedAt:   timestamp("last_synced_at"),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
  updatedAt:      timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  ap_accounts_org_ext_unique: uniqueIndex("ap_accounts_org_ext_unique").on(t.orgId, t.externalId, t.source),
}));
export type Account = typeof accounts.$inferSelect;

/** @deprecated use `accounts` — kept so un-migrated references keep compiling. */
export const apAccounts = accounts;
/** @deprecated use `Account`. */
export type ApAccount = Account;

// =========================================================================
// AP — ITEMS / PRODUCTS / SERVICES (synced from QBO/Xero)
// =========================================================================
export const apItems = pgTable("ap_items", {
  id:                uuid("id").defaultRandom().primaryKey(),
  orgId:             uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  externalId:        varchar("external_id", { length: 64 }),   // null for native records
  source:            varchar("source", { length: 16 }).notNull().default("native"), // 'native' | 'qbo' | 'xero' | 'sage'
  code:              varchar("code", { length: 64 }),
  name:              varchar("name", { length: 255 }).notNull(),
  description:       text("description"),
  purchaseAccountId: varchar("purchase_account_id", { length: 64 }),
  expenseAccountId:  varchar("expense_account_id", { length: 64 }),
  unitCost:          real("unit_cost"),
  taxRateId:         varchar("tax_rate_id", { length: 64 }),          // default SALES tax
  // 0101: per-item switches (null = the kind's default, so every item made
  // before them behaves exactly as it did) and a separate purchase tax.
  canBeSold:         boolean("can_be_sold"),
  canBePurchased:    boolean("can_be_purchased"),
  purchaseTaxRateId: varchar("purchase_tax_rate_id", { length: 64 }),
  // Sales side (QBO items carry both directions) — used by native records.
  itemType:          varchar("item_type", { length: 32 }).default("Service"), // Service | Non-Inventory | Inventory
  // Inventory kind — the single source of truth for accounting behaviour:
  // FinishedProduct | StockItem | RawMaterial | WorkInProgress | NonInventory | Service
  productType:       varchar("product_type", { length: 24 }).notNull().default("FinishedProduct"),
  // Where this item may be bought from: "restricted" (only its linked
  // suppliers) | "open" (any supplier, base UoM only, no pack configuration —
  // there is no named vendor whose packaging it could describe). See
  // lib/inventory/sourcing.ts; SAP puts the same indicator on the material
  // master rather than on the source list, for the same reason.
  sourcingPolicy:    varchar("sourcing_policy", { length: 16 }).notNull().default("restricted"),
  // 0135: kilograms in ONE base unit (a litre, a case, a bar) so a BOM's weight check can
  // add up non-mass items; mass units need none. Allergens are a fixed picklist (bom-rules).
  weightPerUnitKg:   numeric("weight_per_unit_kg", { precision: 18, scale: 6 }),
  labStrength:       numeric("lab_strength", { precision: 6, scale: 3 }),   // 0206: % of a dye's lab bottle; null = 1%, 0 = weighed dry
  allergens:         text("allergens").array(),
  // 0169: this item is a customer's goods (their fabric), held for them: never bought, sold, costed or used as an ingredient. Left out of
  // Products & Services and every item picker; listed under Dyeing > Customer Materials.
  customerMaterial:  boolean("customer_material").notNull().default(false),
  // 0173: a customer material as picks (lib/dyeing/material-spec.ts); the name is built from them. NULL = typed before 0173.
  materialSpec:      jsonb("material_spec"),
  materialSpecKey:   text("material_spec_key"),
  materialAliases:   text("material_aliases").array(),
  baseUom:           varchar("base_uom", { length: 16 }),
  category:          varchar("category", { length: 128 }),
  minOhQty:          numeric("min_oh_qty", { precision: 16, scale: 6 }).notNull().default("0"),
  unitPrice:         real("unit_price"),
  incomeAccountId:   varchar("income_account_id", { length: 64 }),
  // Perpetual-inventory accounting. Inventory-tracked kinds capitalise purchases
  // to assetAccountId and relieve cogsAccountId on sale/consumption (FIFO by lot).
  assetAccountId:    varchar("asset_account_id", { length: 64 }),   // Inventory asset (balance sheet)
  cogsAccountId:     varchar("cogs_account_id", { length: 64 }),    // Cost of Goods Sold (P&L)
  lotTracked:        boolean("lot_tracked").notNull().default(false),
  // Inventory posting group (tracked kinds only) — decides every account this
  // item's stock posts through. The asset/cogs/income fields above are then
  // Finance-Admin OVERRIDES of the group's role; null = inherit.
  postingGroupId:    uuid("posting_group_id"),
  onHandQty:         numeric("on_hand_qty", { precision: 20, scale: 6 }).notNull().default("0"),   // cached sum of open lots
  invValue:          numeric("inv_value", { precision: 18, scale: 4 }).notNull().default("0"),     // cached total FIFO value on hand
  status:            varchar("status", { length: 32 }).notNull().default("Active"),
  raw:               jsonb("raw"),
  lastSyncedAt:      timestamp("last_synced_at"),
  createdAt:         timestamp("created_at").notNull().defaultNow(),
  updatedAt:         timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  ap_items_org_ext_unique: uniqueIndex("ap_items_org_ext_unique").on(t.orgId, t.externalId, t.source),
}));
export type ApItem = typeof apItems.$inferSelect;

// =========================================================================
// INVENTORY — SKUs (finished-product packaging) & supplier SKUs (raw material)
// =========================================================================
export const itemSkus = pgTable("item_skus", {
  id:                 uuid("id").defaultRandom().primaryKey(),
  orgId:              uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  itemId:             uuid("item_id").notNull().references(() => apItems.id, { onDelete: "cascade" }),
  skuName:            varchar("sku_name", { length: 255 }),
  skuCode:            varchar("sku_code", { length: 64 }),
  innerUnitPackSize:  numeric("inner_unit_pack_size", { precision: 14, scale: 4 }),
  innerPackType:      varchar("inner_pack_type", { length: 32 }),
  unitsInAddlInnerPack: numeric("units_in_addl_inner_pack", { precision: 14, scale: 4 }),
  addlInnerPackType:  varchar("addl_inner_pack_type", { length: 32 }),
  unitsInOuterPack:   numeric("units_in_outer_pack", { precision: 14, scale: 4 }),
  outerPackType:      varchar("outer_pack_type", { length: 32 }),
  upc:                varchar("upc", { length: 64 }),
  createdAt:          timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ item_skus_item_idx: index("item_skus_item_idx").on(t.itemId) }));
export type ItemSku = typeof itemSkus.$inferSelect;

export const itemSupplierSkus = pgTable("item_supplier_skus", {
  id:                 uuid("id").defaultRandom().primaryKey(),
  orgId:              uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  itemId:             uuid("item_id").notNull().references(() => apItems.id, { onDelete: "cascade" }),
  // No FK: ap_suppliers is a compatibility VIEW over parties (migration 0079)
  // and Postgres cannot reference a view. Tenancy is re-checked in the API.
  supplierId:         uuid("supplier_id").notNull(),
  supplierUom:        varchar("supplier_uom", { length: 16 }),
  skuName:            varchar("sku_name", { length: 255 }),                 // OUR name for this sourced SKU
  supplierProductName: varchar("supplier_product_name", { length: 255 }),  // the SUPPLIER's name for it, as on their invoice (0093)
  // LEGACY, no longer written (0140): part numbers now live in item_part_numbers,
  // per pack level. supplier_sku was copied there as the unit-level number;
  // item_code_by_supplier was never used. Drop both in a later migration.
  supplierSku:        varchar("supplier_sku", { length: 64 }),
  itemCodeBySupplier: varchar("item_code_by_supplier", { length: 64 }),
  innerUnitPackSize:  numeric("inner_unit_pack_size", { precision: 14, scale: 4 }),
  innerPackType:      varchar("inner_pack_type", { length: 32 }),
  unitsInOuterPack:   numeric("units_in_outer_pack", { precision: 14, scale: 4 }),
  outerPackType:      varchar("outer_pack_type", { length: 32 }),
  conversionFactor:   numeric("conversion_factor", { precision: 18, scale: 8 }), // base UoM per 1 supplier UoM
  // Commercial terms — the purchasing-info-record half of this link (0089).
  // unitPrice and minOrderQty are per ONE SUPPLIER UoM: the unit the vendor
  // quotes in, so the row reads the same as their price list. A line's rate is
  // derived per pack level in lib/inventory/order-options.ts.
  unitPrice:          numeric("unit_price", { precision: 18, scale: 6 }),   // per ONE supplier UoM — derived from quotedPrice (0092)
  // The price exactly as the supplier quoted it, at the level it was quoted
  // for (0092): unit | inner | outer. Every other level is derived from it.
  quotedPrice:        numeric("quoted_price", { precision: 18, scale: 6 }),
  priceBasis:         varchar("price_basis", { length: 12 }).notNull().default("unit"),
  currency:           varchar("currency", { length: 3 }),   // the SUPPLIER's currency (0092); null = not set / home
  leadTimeDays:       integer("lead_time_days"),
  minOrderQty:        numeric("min_order_qty", { precision: 20, scale: 6 }),
  isPreferred:        boolean("is_preferred").notNull().default(false),
  createdAt:          timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  item_supplier_skus_item_idx: index("item_supplier_skus_item_idx").on(t.itemId),
  item_supplier_skus_supplier_idx: index("item_supplier_skus_supplier_idx").on(t.orgId, t.supplierId),
}));
export type ItemSupplierSku = typeof itemSupplierSkus.$inferSelect;

// Barcodes per packaging level (0091). One row per code so a scan is ONE
// indexed lookup. Owner = a sales SKU, a supplier link, or (both null) the
// item's base unit. `code` is a GTIN normalised to 14 digits (lib/gs1.ts) or,
// for scheme OTHER, any non-GS1 barcode as entered. Unique per owner+level+
// scheme via an expression index in the migration (drizzle cannot declare it);
// "one code never points at two different items" is enforced in
// lib/inventory/identifiers-server.ts, because the SAME GTIN legitimately sits
// on two supplier links when two distributors sell one manufacturer's item.
export const itemIdentifiers = pgTable("item_identifiers", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  itemId:        uuid("item_id").notNull().references(() => apItems.id, { onDelete: "cascade" }),
  itemSkuId:     uuid("item_sku_id").references(() => itemSkus.id, { onDelete: "cascade" }),
  supplierSkuId: uuid("supplier_sku_id").references(() => itemSupplierSkus.id, { onDelete: "cascade" }),
  scheme:        varchar("scheme", { length: 8 }).notNull().default("GTIN"),   // GTIN | OTHER
  code:          varchar("code", { length: 48 }).notNull(),
  packLevel:     varchar("pack_level", { length: 16 }).notNull(),              // unit | inner | addl_inner | outer
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  item_identifiers_code_idx: index("item_identifiers_code_idx").on(t.orgId, t.code),
  item_identifiers_item_idx: index("item_identifiers_item_idx").on(t.orgId, t.itemId),
}));
export type ItemIdentifier = typeof itemIdentifiers.$inferSelect;

// Part-number cross-references (0140): a PARTNER's code for one of our items at
// one pack level. side "supplier" = their part number on a link we buy through
// (X12 VP); side "customer" = their code for what we sell them (X12 BP on their
// order). Unique per partner, not per org (a barcode is per org): `code_key`
// (trimmed, upper-cased) is unique per (org, party, side). The per-level unique
// indexes use COALESCE / partial predicates drizzle cannot declare; they live in
// the migration. Rules: lib/inventory/part-numbers.ts / part-numbers-server.ts.
export const itemPartNumbers = pgTable("item_part_numbers", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  itemId:        uuid("item_id").notNull().references(() => apItems.id, { onDelete: "cascade" }),
  partyId:       uuid("party_id").notNull().references(() => parties.id, { onDelete: "cascade" }),
  side:          varchar("side", { length: 8 }).notNull(),                      // supplier | customer
  supplierSkuId: uuid("supplier_sku_id").references(() => itemSupplierSkus.id, { onDelete: "cascade" }),
  itemSkuId:     uuid("item_sku_id").references(() => itemSkus.id, { onDelete: "cascade" }),
  packLevel:     varchar("pack_level", { length: 16 }).notNull().default("unit"),
  code:          varchar("code", { length: 48 }).notNull(),
  codeKey:       varchar("code_key", { length: 48 }).notNull(),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  item_part_numbers_partner_code_uq: uniqueIndex("item_part_numbers_partner_code_uq").on(t.orgId, t.partyId, t.side, t.codeKey),
  item_part_numbers_item_idx: index("item_part_numbers_item_idx").on(t.orgId, t.itemId),
}));
export type ItemPartNumber = typeof itemPartNumbers.$inferSelect;

// Customer delivery addresses (0141): where a customer takes delivery (stores,
// distribution centres). Same structured address + ISO country + GLN fields as
// stock_locations (0139); `code` is the CUSTOMER's own name for the place,
// which their EDI order may send instead of a GLN. One default per customer,
// one row per code and per GLN: partial unique indexes in the migration (the
// code one is on upper(code), which drizzle cannot declare).
// Rules: lib/customer-ship-to.ts / customer-ship-to-server.ts.
export const partyShipTo = pgTable("party_ship_to", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyId:         uuid("party_id").notNull().references(() => parties.id, { onDelete: "cascade" }),
  name:            varchar("name", { length: 128 }).notNull(),
  code:            varchar("code", { length: 32 }),
  addressStreet:   varchar("address_street", { length: 255 }),
  addressLine2:    varchar("address_line2", { length: 255 }),
  addressCity:     varchar("address_city", { length: 128 }),
  addressState:    varchar("address_state", { length: 128 }),
  addressPostcode: varchar("address_postcode", { length: 32 }),
  countryCode:     varchar("country_code", { length: 2 }),
  gln:             varchar("gln", { length: 13 }),
  contactName:     varchar("contact_name", { length: 128 }),
  contactPhone:    varchar("contact_phone", { length: 64 }),
  isDefault:       boolean("is_default").notNull().default(false),
  status:          varchar("status", { length: 16 }).notNull().default("Active"),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
  updatedAt:       timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  party_ship_to_party_idx: index("party_ship_to_party_idx").on(t.orgId, t.partyId),
}));
export type PartyShipTo = typeof partyShipTo.$inferSelect;

// Supplier contacts (0142): who receives orders, handles invoices, deliveries,
// EDI. NOT the collections `contacts` table (auto-chase, keyed to the customers
// view). One primary per party: partial unique index in the migration.
export const partyContacts = pgTable("party_contacts", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyId:   uuid("party_id").notNull().references(() => parties.id, { onDelete: "cascade" }),
  name:      varchar("name", { length: 128 }).notNull(),
  role:      varchar("role", { length: 16 }).notNull().default("other"),   // purchasing | accounts | logistics | quality | edi | other
  email:     varchar("email", { length: 255 }),
  phone:     varchar("phone", { length: 64 }),
  isPrimary: boolean("is_primary").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  party_contacts_party_idx: index("party_contacts_party_idx").on(t.orgId, t.partyId),
}));
export type PartyContact = typeof partyContacts.$inferSelect;

// =========================================================================
// INVENTORY — FIFO COST LOTS & MOVEMENT LEDGER
// A "lot" is a dated FIFO cost layer created when stock is received (purchase),
// produced (BOM build) or opened. Sales/consumption relieve lots (FIFO or by
// explicit pick), so every unit carries the exact cost it was received at.
// =========================================================================
// =========================================================================
// STOCK LOCATIONS — where inventory physically sits.
//
// Deliberately separate from the `Location` GL dimension in ap_dimensions:
// that one is a reporting tag on a journal line, this one is a real place with
// stock in it. An org can have both and they need not agree.
//
// `parentId` is present from day one so bin-level detail (site -> rack -> bin)
// can be added without a structural migration.
// =========================================================================
// =========================================================================
// INVENTORY POSTING GROUPS — role → account mapping (migration 0095)
// =========================================================================
// Posting never names an account: it names a ROLE (lib/accounting/account-roles.ts)
// and the item's group says which account plays it. `group_type` is RM | WIP |
// FP | TRADING and must match the item kinds that join the group.
export const inventoryPostingGroups = pgTable("inventory_posting_groups", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:            varchar("name", { length: 128 }).notNull(),
  groupType:       varchar("group_type", { length: 16 }).notNull(),
  isDefault:       boolean("is_default").notNull().default(false),
  templateVersion: integer("template_version"),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
  updatedAt:       timestamp("updated_at").notNull().defaultNow(),
});
export type InventoryPostingGroup = typeof inventoryPostingGroups.$inferSelect;

export const postingGroupAccounts = pgTable("posting_group_accounts", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  groupId:   uuid("group_id").notNull().references(() => inventoryPostingGroups.id, { onDelete: "cascade" }),
  role:      varchar("role", { length: 32 }).notNull(),
  accountId: uuid("account_id").notNull().references(() => accounts.id),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  posting_group_accounts_role_unique: uniqueIndex("posting_group_accounts_role_unique").on(t.groupId, t.role),
}));

export const stockLocations = pgTable("stock_locations", {
  id:                 uuid("id").defaultRandom().primaryKey(),
  orgId:              uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  code:               varchar("code", { length: 32 }).notNull(),
  name:               varchar("name", { length: 255 }).notNull(),
  // Store | WIP | FinishedGoods | Transit | Quarantine
  type:               varchar("type", { length: 24 }).notNull().default("Store"),
  parentId:           uuid("parent_id").references((): any => stockLocations.id, { onDelete: "set null" }),
  // NULL = stock here posts to the item's own asset account (what every org
  // does today). Set only when a location's stock must sit in a different
  // balance-sheet account — a transfer between two locations with DIFFERENT
  // accounts posts a real Dr/Cr, one between locations sharing an account is a
  // movement record only.
  inventoryAccountId: uuid("inventory_account_id"),
  isDefault:          boolean("is_default").notNull().default(false),
  status:             varchar("status", { length: 16 }).notNull().default("Active"),
  address:            text("address"),
  // EDI (0139): a structured address beside the free-text one, so a location can be a ship-to.
  addressStreet:      varchar("address_street", { length: 255 }),
  addressLine2:       varchar("address_line2", { length: 255 }),
  addressCity:        varchar("address_city", { length: 128 }),
  addressState:       varchar("address_state", { length: 128 }),
  addressPostcode:    varchar("address_postcode", { length: 32 }),
  countryCode:        varchar("country_code", { length: 2 }),
  gln:                varchar("gln", { length: 13 }),
  note:               text("note"),
  createdAt:          timestamp("created_at").notNull().defaultNow(),
  updatedAt:          timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  // lower(code) in the migration — a duplicate code makes every picking
  // instruction ambiguous, and "MAIN" vs "main" is not a distinction anyone on
  // a warehouse floor intends to draw.
  stock_locations_org_code_unique:    uniqueIndex("stock_locations_org_code_unique").on(t.orgId, t.code),
  // Exactly one default per org: it is what every posting path resolves to when
  // a caller names no location, so two would make that non-deterministic.
  stock_locations_org_default_unique: uniqueIndex("stock_locations_org_default_unique").on(t.orgId).where(sql`${t.isDefault}`),
  stock_locations_org_status_idx:     index("stock_locations_org_status_idx").on(t.orgId, t.status),
}));
export type StockLocation = typeof stockLocations.$inferSelect;

export const inventoryLots = pgTable("inventory_lots", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  itemId:        uuid("item_id").notNull().references(() => apItems.id, { onDelete: "cascade" }),
  skuId:         uuid("sku_id"),                                  // stock SKU (item_skus) for SI/FP; null = base-UoM stock (RM)
  lotNo:         varchar("lot_no", { length: 64 }),               // supplier lot / batch no; auto if blank
  sourceType:    varchar("source_type", { length: 16 }).notNull().default("purchase"), // purchase | production | opening | adjustment
  sourceId:      uuid("source_id"),                               // journal entry / production run id
  supplierId:    uuid("supplier_id"),
  receivedDate:  date("received_date"),
  expiryDate:    date("expiry_date"),                             // GS1 AI (17)
  // The rest of what a GS1-128 label carries (0091). supplierBatchNo is AI (10)
  // exactly as the SUPPLIER printed it — not lotNo, which is ours and unique
  // org-wide; two suppliers may print the same batch number.
  supplierBatchNo: varchar("supplier_batch_no", { length: 64 }),
  // 0136: the supplier SKU this lot was bought as. NULL = never recorded (no-PO receipts, counts,
  // opening stock, production); a BOM's SKU limit REFUSES such a lot (lib/inventory/allocation.ts).
  supplierSkuId:   uuid("supplier_sku_id").references(() => itemSupplierSkus.id, { onDelete: "set null" }),
  productionDate:  date("production_date"),                     // GS1 AI (11)
  bestBeforeDate:  date("best_before_date"),                    // GS1 AI (15)
  origQty:       numeric("orig_qty", { precision: 20, scale: 6 }).notNull(),        // base UoM
  remainingQty:  numeric("remaining_qty", { precision: 20, scale: 6 }).notNull(),
  unitCost:      numeric("unit_cost", { precision: 18, scale: 6 }).notNull(),        // cost per base UoM
  status:        varchar("status", { length: 16 }).notNull().default("Open"),        // Open | Depleted
  note:          text("note"),
  // 0159: NULL = our own stock, exactly as before. Set = stock a CUSTOMER owns and we merely hold
  // (consignment, tolling, contract processing); industry-neutral on purpose. Such a lot has unit cost 0,
  // posts nothing to the ledger, is never drawn by own-stock FIFO, and is left out of the item's cached
  // on-hand quantity. The descriptive fields below are all optional and carry no accounting meaning.
  ownerPartyId:  uuid("owner_party_id"),
  sourceLotNo:   varchar("source_lot_no", { length: 64 }),          // the number the sender (owner) gave this lot
  packageCount:  integer("package_count"),                           // rolls, bags, pallets, drums...
  grossQty:      numeric("gross_qty", { precision: 20, scale: 6 }),  // with packaging, same unit as the quantity
  altQty:        numeric("alt_qty", { precision: 20, scale: 6 }),    // a second measure of the same stock (e.g. metres)
  altUom:        varchar("alt_uom", { length: 16 }),
  descriptor:    varchar("descriptor", { length: 128 }),             // quality / grade / description as the owner names it
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  inventory_lots_owner_idx: index("inventory_lots_owner_idx").on(t.orgId, t.ownerPartyId),
  inventory_lots_item_idx: index("inventory_lots_item_idx").on(t.orgId, t.itemId, t.status),
  // Org-wide, not per-item: a lot code is a physical tag, so a collision
  // across different items is as confusing as one within an item.
  inventory_lots_org_lotno_unique: uniqueIndex("inventory_lots_org_lotno_unique").on(t.orgId, t.lotNo).where(sql`${t.lotNo} IS NOT NULL`),
}));
export type InventoryLot = typeof inventoryLots.$inferSelect;

// Goods a client sent to be processed (0159). A document of its own: it moves quantity and place, never
// money — nothing here posts a journal entry. Its lots are inventory_lots rows with owner_party_id set and
// source_id = this row's id. Voiding is allowed only while none of its lots has been touched.
export const clientReceipts = pgTable("client_receipts", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  receiptNo:    varchar("receipt_no", { length: 32 }),
  partyId:      uuid("party_id").notNull(),              // the client (a customer in parties)
  receivedDate: date("received_date").notNull(),
  clientRef:    varchar("client_ref", { length: 64 }),   // the client's delivery note / gate pass
  locationId:   uuid("location_id"),
  note:         text("note"),
  status:       varchar("status", { length: 12 }).notNull().default("Posted"),   // Posted | Void
  // 0174: the gate pass. gatePassKey is clientRef without capitals or spaces, unique per customer among live receipts (SQL index).
  gatePassKey:  varchar("gate_pass_key", { length: 64 }),
  gatePassDate: date("gate_pass_date"),
  receivedTime: varchar("received_time", { length: 5 }),
  expectedDate: date("expected_date"),
  vehicle:      varchar("vehicle", { length: 40 }),
  driver:       varchar("driver", { length: 80 }),
  photoUrl:     text("photo_url"),
  photoName:    varchar("photo_name", { length: 255 }),
  photoType:    varchar("photo_type", { length: 128 }),
  kind:         varchar("kind", { length: 8 }).notNull().default("receipt"),   // 0175: receipt | rework
  createdBy:    uuid("created_by"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  client_receipts_org_idx: index("client_receipts_org_idx").on(t.orgId, t.partyId),
}));
export type ClientReceipt = typeof clientReceipts.$inferSelect;

// Receiving (0174). Unique and partial indexes live in the SQL migration. Quantities only: nothing here carries a cost.
export const shades = pgTable("shades", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyId:       uuid("party_id").notNull(),
  name:          varchar("name", { length: 80 }).notNull(),
  nameKey:       varchar("name_key", { length: 80 }).notNull(),
  depth:         varchar("depth", { length: 12 }).notNull(),  // light, medium, dark, extra dark (0202)
  colour:        varchar("colour", { length: 16 }),           // 0189: the plain colour (navy, green), apart from the customer's shade name
  pantoneCode:   varchar("pantone_code", { length: 7 }),
  pantoneSuffix: varchar("pantone_suffix", { length: 3 }),
  matchAgainst:  varchar("match_against", { length: 12 }),   // the colour standard (Pantone, Coloro, …, swatch, lab dip)
  colorRef:      varchar("color_ref", { length: 64 }),        // 0181: the number in that standard
  lightSource:   varchar("light_source", { length: 8 }),      // 0194: the light the match is judged under
  // 0202: the second light, and the swatch itself: what the instrument read, and a photo.
  lightSource2:  varchar("light_source2", { length: 8 }),
  fluorescent:   boolean("fluorescent").notNull().default(false),
  reading:       jsonb("reading"),
  photoUrl:      text("photo_url"),
  photoType:     varchar("photo_type", { length: 64 }),
  photoName:     varchar("photo_name", { length: 255 }),
  createdBy:     uuid("created_by"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
});

/** 0205: standard chemicals for a dye type, by total dye. Unique per organisation on lower(name), in SQL only. */
export const chemicalSets = pgTable("chemical_sets", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:      varchar("name", { length: 60 }).notNull(),
  process:   varchar("process", { length: 20 }),
  ratio:     numeric("ratio", { precision: 8, scale: 2 }),
  limits:    jsonb("limits").$type<number[]>().notNull(),
  lines:     jsonb("lines").$type<{ itemId: string; unit: string; amounts: (number | null)[] }[]>().notNull(),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const dyeLots = pgTable("dye_lots", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyId:   uuid("party_id").notNull(),
  shadeId:   uuid("shade_id").notNull().references(() => shades.id),
  dyeLotNo:  varchar("dye_lot_no", { length: 40 }).notNull(),
  noKey:     varchar("no_key", { length: 40 }).notNull(),
  // 0176: the job the lot carries.
  processes:    text("processes").array(),                      // 0180: dye methods, set or changed until a batch is drained
  expectedDate: date("expected_date"),
  labDip:       varchar("lab_dip", { length: 12 }),
  labDipApprovedOn: date("lab_dip_approved_on"),                  // 0183: set when a pending lab dip is approved
  isSample:     boolean("is_sample").notNull().default(false),   // 0178: a sample run is never blocked on a lab dip
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Which steps a line goes through (0177). Null match columns mean "any".
export const processRoutes = pgTable("process_routes", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:       varchar("name", { length: 60 }).notNull(),
  process:    varchar("process", { length: 16 }),
  fabricType: varchar("fabric_type", { length: 8 }),
  form:       varchar("form", { length: 4 }),
  lycra:      boolean("lycra"),
  steps:      text("steps").array().notNull(),
  sortOrder:  integer("sort_order").notNull().default(0),
});

// One line of a batch through one step of its route (0179).
export const batchSteps = pgTable("batch_steps", {
  id:       uuid("id").defaultRandom().primaryKey(),
  orgId:    uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  batchId:  uuid("batch_id").notNull(),
  lotId:    uuid("lot_id").notNull(),
  step:     varchar("step", { length: 12 }).notNull(),
  operator: varchar("operator", { length: 128 }),
  settings: jsonb("settings").notNull().default({}),
  measures: jsonb("measures").notNull().default({}),
  doneBy:   uuid("done_by"),
  doneAt:   timestamp("done_at").notNull().defaultNow(),
}, (t) => ({
  batch_steps_unique: uniqueIndex("batch_steps_unique").on(t.batchId, t.lotId, t.step),
}));

// What a dye lot takes from a received line (0176). The line itself is never altered.
export const dyeLotLines = pgTable("dye_lot_lines", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  dyeLotId:  uuid("dye_lot_id").notNull().references(() => dyeLots.id, { onDelete: "cascade" }),
  lotId:     uuid("lot_id").notNull(),
  rolls:     integer("rolls"),
  kg:        numeric("kg", { precision: 20, scale: 6 }).notNull(),
  gateKg:    numeric("gate_kg", { precision: 20, scale: 6 }),
  route:     text("route").array(),   // 0177: set only when the planner changed it; otherwise the rules decide
  finishes:  text("finishes").array(),   // 0180: null = what was asked at receiving
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// What a customer wants dyed, before the fabric arrives (0185): fabrics across, colours down, kg in each cell. Moves no stock, posts
// nothing. The unique customer number per live order is a partial index in the SQL migration. Rules: lib/dyeing/orders.ts.
export const dyeOrders = pgTable("dye_orders", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  orderNo:      varchar("order_no", { length: 32 }).notNull(),
  partyId:      uuid("party_id").notNull(),
  customerRef:  varchar("customer_ref", { length: 64 }),   // the customer's own order (PDO) number
  refKey:       varchar("ref_key", { length: 64 }),
  orderDate:    date("order_date").notNull(),
  expectedDate: date("expected_date"),
  note:         text("note"),
  status:       varchar("status", { length: 12 }).notNull().default("Open"),   // Open | Closed (no more fabric is coming) | Cancelled
  createdBy:    uuid("created_by"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  dye_orders_org_idx: index("dye_orders_org_idx").on(t.orgId, t.partyId),
}));

export const dyeOrderFabrics = pgTable("dye_order_fabrics", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  orderId:      uuid("order_id").notNull().references(() => dyeOrders.id, { onDelete: "cascade" }),
  itemId:       uuid("item_id").notNull(),
  styleNo:      varchar("style_no", { length: 64 }),
  reqGsm:       numeric("req_gsm", { precision: 10, scale: 2 }),
  reqWidth:     numeric("req_width", { precision: 10, scale: 3 }),
  reqWidthForm: varchar("req_width_form", { length: 4 }),
  processes:    text("processes").array(),
  finishes:     text("finishes").array(),
  sortOrder:    integer("sort_order").notNull().default(0),
}, (t) => ({
  dye_order_fabrics_order_idx: index("dye_order_fabrics_order_idx").on(t.orderId),
}));

export const dyeOrderColours = pgTable("dye_order_colours", {
  id:               uuid("id").defaultRandom().primaryKey(),
  orgId:            uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  orderId:          uuid("order_id").notNull().references(() => dyeOrders.id, { onDelete: "cascade" }),
  shadeId:          uuid("shade_id").notNull().references(() => shades.id),
  labDip:           varchar("lab_dip", { length: 12 }),
  labDipApprovedOn: date("lab_dip_approved_on"),
  expectedDate:     date("expected_date"),   // null = the order's own date
  sortOrder:        integer("sort_order").notNull().default(0),
}, (t) => ({
  dye_order_colours_order_idx: index("dye_order_colours_order_idx").on(t.orderId),
}));

export const dyeOrderLines = pgTable("dye_order_lines", {
  id:       uuid("id").defaultRandom().primaryKey(),
  orgId:    uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  orderId:  uuid("order_id").notNull().references(() => dyeOrders.id, { onDelete: "cascade" }),
  colourId: uuid("colour_id").notNull().references(() => dyeOrderColours.id, { onDelete: "cascade" }),
  fabricId: uuid("fabric_id").notNull().references(() => dyeOrderFabrics.id, { onDelete: "cascade" }),
  kg:       numeric("kg", { precision: 20, scale: 6 }).notNull(),
}, (t) => ({
  dye_order_lines_unique:    uniqueIndex("dye_order_lines_unique").on(t.colourId, t.fabricId),
  dye_order_lines_order_idx: index("dye_order_lines_order_idx").on(t.orderId),
}));

// 0187: a small piece a customer sends to get an answer. NEVER stock. Rules: lib/dyeing/samples.ts.
export const dyeSamples = pgTable("dye_samples", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sampleNo:       varchar("sample_no", { length: 32 }).notNull(),
  partyId:        uuid("party_id").notNull(),
  receivedDate:   date("received_date").notNull(),
  hasFabric:      boolean("has_fabric").notNull().default(true),   // false = only a colour reference came
  shadeId:        uuid("shade_id").references(() => shades.id),
  colour:         varchar("colour", { length: 120 }),              // what was asked, when it is not a shade record yet
  statedFabric:   varchar("stated_fabric", { length: 255 }),       // as the customer described it
  receivedItemId: uuid("received_item_id"),                        // what the store took it for; never changed by a test
  itemId:         uuid("item_id"),                                 // what it is; null = not known yet
  grams:          numeric("grams", { precision: 12, scale: 3 }),
  size:           varchar("size", { length: 60 }),
  hasStandard:    boolean("has_standard").notNull().default(false),
  standardPlace:  varchar("standard_place", { length: 120 }),
  reading:        jsonb("reading"),                                // 0195: SwatchReading of the colour asked for, lib/dyeing/colour-reading.ts
  customerRef:    varchar("customer_ref", { length: 64 }),
  neededBy:       date("needed_by"),
  note:           text("note"),
  photoUrl:       text("photo_url"),
  photoName:      varchar("photo_name", { length: 255 }),
  photoType:      varchar("photo_type", { length: 128 }),
  // 0201: what the customer asked for (lib/dyeing/sample-request.ts).
  kind:           varchar("kind", { length: 8 }).notNull().default("dip"),          // dip | repeat | test
  repeatOfId:     uuid("repeat_of_id").references((): AnyPgColumn => dyeSamples.id, { onDelete: "set null" }),
  light1:         varchar("light1", { length: 4 }),
  light2:         varchar("light2", { length: 4 }),
  optionsWanted:  integer("options_wanted"),
  tolerance:      numeric("tolerance", { precision: 4, scale: 2 }),                 // the buyer's, dE CMC 2:1; shown, never judged by the app
  returnSwatch:   boolean("return_swatch").notNull().default(false),
  returnFabric:   boolean("return_fabric").notNull().default(false),
  incomingState:  varchar("incoming_state", { length: 12 }),
  processes:      text("processes").array(),
  finishes:       text("finishes").array(),
  brand:          varchar("brand", { length: 120 }),                                // whose goods they become: the customer's own buyer
  orderRef:       varchar("order_ref", { length: 64 }),
  styleNo:        varchar("style_no", { length: 64 }),
  season:         varchar("season", { length: 32 }),
  endUse:         varchar("end_use", { length: 12 }),
  contact:        varchar("contact", { length: 120 }),
  rush:           boolean("rush").notNull().default(false),
  tests:          text("tests").array(),
  testStandard:   varchar("test_standard", { length: 120 }),
  washTemp:       integer("wash_temp"),
  status:         varchar("status", { length: 12 }).notNull().default("Open"),   // Open | Closed | Cancelled
  statusReason:   varchar("status_reason", { length: 255 }),
  createdBy:      uuid("created_by"),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
  updatedAt:      timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  noUq:     uniqueIndex("dye_samples_no_unique").on(t.orgId, t.sampleNo),
  partyIdx: index("dye_samples_party_idx").on(t.orgId, t.partyId),
}));

// 0188: a customer's yes to one shade on one main fabric. Never deleted: it is withdrawn, and gives up its rows in colour_approval_fabrics.
export const colourApprovals = pgTable("colour_approvals", {
  id:               uuid("id").defaultRandom().primaryKey(),
  orgId:            uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  approvalNo:       varchar("approval_no", { length: 32 }).notNull(),
  partyId:          uuid("party_id").notNull(),
  shadeId:          uuid("shade_id").notNull().references(() => shades.id),
  itemId:           uuid("item_id").notNull(),                       // the main fabric
  formulaId:        uuid("formula_id").notNull().references((): AnyPgColumn => formulas.id),
  dipId:            uuid("dip_id").notNull(),                        // the lab dip last approved
  approvedOn:       date("approved_on").notNull(),
  withdrawnOn:      date("withdrawn_on"),
  withdrawnReason:  varchar("withdrawn_reason", { length: 255 }),
  withdrawnFabrics: uuid("withdrawn_fabrics").array(),               // what it covered
  cardCode:         varchar("card_code", { length: 32 }).notNull().default(sql`replace(gen_random_uuid()::text, '-', '')`),   // 0190: random, in the card's QR code
  createdBy:        uuid("created_by"),
  createdAt:        timestamp("created_at").notNull().defaultNow(),
  updatedAt:        timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  noUq:     uniqueIndex("colour_approvals_no_unique").on(t.orgId, t.approvalNo),
  cardUq:   uniqueIndex("colour_approvals_card_unique").on(t.cardCode),
  partyIdx: index("colour_approvals_party_idx").on(t.orgId, t.partyId, t.shadeId),
}));

// Every fabric a live approval covers, its main one included. A shade is approved once per fabric.
export const colourApprovalFabrics = pgTable("colour_approval_fabrics", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  approvalId: uuid("approval_id").notNull().references(() => colourApprovals.id, { onDelete: "cascade" }),
  shadeId:    uuid("shade_id").notNull().references(() => shades.id),
  itemId:     uuid("item_id").notNull(),
}, (t) => ({
  shadeUq:     uniqueIndex("colour_approval_fabrics_unique").on(t.orgId, t.shadeId, t.itemId),
  approvalIdx: index("colour_approval_fabrics_approval_idx").on(t.approvalId),
}));

// One small dyed piece sent for a sample, with the amounts it was dyed with frozen in `recipe` (LabRecipe, lib/dyeing/lab-dips.ts).
export const labDips = pgTable("lab_dips", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sampleId:    uuid("sample_id").notNull().references(() => dyeSamples.id, { onDelete: "cascade" }),
  round:       integer("round").notNull(),
  option:      varchar("option", { length: 1 }).notNull(),
  recipe:      jsonb("recipe").notNull(),
  swatchPlace: varchar("swatch_place", { length: 120 }),
  note:        varchar("note", { length: 500 }),
  sentDate:    date("sent_date"),
  decision:    varchar("decision", { length: 12 }).notNull().default("Pending"),   // Pending | Approved | Adjust | Rejected | NotChosen
  decidedOn:   date("decided_on"),
  saidBy:      varchar("said_by", { length: 80 }),
  reason:      varchar("reason", { length: 20 }),
  answerNote:  varchar("answer_note", { length: 500 }),
  reading:     jsonb("reading"),                                                   // 0191: DipReading, lib/dyeing/colour-reading.ts
  formulaId:   uuid("formula_id").references((): AnyPgColumn => formulas.id),       // the formula it became when approved
  approvalId:  uuid("approval_id").references(() => colourApprovals.id, { onDelete: "set null" }),
  photoUrl:    text("photo_url"),
  photoName:   varchar("photo_name", { length: 255 }),
  photoType:   varchar("photo_type", { length: 128 }),
  createdBy:   uuid("created_by"),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  placeUq: uniqueIndex("lab_dips_place_unique").on(t.sampleId, t.round, t.option),
  orgIdx:  index("lab_dips_org_idx").on(t.orgId, t.decision),
}));

// 0203: the colour file as it came, with the one sample, lab dip or colour its reading was taken from (a CHECK in the migration). lib/dyeing/colour-files-server.ts
export const colourFiles = pgTable("colour_files", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sampleId:  uuid("sample_id").references(() => dyeSamples.id, { onDelete: "cascade" }),
  dipId:     uuid("dip_id").references(() => labDips.id, { onDelete: "cascade" }),
  shadeId:   uuid("shade_id").references(() => shades.id, { onDelete: "cascade" }),
  fileName:  varchar("file_name", { length: 255 }).notNull(),
  content:   text("content").notNull(),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  sampleUq: uniqueIndex("colour_files_sample_unique").on(t.sampleId),
  dipUq:    uniqueIndex("colour_files_dip_unique").on(t.dipId),
  shadeUq:  uniqueIndex("colour_files_shade_unique").on(t.shadeId),
  orgIdx:   index("colour_files_org_idx").on(t.orgId),
}));

// 0187: what the lab found, of one sample or one received lot (never both). Never edited: a new test is a new revision.
export const fabricTests = pgTable("fabric_tests", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sampleId:   uuid("sample_id").references(() => dyeSamples.id, { onDelete: "cascade" }),
  lotId:      uuid("lot_id").references(() => inventoryLots.id, { onDelete: "cascade" }),
  revision:   integer("revision").notNull(),
  testDate:   date("test_date").notNull(),
  testedBy:   varchar("tested_by", { length: 80 }),
  method:     varchar("method", { length: 120 }),
  note:       varchar("note", { length: 500 }),
  figures:    jsonb("figures").notNull(),
  itemBefore: uuid("item_before"),
  itemAfter:  uuid("item_after"),   // 0204: null while nobody knows which fabric it is
  createdBy:  uuid("created_by"),
  createdAt:  timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  sampleUq: uniqueIndex("fabric_tests_sample_unique").on(t.sampleId, t.revision).where(sql`${t.sampleId} IS NOT NULL`),
  lotUq:    uniqueIndex("fabric_tests_lot_unique").on(t.lotId, t.revision).where(sql`${t.lotId} IS NOT NULL`),
  itemIdx:  index("fabric_tests_item_idx").on(t.orgId, t.itemAfter),
}));

export const lotReceiving = pgTable("lot_receiving", {
  lotId:          uuid("lot_id").primaryKey().references(() => inventoryLots.id, { onDelete: "cascade" }),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  receiptId:      uuid("receipt_id"),
  orderLineId:    uuid("order_line_id").references(() => dyeOrderLines.id),   // 0185: the order line these goods came against
  shadeId:        uuid("shade_id").references(() => shades.id),
  dyeLotId:       uuid("dye_lot_id").references(() => dyeLots.id, { onDelete: "set null" }),
  processes:      text("processes").array(),   // 0180: what the exporter asked for, if it was stated
  finishes:       text("finishes").array(),
  pdoNo:          varchar("pdo_no", { length: 64 }),
  styleNo:        varchar("style_no", { length: 64 }),
  exporterRef:    varchar("exporter_ref", { length: 64 }),
  reqGsm:         numeric("req_gsm", { precision: 10, scale: 2 }),
  reqWidth:       numeric("req_width", { precision: 10, scale: 3 }),
  reqWidthForm:   varchar("req_width_form", { length: 4 }),
  greyGsm:        numeric("grey_gsm", { precision: 10, scale: 2 }),
  greyWidth:      numeric("grey_width", { precision: 10, scale: 3 }),
  greyWidthForm:  varchar("grey_width_form", { length: 4 }),
  rollsGate:      integer("rolls_gate"),
  weightGate:     numeric("weight_gate", { precision: 20, scale: 6 }),
  method:         varchar("method", { length: 6 }),
  rollsReceived:  integer("rolls_received"),
  weightReceived: numeric("weight_received", { precision: 20, scale: 6 }),
  diffReason:     varchar("diff_reason", { length: 16 }),
  diffNote:       varchar("diff_note", { length: 255 }),
  fabricCheck:     varchar("fabric_check", { length: 3 }),   // 0190: does it look like the approved fabric? yes | no | null = not checked
  fabricCheckNote: varchar("fabric_check_note", { length: 255 }),
});

// Rework returns (0175): goods a customer sends back. The header is a client_receipts row (kind "rework"), so one gate pass
// number can never be taken twice. Quantities only. lotId has no FK: a void removes a lot it made and keeps the line.
export const reworkLines = pgTable("rework_lines", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  receiptId:       uuid("receipt_id").notNull().references(() => clientReceipts.id, { onDelete: "cascade" }),
  lineNo:          integer("line_no").notNull().default(1),
  lotId:           uuid("lot_id").notNull(),
  deliveryLineId:  uuid("delivery_line_id"),
  originalBatchId: uuid("original_batch_id"),
  noOriginal:      boolean("no_original").notNull().default(false),
  itemId:          uuid("item_id").notNull(),
  shadeId:         uuid("shade_id").references(() => shades.id),
  rollsGate:       integer("rolls_gate"),
  weightGate:      numeric("weight_gate", { precision: 20, scale: 6 }),
  method:          varchar("method", { length: 6 }),
  rollsReceived:   integer("rolls_received"),
  weightReceived:  numeric("weight_received", { precision: 20, scale: 6 }).notNull(),
  rolls:           text("rolls"),
  diffReason:      varchar("diff_reason", { length: 16 }),
  diffNote:        varchar("diff_note", { length: 255 }),
  reason:          varchar("reason", { length: 60 }).notNull(),
  fault:           varchar("fault", { length: 8 }).notNull().default("review"),   // review | dyer | exporter
  work:            varchar("work", { length: 8 }).notNull(),
  charge:          boolean("charge").notNull().default(false),
  overQty:         numeric("over_qty", { precision: 20, scale: 6 }).notNull().default("0"),
  overReason:      varchar("over_reason", { length: 255 }),
  priorCard:       jsonb("prior_card"),
}, (t) => ({
  rework_lines_lot_idx:     index("rework_lines_lot_idx").on(t.orgId, t.lotId),
  rework_lines_receipt_idx: index("rework_lines_receipt_idx").on(t.receiptId),
}));

export const reworkReasons = pgTable("rework_reasons", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:      varchar("name", { length: 60 }).notNull(),
  nameKey:   varchar("name_key", { length: 60 }).notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const lotWeightCorrections = pgTable("lot_weight_corrections", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  lotId:     uuid("lot_id").notNull().references(() => inventoryLots.id, { onDelete: "cascade" }),
  oldWeight: numeric("old_weight", { precision: 20, scale: 6 }).notNull(),
  newWeight: numeric("new_weight", { precision: 20, scale: 6 }).notNull(),
  reason:    varchar("reason", { length: 255 }).notNull(),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const receivingSettings = pgTable("receiving_settings", {
  orgId:          uuid("org_id").primaryKey().references(() => organisations.id, { onDelete: "cascade" }),
  weightLimitPct: numeric("weight_limit_pct", { precision: 6, scale: 2 }).notNull().default("1"),
  labDipProcesses: text("lab_dip_processes").array(),   // 0178: null = every dyeing process
  chemLeadDays:    integer("chem_lead_days"),
  gsmTolerancePct: numeric("gsm_tolerance_pct", { precision: 5, scale: 2 }),   // 0179
  approvalRule:    varchar("approval_rule", { length: 4 }).notNull().default("off"),   // 0190: off | warn | hold
  daysAfterDyeing: integer("days_after_dyeing"),        // 0197: null = measured from past batches
});

export const processLimits = pgTable("process_limits", {
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  process:        varchar("process", { length: 16 }).notNull(),
  lossPct:        numeric("loss_pct", { precision: 6, scale: 2 }).notNull(),
  maxShortenPct:  numeric("max_shorten_pct", { precision: 6, scale: 2 }).notNull(),
  maxLengthenPct: numeric("max_lengthen_pct", { precision: 6, scale: 2 }).notNull(),
}, (t) => ({ process_limits_pk: primaryKey({ columns: [t.orgId, t.process] }) }));

export const exporterReceivingSettings = pgTable("exporter_receiving_settings", {
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyId:      uuid("party_id").notNull(),
  wastageBasis: varchar("wastage_basis", { length: 8 }).notNull().default("received"),
}, (t) => ({ exporter_receiving_settings_pk: primaryKey({ columns: [t.orgId, t.partyId] }) }));

// Re-lotting (0159): stock moved out of one lot into another, with the link kept. A supplier's lot becomes
// one or more of our own internal lots (or several lots merge into one) without changing what the stock is
// or what it cost. from_lot -> to_lot, qty in the item's base unit. One relot document = one relot_id.
export const lotRelots = pgTable("lot_relots", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  relotId:   uuid("relot_id").notNull(),
  relotNo:   varchar("relot_no", { length: 32 }),
  fromLotId: uuid("from_lot_id").notNull(),
  toLotId:   uuid("to_lot_id").notNull(),
  qty:       numeric("qty", { precision: 20, scale: 6 }).notNull(),
  relotDate: date("relot_date").notNull(),
  reason:    varchar("reason", { length: 64 }),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  lot_relots_from_idx: index("lot_relots_from_idx").on(t.orgId, t.fromLotId),
  lot_relots_to_idx:   index("lot_relots_to_idx").on(t.orgId, t.toLotId),
}));

// Roll list (0172): a customer's lot weighed roll by roll. A roll is taken while its batch is not Cancelled.
export const lotRolls = pgTable("lot_rolls", {
  id:      uuid("id").defaultRandom().primaryKey(),
  orgId:   uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  lotId:   uuid("lot_id").notNull().references(() => inventoryLots.id, { onDelete: "cascade" }),
  rollNo:  integer("roll_no").notNull(),
  tag:     varchar("tag", { length: 40 }),
  weight:  numeric("weight", { precision: 20, scale: 6 }).notNull(),
  batchId: uuid("batch_id"),   // FK to process_batches, ON DELETE set null (in SQL)
  dyeLotId: uuid("dye_lot_id"),   // 0176: the dye lot this roll was taken into
}, (t) => ({
  lot_rolls_lot_no_unique: uniqueIndex("lot_rolls_lot_no_unique").on(t.lotId, t.rollNo),
  lot_rolls_batch_idx:     index("lot_rolls_batch_idx").on(t.orgId, t.batchId),
}));

// Job card (0171): what a customer asked for on one lot of their goods. One per lot; re-lot and merge carry it on.
export const lotJobCards = pgTable("lot_job_cards", {
  lotId:        uuid("lot_id").primaryKey().references(() => inventoryLots.id, { onDelete: "cascade" }),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  shade:        varchar("shade", { length: 80 }),
  wash:         varchar("wash", { length: 80 }),
  promisedDate: date("promised_date"),
  note:         varchar("note", { length: 500 }),
  updatedBy:    uuid("updated_by"),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  lot_job_cards_org_idx: index("lot_job_cards_org_idx").on(t.orgId, t.promisedDate),
}));

// Where a lot's REMAINING quantity physically sits. The lot stays the cost
// layer and the identity (FIFO order, unique lot code, genealogy); this is a
// physical overlay on top of it. Splitting lots per location was the
// alternative and was rejected — it multiplies lot codes, breaks the org-wide
// unique lot number that traceability depends on, and makes FIFO ambiguous.
//
// A row exists only while it holds a positive quantity and is deleted at zero,
// so this table stays proportional to live stock. History lives in
// inventory_movements.
//
// INVARIANT, checked by lib/accounting/reconcile.ts:
//   inventory_lots.remaining_qty = SUM(inventory_lot_locations.qty) per lot.
// "No rows" counts as zero, which is why a depleted lot correctly has none.
export const inventoryLotLocations = pgTable("inventory_lot_locations", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  lotId:      uuid("lot_id").notNull().references(() => inventoryLots.id, { onDelete: "cascade" }),
  locationId: uuid("location_id").notNull().references(() => stockLocations.id, { onDelete: "restrict" }),
  qty:        numeric("qty", { precision: 20, scale: 6 }).notNull().default("0"),
  createdAt:  timestamp("created_at").notNull().defaultNow(),
  updatedAt:  timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  inventory_lot_locations_lot_location_unique: uniqueIndex("inventory_lot_locations_lot_location_unique").on(t.lotId, t.locationId),
  inventory_lot_locations_org_location_idx:    index("inventory_lot_locations_org_location_idx").on(t.orgId, t.locationId),
}));
export type InventoryLotLocation = typeof inventoryLotLocations.$inferSelect;

export const inventoryMovements = pgTable("inventory_movements", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  itemId:        uuid("item_id").notNull().references(() => apItems.id, { onDelete: "cascade" }),
  skuId:         uuid("sku_id"),
  lotId:         uuid("lot_id"),
  movementType:  varchar("movement_type", { length: 24 }).notNull(), // receipt | issue_sale | issue_production | produce | adjustment | transfer
  // Where the stock came FROM and went TO. A receipt carries only `to`, an
  // issue only `from`, a transfer both. Reversal reads these back to restore
  // quantity to the exact location it left, rather than to the org default.
  // NULL on rows written before locations existed (migration 0087) — those are
  // deliberately not back-filled, because the placement was never observed.
  fromLocationId: uuid("from_location_id").references(() => stockLocations.id, { onDelete: "set null" }),
  toLocationId:   uuid("to_location_id").references(() => stockLocations.id, { onDelete: "set null" }),
  qty:           numeric("qty", { precision: 20, scale: 6 }).notNull(),   // signed: + into stock, - out
  unitCost:      numeric("unit_cost", { precision: 18, scale: 6 }),
  totalCost:     numeric("total_cost", { precision: 18, scale: 4 }),
  refType:       varchar("ref_type", { length: 32 }),   // Bill | Invoice | SalesReceipt | ProductionRun | Adjustment
  refId:         uuid("ref_id"),
  entryId:       uuid("entry_id"),                       // linked journal entry
  movementDate:  date("movement_date"),
  note:          text("note"),
  createdBy:     uuid("created_by"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  inventory_movements_item_idx: index("inventory_movements_item_idx").on(t.orgId, t.itemId),
  inventory_movements_ref_idx:  index("inventory_movements_ref_idx").on(t.refType, t.refId),
}));
export type InventoryMovement = typeof inventoryMovements.$inferSelect;

// =========================================================================
// STOCK TRANSFERS — move stock between locations.
//
// A transfer changes WHERE stock is, never what it cost: no lot is created, no
// lot balance changes, and the FIFO cost layer keeps its identity. Only the
// placement (inventory_lot_locations) moves. The GL is touched solely when the
// two locations map to different inventory accounts.
// =========================================================================
export const stockTransfers = pgTable("stock_transfers", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  transferNo:     varchar("transfer_no", { length: 32 }),
  transferDate:   date("transfer_date").notNull(),
  fromLocationId: uuid("from_location_id").notNull().references(() => stockLocations.id, { onDelete: "restrict" }),
  toLocationId:   uuid("to_location_id").notNull().references(() => stockLocations.id, { onDelete: "restrict" }),
  status:         varchar("status", { length: 16 }).notNull().default("Posted"), // Posted | Reversed
  // NULL when both locations post to the same inventory account — the ordinary
  // case. Nothing changed in the books, so a zero-value journal entry would be
  // noise in the ledger rather than information.
  entryId:        uuid("entry_id"),
  totalCost:      numeric("total_cost", { precision: 18, scale: 4 }).notNull().default("0"),
  notes:          text("notes"),
  createdBy:      uuid("created_by"),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
  updatedAt:      timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  stock_transfers_org_date_idx: index("stock_transfers_org_date_idx").on(t.orgId, t.transferDate),
}));
export type StockTransfer = typeof stockTransfers.$inferSelect;

export const stockTransferLines = pgTable("stock_transfer_lines", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  transferId:  uuid("transfer_id").notNull().references(() => stockTransfers.id, { onDelete: "cascade" }),
  itemId:      uuid("item_id").notNull(),
  skuId:       uuid("sku_id"),
  // The exact cost layer moved. A transfer is specific-identification by
  // nature — you pick up particular boxes and carry them — so the line records
  // which lot actually moved rather than re-deriving it later.
  lotId:       uuid("lot_id"),
  qty:         numeric("qty", { precision: 20, scale: 6 }).notNull().default("0"),
  unitCost:    numeric("unit_cost", { precision: 18, scale: 6 }).notNull().default("0"),
  amount:      numeric("amount", { precision: 18, scale: 4 }).notNull().default("0"),
  description: text("description"),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  stock_transfer_lines_transfer_idx: index("stock_transfer_lines_transfer_idx").on(t.transferId),
}));
export type StockTransferLine = typeof stockTransferLines.$inferSelect;

// =========================================================================
// BILL OF MATERIALS (BOM) — recipe defining what inputs produce which outputs
// =========================================================================
export const boms = pgTable("boms", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  code:            varchar("code", { length: 64 }),          // BOM ID e.g. SBOM_Dough...
  name:            varchar("name", { length: 255 }).notNull(),
  outputItemId:    uuid("output_item_id"),                    // primary produced item (FK ap_items)
  outputSkuId:     uuid("output_sku_id"),                     // which packaging SKU (item_skus) this BOM produces
  status:          varchar("status", { length: 16 }).notNull().default("Active"), // Active | Draft | Archived
  batchType:       varchar("batch_type", { length: 16 }).notNull().default("Output"), // Output | Input
  // Always stored in the OUTPUT ITEM'S BASE unit, so every consumer (MOs, costing) is unchanged.
  // numeric(20,6) since 0137: a batch typed in lb or oz converts to many decimals of kg, and at scale 4 it read back different.
  batchSize:       numeric("batch_size", { precision: 20, scale: 6 }).notNull().default("1"),
  // 0137: the unit the author counted the batch in (same dimension as the item's base unit). null = the base unit.
  // Display and entry only: batch_size above is already converted.
  batchUom:        varchar("batch_uom", { length: 16 }),
  expYield:        numeric("exp_yield", { precision: 9, scale: 4 }),   // expected yield %
  processingStep:  varchar("processing_step", { length: 64 }),
  notes:           text("notes"),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
  updatedAt:       timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  boms_org_idx: index("boms_org_idx").on(t.orgId, t.status),
}));
export type Bom = typeof boms.$inferSelect;

// Where work is done, and what an hour of it costs (0099). The RATE lives here,
// not on the item or the BOM: a wage change is one edit, and one item made on
// two lines can cost differently on each.
export const workCentres = pgTable("work_centres", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  code:         varchar("code", { length: 32 }),
  name:         varchar("name", { length: 128 }).notNull(),
  labourRate:   numeric("labour_rate", { precision: 18, scale: 6 }).notNull().default("0"),    // per hour
  overheadRate: numeric("overhead_rate", { precision: 18, scale: 6 }).notNull().default("0"),  // per hour
  status:       varchar("status", { length: 16 }).notNull().default("Active"),
  // 0160: capacity. All optional: null max = no limit, so a centre with none behaves exactly as before.
  kind:          varchar("kind", { length: 16 }),                         // free label: winch, jet, press, mixer…
  maxLoad:       numeric("max_load", { precision: 20, scale: 6 }),        // largest load, in loadUom
  minLoad:       numeric("min_load", { precision: 20, scale: 6 }),        // smallest worthwhile load
  loadUom:       varchar("load_uom", { length: 16 }),                     // display label for the load (kg, l, pcs)
  cycleHours:    numeric("cycle_hours", { precision: 16, scale: 6 }),     // typical time of one load
  parallelUnits: integer("parallel_units").notNull().default(1),          // identical machines in this centre
  hoursPerDay:   numeric("hours_per_day", { precision: 6, scale: 2 }),    // 0170: working hours of one machine in a day
  liquorRatio:   numeric("liquor_ratio", { precision: 8, scale: 2 }),     // 0176: litres of bath per kg this machine runs at
  // 0177: the route steps this machine does (lib/dyeing/routes.ts), the fabric form it takes, and the clean-down before a lighter shade.
  steps:             text("steps").array(),
  fabricForm:        varchar("fabric_form", { length: 4 }),
  changeoverMinutes: integer("changeover_minutes"),
  shadeDepths:       text("shade_depths").array(),       // 0178: null = any depth
  boiledOutAt:       timestamp("boiled_out_at"),         // 0178: last clean-down
  createdAt:    timestamp("created_at").notNull().defaultNow(),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
});
export type WorkCentre = typeof workCentres.$inferSelect;

// A machine load (0160): a planned quantity run on one work centre. It may mix pieces of several lots (the
// lots' own balances are untouched; a load only plans), and a lot may feed several loads. Optional link to an MO.
export const processBatches = pgTable("process_batches", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  batchNo:      varchar("batch_no", { length: 32 }),          // the internal run-lot number (PB- series)
  workCentreId: uuid("work_centre_id").notNull().references(() => workCentres.id),
  dyeLotId:     uuid("dye_lot_id"),                            // 0176
  liquorRatio:  numeric("liquor_ratio", { precision: 8, scale: 2 }),   // 0176
  daySeq:       integer("day_seq"),                             // 0178: order within its planned day
  startOverrideReason: varchar("start_override_reason", { length: 255 }),   // 0178: why a blocked batch was started
  // 0179: the bath emptied (chemicals are used up then), why without a matched shade, and chemicals added at the bath.
  drainedAt:    timestamp("drained_at"),
  drainOverrideReason: varchar("drain_override_reason", { length: 255 }),
  additions:    jsonb("additions"),
  moId:         uuid("mo_id"),
  seq:          integer("seq").notNull().default(1),
  plannedQty:   numeric("planned_qty", { precision: 20, scale: 6 }).notNull(),
  status:       varchar("status", { length: 12 }).notNull().default("Planned"),   // Planned | Running | Done | Cancelled
  plannedStart: date("planned_start"),
  ownerPartyId: uuid("owner_party_id"),                       // set when the lots belong to a customer
  // 0161: the approved formula used on this load and the quantities frozen at that moment (lib/formulas/formula.ts).
  formulaId:    uuid("formula_id"),
  formulaSnapshot: jsonb("formula_snapshot"),
  // 0162: what a finished load actually took in and gave out, who ran it, and the load it re-runs (with a reason).
  actualInQty:  numeric("actual_in_qty", { precision: 20, scale: 6 }),
  actualOutQty: numeric("actual_out_qty", { precision: 20, scale: 6 }),
  operator:     varchar("operator", { length: 128 }),
  completionNote: varchar("completion_note", { length: 255 }),
  rerunOfId:    uuid("rerun_of_id"),
  rerunReason:  varchar("rerun_reason", { length: 16 }),
  // 0175: rework of goods a customer sent back. reworkLineId marks the rework stream (kept on its re-runs); fromReturn marks
  // the batch that takes the returned goods, which holds its quantity although it re-runs an earlier batch.
  reworkLineId: uuid("rework_line_id"),
  fromReturn:   boolean("from_return").notNull().default(false),
  // 0166: the formula's dyes and chemicals were used up (claim), what they cost at lot cost, and the entry that posted it.
  consumedAt:   timestamp("consumed_at"),
  ingredientCost: numeric("ingredient_cost", { precision: 18, scale: 4 }),
  consumptionEntryId: uuid("consumption_entry_id"),
  // 0167: what was actually weighed, lot by lot ([{ itemId, picks: [{ lotId, qty }] }]); null = use the formula's plan.
  ingredientActuals: jsonb("ingredient_actuals"),
  // 0168: what the load cost to RUN (labour and overhead for its hours, plus utilities): usage entered, the cost, and how it was worked out.
  // A costing record only; nothing posts from it.
  utilityUsage: jsonb("utility_usage"),
  serviceCost: numeric("service_cost", { precision: 18, scale: 4 }),
  serviceCostDetail: jsonb("service_cost_detail"),
  note:         varchar("note", { length: 255 }),
  startedAt:    timestamp("started_at"),
  endedAt:      timestamp("ended_at"),
  createdBy:    uuid("created_by"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  process_batches_org_idx: index("process_batches_org_idx").on(t.orgId, t.workCentreId, t.status),
  process_batches_mo_idx: index("process_batches_mo_idx").on(t.orgId, t.moId),
}));

export const processBatchLots = pgTable("process_batch_lots", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  batchId:   uuid("batch_id").notNull().references(() => processBatches.id, { onDelete: "cascade" }),
  lotId:     uuid("lot_id").notNull(),
  qty:       numeric("qty", { precision: 20, scale: 6 }).notNull(),
  rolls:     integer("rolls"),   // 0176: whole rolls of this lot in this batch
  outQty:    numeric("out_qty", { precision: 20, scale: 6 }),   // 0179: finished kg of this line, weighed at its last step
  outRolls:  integer("out_rolls"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  process_batch_lots_batch_idx: index("process_batch_lots_batch_idx").on(t.batchId),
  process_batch_lots_lot_idx: index("process_batch_lots_lot_idx").on(t.orgId, t.lotId),
}));

// A delivery of goods a CUSTOMER owns back to them after processing (0163). Quantity and lot number only: it posts no ledger entry,
// cost or value, and is separate from Shipping. `released_qty` is what the line frees on the customer's lot (what went out plus
// the lot's share of process loss); it reduces the lot's remaining quantity and the quantity machine loads hold on that lot.
export const customerDeliveries = pgTable("customer_deliveries", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  deliveryNo:   varchar("delivery_no", { length: 32 }),
  vehicle:      varchar("vehicle", { length: 40 }),
  driver:       varchar("driver", { length: 80 }),
  partyId:      uuid("party_id").notNull(),
  deliveryDate: date("delivery_date").notNull(),
  ref:          varchar("ref", { length: 64 }),
  note:         varchar("note", { length: 255 }),
  status:       varchar("status", { length: 8 }).notNull().default("Posted"),   // Posted | Void
  createdBy:    uuid("created_by"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  customer_deliveries_org_idx: index("customer_deliveries_org_idx").on(t.orgId, t.partyId, t.status),
}));

export const customerDeliveryLines = pgTable("customer_delivery_lines", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  deliveryId:  uuid("delivery_id").notNull().references(() => customerDeliveries.id, { onDelete: "cascade" }),
  batchId:     uuid("batch_id").notNull(),
  lotId:       uuid("lot_id").notNull(),
  qtyOut:      numeric("qty_out", { precision: 20, scale: 6 }).notNull(),
  releasedQty: numeric("released_qty", { precision: 20, scale: 6 }).notNull(),
  lossQty:     numeric("loss_qty", { precision: 20, scale: 6 }).notNull().default("0"),
  placements:  jsonb("placements"),                                // [{ locationId, qty }] taken, so a void puts it back
  challan:     jsonb("challan"),                                   // 0182: rolls, grey weight and references, frozen at posting
}, (t) => ({
  customer_delivery_lines_delivery_idx: index("customer_delivery_lines_delivery_idx").on(t.deliveryId),
  customer_delivery_lines_lot_idx:      index("customer_delivery_lines_lot_idx").on(t.orgId, t.lotId),
  customer_delivery_lines_batch_idx:    index("customer_delivery_lines_batch_idx").on(t.orgId, t.batchId),
}));

// What a customer is charged for the work done on goods they own (0164): a rate per unit of the quantity delivered (or received)
// against a SERVICE item, for one customer, one kind of goods and/or one kind of work (null = any), with an optional minimum charge. At
// most one active rule per scope: the unique expression index on coalesce() is SQL-only.
export const serviceRates = pgTable("service_rates", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyId:       uuid("party_id"),                       // null = every customer
  goodsItemId:   uuid("goods_item_id"),                  // the goods processed; null = any goods
  serviceItemId: uuid("service_item_id").notNull(),      // the Service / non-stock item that is billed
  colour:        varchar("colour", { length: 16 }),      // 0189: the work the rate is for; null = any
  depth:         varchar("depth", { length: 12 }),
  process:       varchar("process", { length: 16 }),
  basis:         varchar("basis", { length: 8 }).notNull().default("qty_out"),   // qty_out | qty_in
  rate:          numeric("rate", { precision: 18, scale: 6 }).notNull(),
  minCharge:     numeric("min_charge", { precision: 18, scale: 2 }),             // per invoice line
  status:        varchar("status", { length: 8 }).notNull().default("Active"),   // Active | Inactive
  note:          varchar("note", { length: 255 }),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
  updatedAt:     timestamp("updated_at").notNull().defaultNow(),
});

// What one unit of a utility costs (0168): power per kWh, steam per tonne, water and effluent per cubic metre. One rate per kind per organisation
// (unique index). Used to cost the utilities a load used; nothing posts from it.
export const utilityRates = pgTable("utility_rates", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  kind:      varchar("kind", { length: 16 }).notNull(),
  unit:      varchar("unit", { length: 16 }).notNull(),
  rate:      numeric("rate", { precision: 18, scale: 6 }).notNull(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

// A claim for process loss above tolerance on ONE customer lot (0165): the quantity lost above the tolerance, the amount agreed with the
// customer, and what became of it. Stored statuses Open | Agreed | Waived | Withdrawn; "credited" is derived from a link to the credit
// note (relation loss_claim_credit). One live claim per lot (partial unique index, SQL-only: status <> 'Withdrawn').
export const lossClaims = pgTable("loss_claims", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  claimNo:      varchar("claim_no", { length: 32 }),
  partyId:      uuid("party_id").notNull(),
  lotId:        uuid("lot_id").notNull(),
  loadedQty:    numeric("loaded_qty", { precision: 20, scale: 6 }).notNull(),
  lostQty:      numeric("lost_qty", { precision: 20, scale: 6 }).notNull(),
  tolerancePct: numeric("tolerance_pct", { precision: 8, scale: 4 }).notNull(),
  abnormalQty:  numeric("abnormal_qty", { precision: 20, scale: 6 }).notNull(),
  amount:       numeric("amount", { precision: 18, scale: 2 }),
  status:       varchar("status", { length: 10 }).notNull().default("Open"),
  note:         varchar("note", { length: 255 }),
  decidedAt:    timestamp("decided_at"),
  createdBy:    uuid("created_by"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  loss_claims_org_idx: index("loss_claims_org_idx").on(t.orgId, t.partyId, t.status),
}));

// A check recorded against a machine load (0162). The load's quality status is DERIVED from these (latest result per check
// name wins): any Hold holds the load, else any Fail fails it, else all Pass passes it.
export const loadChecks = pgTable("load_checks", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  batchId:   uuid("batch_id").notNull().references(() => processBatches.id, { onDelete: "cascade" }),
  name:      varchar("name", { length: 64 }).notNull(),
  result:    varchar("result", { length: 8 }).notNull(),     // Pass | Fail | Hold
  value:     varchar("value", { length: 64 }),                // what was measured, as written
  note:      varchar("note", { length: 255 }),
  checkedBy: uuid("checked_by"),
  checkedAt: timestamp("checked_at").notNull().defaultNow(),
}, (t) => ({
  load_checks_batch_idx: index("load_checks_batch_idx").on(t.batchId),
}));

// Acceptable process loss, in % of the quantity put in: one row per customer, and one with party_id NULL as the organisation
// default. No row = report only (no loss is called abnormal). The unique index on coalesce(party_id) is SQL-only.
export const lossTolerances = pgTable("loss_tolerances", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyId:      uuid("party_id"),
  tolerancePct: numeric("tolerance_pct", { precision: 8, scale: 4 }).notNull(),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
});

// Formulas (0161): an ingredient list for treating one load, as a % of its weight or per litre of medium. Versioned (all
// versions share `code`), optionally for one customer, approved before a load may use it. The unique index on
// (org_id, lower(code), version) lives in the SQL migration (an expression index drizzle cannot declare).
export const formulas = pgTable("formulas", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  code:         varchar("code", { length: 32 }).notNull(),
  version:      integer("version").notNull().default(1),
  name:         varchar("name", { length: 128 }).notNull(),
  partyId:      uuid("party_id"),                              // the customer it is for; null = anyone
  itemId:       uuid("item_id"),                               // the product / material it is for, optional
  baseMaterial: varchar("base_material", { length: 128 }),
  reference:    varchar("reference", { length: 64 }),          // a colour, finish or standard code
  status:       varchar("status", { length: 12 }).notNull().default("Draft"),   // Draft | Trial | Approved | Retired
  mediumRatio:  numeric("medium_ratio", { precision: 12, scale: 6 }),           // litres of medium per one load unit
  processNotes: text("process_notes"),
  parentId:     uuid("parent_id"),                             // the version this one was copied from
  shadeId:      uuid("shade_id").references(() => shades.id),  // 0188: the shade a lab dip was approved for
  approvedBy:   uuid("approved_by"),
  approvedAt:   timestamp("approved_at"),
  createdBy:    uuid("created_by"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  formulas_org_status_idx: index("formulas_org_status_idx").on(t.orgId, t.status),
}));

export const formulaLines = pgTable("formula_lines", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  formulaId: uuid("formula_id").notNull().references(() => formulas.id, { onDelete: "cascade" }),
  itemId:    uuid("item_id").notNull(),
  basis:     varchar("basis", { length: 10 }).notNull(),      // pct_weight | per_litre
  amount:    numeric("amount", { precision: 20, scale: 6 }).notNull(),
  unit:      varchar("unit", { length: 16 }),                  // the amount's unit for per_litre (null = the item's stock unit)
  step:      varchar("step", { length: 64 }),
  sortOrder: integer("sort_order").notNull().default(0),
  note:      varchar("note", { length: 255 }),
}, (t) => ({
  formula_lines_formula_idx: index("formula_lines_formula_idx").on(t.formulaId),
}));

// A trial: a small sample sent to the customer for approval (a lab dip, a sample batch).
export const formulaTrials = pgTable("formula_trials", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  formulaId:   uuid("formula_id").notNull().references(() => formulas.id, { onDelete: "cascade" }),
  sampleRef:   varchar("sample_ref", { length: 64 }),
  sentDate:    date("sent_date"),
  decision:    varchar("decision", { length: 12 }).notNull().default("Pending"),   // Pending | Approved | Adjust | Rejected
  decidedDate: date("decided_date"),
  notes:       text("notes"),
  createdBy:   uuid("created_by"),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  formula_trials_formula_idx: index("formula_trials_formula_idx").on(t.formulaId),
}));

// The TIME a recipe takes at a work centre, per batch (0099).
export const bomOperations = pgTable("bom_operations", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  bomId:         uuid("bom_id").notNull().references(() => boms.id, { onDelete: "cascade" }),
  workCentreId:  uuid("work_centre_id").notNull().references(() => workCentres.id),
  hoursPerBatch: numeric("hours_per_batch", { precision: 16, scale: 6 }).notNull(),
  description:   varchar("description", { length: 255 }),
  sortOrder:     integer("sort_order").notNull().default(0),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  bom_operations_bom_idx: index("bom_operations_bom_idx").on(t.bomId),
}));

export const bomLines = pgTable("bom_lines", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  bomId:           uuid("bom_id").notNull().references(() => boms.id, { onDelete: "cascade" }),
  role:            varchar("role", { length: 12 }).notNull(),  // output | input | pack
  itemId:          uuid("item_id").notNull(),
  skuId:           uuid("sku_id"),                            // output stock SKU (item_skus)
  qty:             numeric("qty", { precision: 20, scale: 6 }).notNull().default("0"),
  // input: qty per batch. output: base FP content per 1 pack unit (e.g. 12 lb/case).
  // pack: packaging material qty per 1 unit of `packagingForSkuId`.
  uom:             varchar("uom", { length: 16 }),
  packagingConfig: varchar("packaging_config", { length: 128 }),  // outputs: e.g. "4 oz/bag"
  outputPackQty:   numeric("output_pack_qty", { precision: 16, scale: 6 }),   // outputs: pack count
  packagingForSkuId: uuid("packaging_for_sku_id"),            // pack lines: the output SKU this packaging is for
  supplierSkuId:   uuid("supplier_sku_id"),                    // inputs: From [SKU]
  sortOrder:       integer("sort_order").notNull().default(0),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  bom_lines_bom_idx: index("bom_lines_bom_idx").on(t.bomId, t.role),
  // 0134: each output pack / ingredient / packaging line is listed once per BOM.
  // bom_lines_output_unique and bom_lines_pack_unique also exist (migration 0134) but
  // are on COALESCE(sku, zero-uuid) expressions, which this drizzle version cannot
  // declare; they live in the SQL migration only.
  bom_lines_input_unique: uniqueIndex("bom_lines_input_unique").on(t.bomId, t.itemId).where(sql`${t.role} = 'input'`),
}));
export type BomLine = typeof bomLines.$inferSelect;

// Ordered fallbacks for one ingredient of a BOM (0135). Keyed by (bom, primary item), NOT by
// a bom_lines id: saving a BOM replaces its lines. Not read by manufacturing orders yet.
export const bomLineSubstitutes = pgTable("bom_line_substitutes", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  bomId:         uuid("bom_id").notNull().references(() => boms.id, { onDelete: "cascade" }),
  primaryItemId: uuid("primary_item_id").notNull(),
  itemId:        uuid("item_id").notNull(),
  qty:           numeric("qty", { precision: 20, scale: 6 }).notNull(),   // in the substitute's own base unit
  sortOrder:     integer("sort_order").notNull().default(0),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  bom_line_substitutes_unique: uniqueIndex("bom_line_substitutes_unique").on(t.bomId, t.primaryItemId, t.itemId),
}));

// Which supplier SKUs an ingredient (or one of its substitutes) may be drawn from (0135).
// No rows = any SKU. `itemId` is the item the limit applies to: the primary or a substitute.
export const bomLineAllowedSkus = pgTable("bom_line_allowed_skus", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  bomId:         uuid("bom_id").notNull().references(() => boms.id, { onDelete: "cascade" }),
  primaryItemId: uuid("primary_item_id").notNull(),
  itemId:        uuid("item_id").notNull(),
  supplierSkuId: uuid("supplier_sku_id").notNull().references(() => itemSupplierSkus.id, { onDelete: "cascade" }),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  bom_line_allowed_skus_unique: uniqueIndex("bom_line_allowed_skus_unique").on(t.bomId, t.primaryItemId, t.itemId, t.supplierSkuId),
}));

// =========================================================================
// PRODUCTION RUNS (BOM builds) — consume input lots at exact cost, produce an
// output lot whose unit cost = total cost consumed / qty produced.
// =========================================================================
export const productionRuns = pgTable("production_runs", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  bomId:           uuid("bom_id"),
  runNo:           varchar("run_no", { length: 32 }),
  outputItemId:    uuid("output_item_id").notNull(),
  qtyToProduce:    numeric("qty_to_produce", { precision: 20, scale: 6 }).notNull(),
  totalInputCost:  numeric("total_input_cost", { precision: 18, scale: 4 }).notNull().default("0"),
  status:          varchar("status", { length: 16 }).notNull().default("Draft"), // Draft | Completed
  // A build consumes from one place and delivers output to another — commonly
  // a component store and a finished-goods area. Two columns rather than one
  // because they are genuinely different decisions.
  consumeLocationId: uuid("consume_location_id").references(() => stockLocations.id, { onDelete: "set null" }),
  outputLocationId:  uuid("output_location_id").references(() => stockLocations.id, { onDelete: "set null" }),
  entryId:         uuid("entry_id"),         // linked journal entry (Dr FP inv / Cr components)
  producedLotId:   uuid("produced_lot_id"),  // output lot created
  producedDate:    date("produced_date"),
  // An MO completion (0099). One MO may complete in several runs; each run is
  // one posted entry: materials + labour + overhead in, good output and any
  // abnormal scrap out.
  moId:            uuid("mo_id"),
  goodQty:         numeric("good_qty", { precision: 20, scale: 6 }),       // base UoM
  rejectedQty:     numeric("rejected_qty", { precision: 20, scale: 6 }),   // base UoM
  labourCost:      numeric("labour_cost", { precision: 18, scale: 4 }).notNull().default("0"),
  overheadCost:    numeric("overhead_cost", { precision: 18, scale: 4 }).notNull().default("0"),
  scrapCost:       numeric("scrap_cost", { precision: 18, scale: 4 }).notNull().default("0"),
  // 0115: why the rejects were rejected, and the hours actually booked per
  // operation ([{ operationId, name, hours }]) — cost alone can't be re-read as time.
  rejectReason:    varchar("reject_reason", { length: 32 }),
  rejectNote:      text("reject_note"),
  operationHours:  jsonb("operation_hours"),
  notes:           text("notes"),
  createdBy:       uuid("created_by"),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
  updatedAt:       timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  production_runs_org_idx: index("production_runs_org_idx").on(t.orgId, t.status),
}));
export type ProductionRun = typeof productionRuns.$inferSelect;

export const productionConsumptions = pgTable("production_consumptions", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  runId:         uuid("run_id").notNull().references(() => productionRuns.id, { onDelete: "cascade" }),
  itemId:        uuid("item_id").notNull(),
  forItemId:     uuid("for_item_id"),   // 0136: the planned material this substitute stood in for (NULL = itself)
  lotId:         uuid("lot_id").notNull(),
  qty:           numeric("qty", { precision: 20, scale: 6 }).notNull(),
  unitCost:      numeric("unit_cost", { precision: 18, scale: 6 }).notNull(),
  totalCost:     numeric("total_cost", { precision: 18, scale: 4 }).notNull(),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  production_consumptions_run_idx: index("production_consumptions_run_idx").on(t.runId),
}));
export type ProductionConsumption = typeof productionConsumptions.$inferSelect;

// =========================================================================
// MANUFACTURING ORDERS — planned/scheduled production jobs (the Production
// module). An MO is planned & monitored through its lifecycle; completing it
// runs a production build (production_runs) that posts the GL & moves stock.
// =========================================================================
export const manufacturingOrders = pgTable("manufacturing_orders", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  moNo:            varchar("mo_no", { length: 32 }),
  bomId:           uuid("bom_id"),
  outputItemId:    uuid("output_item_id").notNull(),
  outputSkuId:     uuid("output_sku_id"),
  qty:             numeric("qty", { precision: 20, scale: 6 }).notNull(),   // total in base UoM (createMO stores baseTotal); per-pack qtys live in mo_outputs
  scheduledDate:   date("scheduled_date"),
  dueDate:         date("due_date"),
  priority:        varchar("priority", { length: 8 }).notNull().default("Normal"), // Low | Normal | High
  status:          varchar("status", { length: 16 }).notNull().default("Draft"),   // Draft|Scheduled|Released|InProgress|Completed|Cancelled
  salesOrderId:    uuid("sales_order_id"), // optional — the Sales Order (trade_documents) this MO fulfils; drives the Order Production Tracker
  expYield:        numeric("exp_yield", { precision: 9, scale: 4 }),   // copied from the BOM (0099); null = 100%
  notes:           text("notes"),
  productionRunId: uuid("production_run_id"),   // the build that fulfilled it
  // 0138: a completion is posting right now (claimed atomically, so a double click or a second tab cannot post twice).
  // A claim older than a few minutes is treated as dead (the process was killed) and may be taken over.
  completingAt:    timestamp("completing_at"),
  // 0138: a completion is waiting for approval. While set the order's lots cannot be changed and no second
  // completion can be staged, so what is approved is what was reviewed.
  completionPendingAt: timestamp("completion_pending_at"),
  // Real instants (0102), not calendar dates — the Process MO list shows a
  // clock time, unlike scheduledDate/dueDate. startedAt is stamped on every
  // Released → InProgress transition (setMoStatus), so restarting an order
  // that was sent back to Released records the latest start, not the first.
  // completedAt is stamped once, by the FINAL completion run (completeMoRun);
  // a partial run leaves it null since the order isn't done yet.
  startedAt:       timestamp("started_at"),
  completedAt:     timestamp("completed_at"),
  // 0115: the first due date is kept so a slipping order can't read on time;
  // why it is late is a fixed code (lib/inventory/production-performance.ts).
  originalDueDate: date("original_due_date"),
  rescheduleCount: integer("reschedule_count").notNull().default(0),
  delayReason:     varchar("delay_reason", { length: 32 }),
  delayNote:       text("delay_note"),
  createdBy:       uuid("created_by"),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
  updatedAt:       timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  manufacturing_orders_org_idx: index("manufacturing_orders_org_idx").on(t.orgId, t.status),
  manufacturing_orders_so_idx: index("manufacturing_orders_so_idx").on(t.salesOrderId),
}));
export type ManufacturingOrder = typeof manufacturingOrders.$inferSelect;

// Per-SKU output quantities of an MO (a build can produce several packs).
export const moOutputs = pgTable("mo_outputs", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  moId:      uuid("mo_id").notNull().references(() => manufacturingOrders.id, { onDelete: "cascade" }),
  itemId:    uuid("item_id").notNull(),
  skuId:     uuid("sku_id"),
  qty:       numeric("qty", { precision: 20, scale: 6 }).notNull().default("0"),  // in SKU packs
  // 0099: base content per pack copied from the BOM, and packs completed so far
  // (an MO may complete in several runs).
  unitContent:  numeric("unit_content", { precision: 20, scale: 6 }),
  completedQty: numeric("completed_qty", { precision: 20, scale: 6 }).notNull().default("0"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ mo_outputs_mo_idx: index("mo_outputs_mo_idx").on(t.moId) }));
export type MoOutput = typeof moOutputs.$inferSelect;

// The MO's OWN copy of what it consumes (migration 0098). Taken from the BOM
// when the order is created (or its outputs change, while nothing is
// allocated) — so editing the BOM later never silently changes an order that
// is already planned or in progress.
export const moMaterials = pgTable("mo_materials", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  moId:       uuid("mo_id").notNull().references(() => manufacturingOrders.id, { onDelete: "cascade" }),
  itemId:     uuid("item_id").notNull(),
  kind:       varchar("kind", { length: 12 }).notNull(),                     // ingredient | packaging
  plannedQty: numeric("planned_qty", { precision: 20, scale: 6 }).notNull(), // base UoM
  forSkuId:   uuid("for_sku_id"),                                            // packaging: the output pack it is for (0099)
  sortOrder:  integer("sort_order").notNull().default(0),
  createdAt:  timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  mo_materials_mo_idx: index("mo_materials_mo_idx").on(t.moId),
}));

// The MO's own copy of the BOM's ordered substitutes for an ingredient (0136), with the amount
// scaled to this order. Taken when the order is planned; a later BOM edit never changes it.
export const moMaterialSubstitutes = pgTable("mo_material_substitutes", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  moId:          uuid("mo_id").notNull().references(() => manufacturingOrders.id, { onDelete: "cascade" }),
  primaryItemId: uuid("primary_item_id").notNull(),
  itemId:        uuid("item_id").notNull(),
  plannedQty:    numeric("planned_qty", { precision: 20, scale: 6 }).notNull(),   // the substitute's own base unit
  sortOrder:     integer("sort_order").notNull().default(0),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  mo_material_substitutes_unique: uniqueIndex("mo_material_substitutes_unique").on(t.moId, t.primaryItemId, t.itemId),
}));

// Which supplier SKUs the MO may draw an ingredient (or one of its substitutes) from (0136).
export const moMaterialAllowedSkus = pgTable("mo_material_allowed_skus", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  moId:          uuid("mo_id").notNull().references(() => manufacturingOrders.id, { onDelete: "cascade" }),
  primaryItemId: uuid("primary_item_id").notNull(),
  itemId:        uuid("item_id").notNull(),
  supplierSkuId: uuid("supplier_sku_id").notNull().references(() => itemSupplierSkus.id, { onDelete: "cascade" }),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  mo_material_allowed_skus_unique: uniqueIndex("mo_material_allowed_skus_unique").on(t.moId, t.primaryItemId, t.itemId, t.supplierSkuId),
}));
export type MoMaterial = typeof moMaterials.$inferSelect;

// The MO's own copy of its operations, with the rates as they were when it was
// planned (0099) — a rate change later does not re-cost an order in flight.
export const moOperations = pgTable("mo_operations", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  moId:         uuid("mo_id").notNull().references(() => manufacturingOrders.id, { onDelete: "cascade" }),
  workCentreId: uuid("work_centre_id"),
  name:         varchar("name", { length: 128 }).notNull(),
  plannedHours: numeric("planned_hours", { precision: 16, scale: 6 }).notNull(),
  labourRate:   numeric("labour_rate", { precision: 18, scale: 6 }).notNull().default("0"),
  overheadRate: numeric("overhead_rate", { precision: 18, scale: 6 }).notNull().default("0"),
  sortOrder:    integer("sort_order").notNull().default(0),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  mo_operations_mo_idx: index("mo_operations_mo_idx").on(t.moId),
}));

// A stoppage (0115): a work centre (and/or order) not producing between two
// instants, with a fixed reason code. ended_at null = still down.
export const productionDowntime = pgTable("production_downtime", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  moId:         uuid("mo_id").references(() => manufacturingOrders.id, { onDelete: "set null" }),
  workCentreId: uuid("work_centre_id").references(() => workCentres.id, { onDelete: "set null" }),
  startedAt:    timestamp("started_at").notNull(),
  endedAt:      timestamp("ended_at"),
  reason:       varchar("reason", { length: 32 }).notNull(),
  notes:        text("notes"),
  createdBy:    uuid("created_by"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  production_downtime_org_idx: index("production_downtime_org_idx").on(t.orgId, t.startedAt),
  production_downtime_mo_idx: index("production_downtime_mo_idx").on(t.moId),
}));
export type ProductionDowntime = typeof productionDowntime.$inferSelect;

// A lot quantity RESERVED for an MO in progress (0098). No accounting entry:
// the stock stays on hand, in its lot and its stock account, until the MO is
// completed — but no other MO, shipment, sale or job work may issue it.
// Allocation is by QUANTITY, so one lot can be split across orders. Deleted
// when the MO completes (consumed) or is cancelled (released).
export const lotAllocations = pgTable("lot_allocations", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  moId:        uuid("mo_id").notNull().references(() => manufacturingOrders.id, { onDelete: "cascade" }),
  itemId:      uuid("item_id").notNull(),
  // 0136: the material this lot stands in for when it is a SUBSTITUTE's lot (NULL = the item itself).
  forItemId:   uuid("for_item_id"),
  lotId:       uuid("lot_id").notNull().references(() => inventoryLots.id, { onDelete: "cascade" }),
  qty:         numeric("qty", { precision: 20, scale: 6 }).notNull(),
  suggested:   boolean("suggested").notNull().default(false),               // accepted as the system proposed it
  allocatedBy: uuid("allocated_by"),
  // 0138: why an EXPIRED lot was chosen anyway (as at today). Required when the lot is past its expiry; null otherwise.
  expiryReason: varchar("expiry_reason", { length: 255 }),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
  updatedAt:   timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  lot_allocations_mo_lot_unique: uniqueIndex("lot_allocations_mo_lot_unique").on(t.moId, t.lotId),
  lot_allocations_lot_idx: index("lot_allocations_lot_idx").on(t.lotId),
}));
export type LotAllocation = typeof lotAllocations.$inferSelect;

// Per-SKU produced outputs of a build (co-products with allocated cost).
export const productionOutputs = pgTable("production_outputs", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  runId:     uuid("run_id").notNull().references(() => productionRuns.id, { onDelete: "cascade" }),
  itemId:    uuid("item_id").notNull(),
  skuId:     uuid("sku_id"),
  qtyPacks:  numeric("qty_packs", { precision: 20, scale: 6 }).notNull().default("0"),
  qtyBase:   numeric("qty_base", { precision: 20, scale: 6 }).notNull().default("0"),
  unitCost:  numeric("unit_cost", { precision: 18, scale: 6 }).notNull().default("0"),
  amount:    numeric("amount", { precision: 18, scale: 4 }).notNull().default("0"),
  lotId:     uuid("lot_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ production_outputs_run_idx: index("production_outputs_run_idx").on(t.runId) }));
export type ProductionOutput = typeof productionOutputs.$inferSelect;

// =========================================================================
// AP — TAX RATES (synced from QBO/Xero)
// =========================================================================
export const apTaxRates = pgTable("ap_tax_rates", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  externalId:   varchar("external_id", { length: 64 }),        // null for native records
  source:       varchar("source", { length: 16 }).notNull().default("native"), // 'native' | 'qbo' | 'xero' | 'sage'
  name:         varchar("name", { length: 255 }).notNull(),
  rate:         real("rate"),
  taxType:      varchar("tax_type", { length: 64 }),
  status:       varchar("status", { length: 32 }).notNull().default("Active"),
  raw:          jsonb("raw"),
  lastSyncedAt: timestamp("last_synced_at"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  ap_tax_rates_org_ext_unique: uniqueIndex("ap_tax_rates_org_ext_unique").on(t.orgId, t.externalId, t.source),
}));
export type ApTaxRate = typeof apTaxRates.$inferSelect;

// =========================================================================
// NATIVE TAX ENGINE (sales-document refactor, Phase 3, 2026-10-21)
// =========================================================================
// `apTaxRates` above stays exactly as it is — it's the live QBO/Xero sync
// mirror (lib/qbo-ap-sync.ts / xero-ap-sync.ts upsert into it directly,
// keyed on org+externalId+source) and is untouched by this refactor, which is
// native-orgs-only. A native org's items/document lines reference these new
// tables instead; a synced org keeps using apTaxRates exactly as today.
//
//   tax_agencies         — who the tax is remitted to, and the control
//                          account its liability defaults to.
//   tax_components       — one named, dated rate ("IE Standard 23%" on or
//                          after 2026-01-01) with its own sales/purchase
//                          accounts. Immutable once posted against: a rate
//                          change creates a NEW component row with its own
//                          effective_from and ends the old one's effective_to,
//                          so a historical document's tax is never restated
//                          when a government changes a rate.
//                          purchaseAccountId is the Input Tax recoverable
//                          account (reclaimed on purchases).
//   tax_codes            — what a user actually picks on a line ("IE Standard
//                          23%", "EU B2B Reverse Charge"). `treatment` decides
//                          whether what its components compute is actually
//                          charged (standard/reduced) or zeroed on the
//                          document (zero_rated/exempt/out_of_scope/
//                          reverse_charge/export) — see
//                          lib/accounting/tax-engine.ts.
//   tax_code_components  — which components make up a code, and in what
//                          order. Almost always one row (a simple rate); two
//                          for a split tax like India's CGST+SGST, both
//                          computed on the same net (compound=false); more
//                          than one WITH compound=true for a tax computed on
//                          top of a prior one.
export const taxAgencies = pgTable("tax_agencies", {
  id:                 uuid("id").defaultRandom().primaryKey(),
  orgId:              uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:               varchar("name", { length: 128 }).notNull(),
  country:            varchar("country", { length: 8 }),        // ISO 3166-1 alpha-2, or a region code like "CA-ON"
  liabilityAccountId: uuid("liability_account_id").references(() => accounts.id),
  filingFrequency:    varchar("filing_frequency", { length: 32 }), // free text: "Monthly" / "Quarterly" / "Annual"
  status:             varchar("status", { length: 16 }).notNull().default("Active"),
  createdAt:          timestamp("created_at").notNull().defaultNow(),
  updatedAt:          timestamp("updated_at").notNull().defaultNow(),
});
export type TaxAgency = typeof taxAgencies.$inferSelect;

export const taxComponents = pgTable("tax_components", {
  id:                uuid("id").defaultRandom().primaryKey(),
  orgId:             uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  agencyId:          uuid("agency_id").notNull().references(() => taxAgencies.id, { onDelete: "restrict" }),
  name:              varchar("name", { length: 128 }).notNull(),
  rate:              numeric("rate", { precision: 7, scale: 4 }).notNull(), // percentage, e.g. 23.0000
  salesAccountId:    uuid("sales_account_id").references(() => accounts.id),    // falls back to the agency's liability account
  purchaseAccountId: uuid("purchase_account_id").references(() => accounts.id), // Input Tax recoverable
  effectiveFrom:     date("effective_from").notNull(),
  effectiveTo:       date("effective_to"), // null = still current
  status:            varchar("status", { length: 16 }).notNull().default("Active"),
  createdAt:         timestamp("created_at").notNull().defaultNow(),
  updatedAt:         timestamp("updated_at").notNull().defaultNow(),
});
export type TaxComponent = typeof taxComponents.$inferSelect;

export const taxCodes = pgTable("tax_codes", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:       varchar("name", { length: 128 }).notNull(),
  // standard | reduced | zero_rated | exempt | out_of_scope | reverse_charge | export
  treatment:  varchar("treatment", { length: 24 }).notNull().default("standard"),
  compound:   boolean("compound").notNull().default(false),
  status:     varchar("status", { length: 16 }).notNull().default("Active"),
  createdAt:  timestamp("created_at").notNull().defaultNow(),
  updatedAt:  timestamp("updated_at").notNull().defaultNow(),
});
export type TaxCode = typeof taxCodes.$inferSelect;

export const taxCodeComponents = pgTable("tax_code_components", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  taxCodeId:   uuid("tax_code_id").notNull().references(() => taxCodes.id, { onDelete: "cascade" }),
  componentId: uuid("component_id").notNull().references(() => taxComponents.id, { onDelete: "restrict" }),
  sequence:    integer("sequence").notNull().default(0), // compound calculation order
}, (t) => ({
  tax_code_components_unique: uniqueIndex("tax_code_components_unique").on(t.taxCodeId, t.componentId),
}));
export type TaxCodeComponent = typeof taxCodeComponents.$inferSelect;

export const taxAgenciesRelations = relations(taxAgencies, ({ one, many }) => ({
  organisation: one(organisations, { fields: [taxAgencies.orgId], references: [organisations.id] }),
  liabilityAccount: one(accounts, { fields: [taxAgencies.liabilityAccountId], references: [accounts.id] }),
  components: many(taxComponents),
}));
export const taxComponentsRelations = relations(taxComponents, ({ one }) => ({
  agency: one(taxAgencies, { fields: [taxComponents.agencyId], references: [taxAgencies.id] }),
  salesAccount: one(accounts, { fields: [taxComponents.salesAccountId], references: [accounts.id] }),
  purchaseAccount: one(accounts, { fields: [taxComponents.purchaseAccountId], references: [accounts.id] }),
}));
export const taxCodesRelations = relations(taxCodes, ({ many }) => ({
  components: many(taxCodeComponents),
}));
export const taxCodeComponentsRelations = relations(taxCodeComponents, ({ one }) => ({
  taxCode: one(taxCodes, { fields: [taxCodeComponents.taxCodeId], references: [taxCodes.id] }),
  component: one(taxComponents, { fields: [taxCodeComponents.componentId], references: [taxComponents.id] }),
}));

// =========================================================================
// AP — DIMENSIONS (projects, customers, classes, depts, tracking categories…)
// =========================================================================
export const apDimensions = pgTable("ap_dimensions", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  externalId:    varchar("external_id", { length: 64 }).notNull(),
  source:        varchar("source", { length: 16 }).notNull(),
  dimensionType: varchar("dimension_type", { length: 64 }).notNull(),
  // e.g. 'Project' | 'Customer' | 'Class' | 'Department' | 'Location' | 'TrackingCategory' | 'CostCentre'
  name:          varchar("name", { length: 255 }).notNull(),
  code:          varchar("code", { length: 64 }),
  parentId:      varchar("parent_id", { length: 64 }),
  status:        varchar("status", { length: 32 }).notNull().default("Active"),
  raw:           jsonb("raw"),
  lastSyncedAt:  timestamp("last_synced_at"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
  updatedAt:     timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  ap_dimensions_org_ext_type_unique: uniqueIndex("ap_dimensions_org_ext_type_unique").on(t.orgId, t.externalId, t.source, t.dimensionType),
}));
export type ApDimension = typeof apDimensions.$inferSelect;

// =========================================================================
// GENERAL LEDGER — the posting engine (native accounting core).
// Every entry MUST balance (Σ debits = Σ credits) — enforced in lib/ledger.
// Entries are never deleted; corrections are posted as reversals.
// =========================================================================
export const journalEntries = pgTable("journal_entries", {
  id:                uuid("id").defaultRandom().primaryKey(),
  orgId:             uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  entryNumber:       integer("entry_number").notNull(),                    // internal gap-free counter per org (audit)
  txnNo:             integer("txn_no"),                                    // backend Transaction ID (system, immutable): TXN-000123
  docNumber:         varchar("doc_number", { length: 64 }),                // user-facing, editable number (e.g. JE-0001)
  dueDate:           varchar("due_date", { length: 16 }),                  // when payable (Invoice/Bill) — basis for aging
  reference:         varchar("reference", { length: 64 }),                 // supplier bill no. / customer PO / free ref
  externalId:        varchar("external_id", { length: 64 }),               // QBO/Xero transaction id when synced/mirrored
  externalSource:    varchar("external_source", { length: 16 }),           // qbo | xero
  externalSyncToken: varchar("external_sync_token", { length: 64 }),       // QBO SyncToken / Xero UpdatedDateUTC guard
  entryDate:         varchar("entry_date", { length: 16 }).notNull(),      // YYYY-MM-DD
  memo:              text("memo"),
  sourceType:        varchar("source_type", { length: 32 }).notNull().default("Manual"), // Manual | Invoice | Payment | Bill | CreditNote | Reversal
  sourceId:          uuid("source_id"),                                    // document id when sourceType != Manual
  paymentMethod:     varchar("payment_method", { length: 32 }),            // Payment/BillPayment: Cash | Card | Cheque | … (structured, not memo)
  status:            varchar("status", { length: 16 }).notNull().default("Posted"), // Posted | Reversed
  reversedByEntryId: uuid("reversed_by_entry_id"),                         // set on the original when a reversal is posted
  reversesEntryId:   uuid("reverses_entry_id"),                            // set on the reversal, points at the original
  sourcePayload:     jsonb("source_payload"),                              // the document form input, for reopen-to-edit
  // 0116: why a credit / manual journal was raised (lib/accounting/entry-reasons.ts),
  // when a supplier's bill actually arrived (Bill/Expense), and the last in-place edit.
  reasonCode:        varchar("reason_code", { length: 32 }),
  receivedDate:      varchar("received_date", { length: 16 }),             // YYYY-MM-DD
  updatedAt:         timestamp("updated_at"),
  updatedBy:         uuid("updated_by"),
  createdBy:         uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:         timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  journal_entries_org_number_unique: uniqueIndex("journal_entries_org_number_unique").on(t.orgId, t.entryNumber),
  journal_entries_org_txn_no_unique: uniqueIndex("journal_entries_org_txn_no_unique").on(t.orgId, t.txnNo),
}));
export type JournalEntry = typeof journalEntries.$inferSelect;

// =========================================================================
// DOCUMENT SEQUENCES — our own per-type transaction number series (QBO model).
// One row per (org, docType). See db/migrations/0042 + lib/accounting/numbering.
// =========================================================================
export const documentSequences = pgTable("document_sequences", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  docType:   varchar("doc_type", { length: 24 }).notNull(),   // Journal | Invoice | Bill | Payment | CreditNote | ...
  prefix:    varchar("prefix", { length: 16 }).notNull().default(""),
  nextNo:    integer("next_no").notNull().default(1),         // the number to assign NEXT
  padding:   integer("padding").notNull().default(4),          // zero-pad width of the numeric part
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  document_sequences_org_type_unique: uniqueIndex("document_sequences_org_type_unique").on(t.orgId, t.docType),
}));
export type DocumentSequence = typeof documentSequences.$inferSelect;

// =========================================================================
// PERIOD CLOSES — year-end close audit trail. Each row records a fiscal
// period whose net profit was moved to Retained Earnings by a closing entry.
// =========================================================================
export const periodCloses = pgTable("period_closes", {
  id:                        uuid("id").defaultRandom().primaryKey(),
  orgId:                     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  periodStart:               varchar("period_start", { length: 16 }).notNull(),
  periodEnd:                 varchar("period_end", { length: 16 }).notNull(),
  netProfit:                 numeric("net_profit", { precision: 14, scale: 2 }).notNull().default("0"),
  retainedEarningsAccountId: uuid("retained_earnings_account_id"),
  closingEntryId:            uuid("closing_entry_id"),
  status:                    varchar("status", { length: 16 }).notNull().default("Closed"), // Closed | Reopened
  closedBy:                  uuid("closed_by"),
  closedAt:                  timestamp("closed_at").notNull().defaultNow(),
  reopenedAt:                timestamp("reopened_at"),
}, (t) => ({
  period_closes_org_idx: index("period_closes_org_idx").on(t.orgId),
}));
export type PeriodClose = typeof periodCloses.$inferSelect;

// =========================================================================
// TRADE DOCUMENTS — Estimates (quotes) & Purchase Orders. NON-posting until
// converted to an Invoice / Bill (see lib/accounting/trade-documents).
// =========================================================================
export const tradeDocuments = pgTable("trade_documents", {
  id:               uuid("id").defaultRandom().primaryKey(),
  orgId:            uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  kind:             varchar("kind", { length: 16 }).notNull(),          // Estimate | PurchaseOrder
  docNumber:        varchar("doc_number", { length: 64 }),
  partyType:        varchar("party_type", { length: 16 }),             // Customer | Vendor
  partyId:          uuid("party_id"),
  partyLabel:       varchar("party_label", { length: 255 }),
  issueDate:        varchar("issue_date", { length: 16 }).notNull(),
  expiryDate:       varchar("expiry_date", { length: 16 }),
  currency:         varchar("currency", { length: 8 }),
  exchangeRate:     numeric("exchange_rate", { precision: 18, scale: 6 }),
  status:           varchar("status", { length: 16 }).notNull().default("Open"), // Open | Accepted | Converted | Closed
  memo:             text("memo"),
  subtotal:         numeric("subtotal", { precision: 14, scale: 2 }).notNull().default("0"),
  taxTotal:         numeric("tax_total", { precision: 14, scale: 2 }).notNull().default("0"),
  total:            numeric("total", { precision: 14, scale: 2 }).notNull().default("0"),
  convertedEntryId: uuid("converted_entry_id"),
  // PurchaseOrder rows only — the Sales Order (another row in this same table,
  // kind='SalesOrder') this purchase is for; drives the Order Production
  // Tracker. Expected delivery date reuses the existing `expiryDate` column
  // above — the PO form already labels it "Delivery date" (new-document-form
  // .tsx's `dateLabel2`), so a separate column would just duplicate it.
  salesOrderId:     uuid("sales_order_id"),
  // EDI (0139): where a PO's goods are to be delivered. Null = the org's default location.
  shipToLocationId: uuid("ship_to_location_id").references(() => stockLocations.id, { onDelete: "set null" }),
  // SalesOrder only (0141): the customer's delivery address. Null = none chosen.
  customerShipToId: uuid("customer_ship_to_id").references((): any => partyShipTo.id, { onDelete: "set null" }),
  // Estimate / SalesOrder only (0133): the customer's project, carried to the invoice on conversion.
  projectId:        uuid("project_id"),
  // Confirmation (0114). partyRef = the supplier's order confirmation no. on a
  // PO, the customer's own PO no. on an SO. promisedDate = the date the
  // counterparty committed to (expiryDate stays what WE asked for).
  partyRef:         varchar("party_ref", { length: 64 }),
  // Terms COPIED from the party when the order is created (0142), so a later
  // change to the party's terms never rewrites what the order said.
  paymentTermsDays: integer("payment_terms_days"),
  discountPercent:  numeric("discount_percent", { precision: 5, scale: 2 }),
  discountDays:     integer("discount_days"),
  incoterm:         varchar("incoterm", { length: 3 }),
  incotermPlace:    varchar("incoterm_place", { length: 128 }),
  sentAt:           timestamp("sent_at"),
  confirmedAt:      timestamp("confirmed_at"),
  confirmedBy:      uuid("confirmed_by"),
  promisedDate:     varchar("promised_date", { length: 16 }),
  // Stage (0117). `stage` is a MANUAL stage key the user picked (OnHold,
  // Cancelled, or an org-defined one); null = derive from sent/confirmed/
  // receipts (lib/accounting/po-workflow.ts). Rejection is its own fact.
  stage:            varchar("stage", { length: 40 }),
  rejectedAt:       timestamp("rejected_at"),
  rejectedBy:       uuid("rejected_by"),
  rejectReason:     text("reject_reason"),
  createdBy:        uuid("created_by"),
  createdAt:        timestamp("created_at").notNull().defaultNow(),
  updatedAt:        timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  trade_documents_org_kind_idx: index("trade_documents_org_kind_idx").on(t.orgId, t.kind),
  trade_documents_so_idx: index("trade_documents_so_idx").on(t.salesOrderId),
}));
export type TradeDocument = typeof tradeDocuments.$inferSelect;

export const tradeDocumentLines = pgTable("trade_document_lines", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  documentId:  uuid("document_id").notNull().references(() => tradeDocuments.id, { onDelete: "cascade" }),
  lineNo:      integer("line_no").notNull(),
  accountId:   uuid("account_id"),
  itemId:      uuid("item_id"),
  description: text("description"),
  qty:         numeric("qty", { precision: 16, scale: 6 }),
  rate:        numeric("rate", { precision: 18, scale: 6 }),              // per ORDER unit (0094 widened from 14,4)
  amount:         numeric("amount", { precision: 14, scale: 2 }).notNull().default("0"),
  taxRateId:      uuid("tax_rate_id"),
  taxAmount:      numeric("tax_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  // The price as entered, per a possibly different unit than the order unit
  // ("5 cartons at 2.00 per metre"); rate is derived from it (0094).
  priceLevel:        varchar("price_level", { length: 12 }),
  priceUom:          varchar("price_uom", { length: 16 }),
  unitsPerPriceUnit: numeric("units_per_price_unit", { precision: 18, scale: 6 }),
  priceInput:        numeric("price_input", { precision: 18, scale: 6 }),
  invoicedAmount: numeric("invoiced_amount", { precision: 14, scale: 2 }).notNull().default("0"), // net already invoiced/billed
  // Ordering unit: qty/rate are entered at this pack level; unitsPerOrderUnit
  // converts one order unit into the item's base UoM for stock/receiving.
  orderUom:          varchar("order_uom", { length: 16 }),            // label of the order unit (case/bottle/kg…)
  packLevel:         varchar("pack_level", { length: 8 }),            // base | inner | outer
  unitsPerOrderUnit: numeric("units_per_order_unit", { precision: 18, scale: 6 }).notNull().default("1"),
  supplierSkuId:     uuid("supplier_sku_id"),
  skuId:             uuid("sku_id"),                                  // stock SKU (item_skus) transacted, for SI/FP
  classId:           uuid("class_id"),                                // dimension — carried from the order form
  locationId:        uuid("location_id"),                             // dimension — carried from the order form
  orderedBaseQty:    numeric("ordered_base_qty", { precision: 20, scale: 6 }).notNull().default("0"), // qty × unitsPerOrderUnit
  receivedQty:       numeric("received_qty", { precision: 20, scale: 6 }).notNull().default("0"),     // base UoM received to date
  billedQty:         numeric("billed_qty", { precision: 20, scale: 6 }).notNull().default("0"),       // base UoM billed to date
  // Manual per-line close (0109): a buyer stops expecting the remainder of a
  // PO line a supplier will never fully deliver, without inventing a fake
  // receivedQty. orderedBaseQty/receivedQty stay the true history; closed
  // just tells po-open to treat remainingQty as 0 for this line. Requires a
  // reason — this is a buyer giving up on part of an order, worth a record.
  closed:            boolean("closed").notNull().default(false),
  closeReason:       text("close_reason"),
  closedAt:          timestamp("closed_at"),
  closeCode:         varchar("close_code", { length: 32 }),  // fixed reason code (0117); closeReason keeps the note
  closedBy:          uuid("closed_by"),
  // Delivery dates per line (0114) — what OTIF is measured against.
  // originalPromisedDate is the FIRST promise; promiseRevisions counts moves.
  requestedDate:        varchar("requested_date", { length: 16 }),
  promisedDate:         varchar("promised_date", { length: 16 }),
  originalPromisedDate: varchar("original_promised_date", { length: 16 }),
  promiseRevisions:     integer("promise_revisions").notNull().default(0),
}, (t) => ({
  trade_document_lines_doc_idx: index("trade_document_lines_doc_idx").on(t.documentId),
}));
export type TradeDocumentLine = typeof tradeDocumentLines.$inferSelect;

// =========================================================================
// PURCHASE ORDER WORKFLOW (0117) — custom stages, the supplier portal and the
// supplier's response. Rules live in lib/accounting/po-workflow.ts.
// =========================================================================

// Org-defined manual stages ("In transit", "Awaiting customs"). The system
// stages (Created, Sent, …) are code, not rows, so a rename of a label can
// never break the logic that keys on them.
export const poStages = pgTable("po_stages", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  key:       varchar("key", { length: 40 }).notNull(),     // immutable
  label:     varchar("label", { length: 60 }).notNull(),   // renameable
  color:     varchar("color", { length: 16 }).notNull().default("stone"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  po_stages_org_key_uq: uniqueIndex("po_stages_org_key_uq").on(t.orgId, t.key),
}));

// One token = one emailed PO. Scoped to that PO only; the link stays live until
// it expires so the supplier can answer again after a "keep original" reply.
export const supplierPortalTokens = pgTable("supplier_portal_tokens", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  documentId:   uuid("document_id").notNull().references(() => tradeDocuments.id, { onDelete: "cascade" }),
  token:        varchar("token", { length: 80 }).notNull().unique(),
  status:       varchar("status", { length: 16 }).notNull().default("Active"), // Active | Revoked
  createdBy:    uuid("created_by"),
  expiresAt:    timestamp("expires_at").notNull(),
  lastViewedAt: timestamp("last_viewed_at"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  supplier_portal_tokens_doc_idx: index("supplier_portal_tokens_doc_idx").on(t.documentId),
}));

// What the supplier said. kind: confirm | revise | decline. A revision NEVER
// touches the order until a user accepts it (status pending → accepted/declined).
export const poSupplierResponses = pgTable("po_supplier_responses", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  documentId: uuid("document_id").notNull().references(() => tradeDocuments.id, { onDelete: "cascade" }),
  tokenId:    uuid("token_id"),
  kind:       varchar("kind", { length: 12 }).notNull(),
  status:     varchar("status", { length: 12 }).notNull().default("pending"), // pending | accepted | declined | applied
  message:    text("message"),
  reply:      text("reply"),
  decidedBy:  uuid("decided_by"),
  decidedAt:  timestamp("decided_at"),
  createdAt:  timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  po_supplier_responses_doc_idx: index("po_supplier_responses_doc_idx").on(t.documentId, t.status),
}));

// Per-line proposal. Quantity is in the ORDER unit (what the supplier saw);
// originalQty/originalDate keep what was agreed before, so ordered-vs-agreed
// stays reportable after an accept.
export const poLineRevisions = pgTable("po_line_revisions", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  responseId:   uuid("response_id").notNull().references(() => poSupplierResponses.id, { onDelete: "cascade" }),
  lineId:       uuid("line_id").notNull().references(() => tradeDocumentLines.id, { onDelete: "cascade" }),
  originalQty:  numeric("original_qty", { precision: 16, scale: 6 }).notNull(),
  originalDate: varchar("original_date", { length: 16 }),
  proposedQty:  numeric("proposed_qty", { precision: 16, scale: 6 }).notNull(),
  proposedDate: varchar("proposed_date", { length: 16 }),
  decision:     varchar("decision", { length: 12 }),   // accepted | declined (null while pending)
}, (t) => ({
  po_line_revisions_resp_idx: index("po_line_revisions_resp_idx").on(t.responseId),
}));

// =========================================================================
// GOODS RECEIPTS — the receiving step between a PO and a Bill (three-way match)
// Posts Dr Inventory / Cr GR/IR clearing and creates FIFO cost lots. A Bill
// created from receipts then clears GR/IR to Accounts Payable.
// =========================================================================
export const goodsReceipts = pgTable("goods_receipts", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  receiptNo:     varchar("receipt_no", { length: 32 }),
  supplierId:    uuid("supplier_id"),
  supplierLabel: varchar("supplier_label", { length: 255 }),
  receiptDate:   date("receipt_date").notNull(),
  currency:      varchar("currency", { length: 8 }),
  exchangeRate:  numeric("exchange_rate", { precision: 18, scale: 6 }),
  status:        varchar("status", { length: 16 }).notNull().default("Posted"), // Posted | Reversed
  entryId:       uuid("entry_id"),                                              // GL: Dr Inventory / Cr GR/IR
  // Where the goods physically landed. NULL resolves to the org default at
  // posting time — every receipt that predates locations has none.
  locationId:    uuid("location_id").references(() => stockLocations.id, { onDelete: "set null" }),
  grirTotal:     numeric("grir_total", { precision: 18, scale: 4 }).notNull().default("0"),   // home accrued
  billedAmount:  numeric("billed_amount", { precision: 18, scale: 4 }).notNull().default("0"),// home billed to date
  deliveryNoteNo: varchar("delivery_note_no", { length: 64 }),   // supplier's delivery note / ASN (0114)
  notes:         text("notes"),
  createdBy:     uuid("created_by"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
  updatedAt:     timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  goods_receipts_org_idx: index("goods_receipts_org_idx").on(t.orgId, t.status),
}));
export type GoodsReceipt = typeof goodsReceipts.$inferSelect;

export const goodsReceiptLines = pgTable("goods_receipt_lines", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  receiptId:   uuid("receipt_id").notNull().references(() => goodsReceipts.id, { onDelete: "cascade" }),
  itemId:      uuid("item_id").notNull(),
  skuId:       uuid("sku_id"),       // stock SKU received into (SI/FP); null = base UoM (RM)
  poId:        uuid("po_id"),        // trade_documents id (nullable — receive without a PO)
  poLineId:    uuid("po_line_id"),   // trade_document_lines id
  description: text("description"),
  qtyBase:     numeric("qty_base", { precision: 20, scale: 6 }).notNull(),        // received, item base UoM
  unitCost:    numeric("unit_cost", { precision: 18, scale: 6 }).notNull(),        // home, per base UoM
  amount:      numeric("amount", { precision: 18, scale: 4 }).notNull().default("0"), // home = qtyBase × unitCost
  lotId:       uuid("lot_id"),
  lotNo:       varchar("lot_no", { length: 64 }),
  expiryDate:  date("expiry_date"),
  billedQty:   numeric("billed_qty", { precision: 20, scale: 6 }).notNull().default("0"), // base billed to date
  createdAt:   timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  goods_receipt_lines_receipt_idx: index("goods_receipt_lines_receipt_idx").on(t.receiptId),
  goods_receipt_lines_po_idx: index("goods_receipt_lines_po_idx").on(t.poId),
}));
export type GoodsReceiptLine = typeof goodsReceiptLines.$inferSelect;

// =========================================================================
// JOB WORK ORDERS — subcontracting: send owned material to a vendor for
// external processing (knitting, dyeing, ...), receive it back transformed,
// still owned throughout. One row per dispatch->receive cycle. See
// lib/inventory/jobwork.ts.
// =========================================================================
export const jobWorkOrders = pgTable("job_work_orders", {
  id:                  uuid("id").defaultRandom().primaryKey(),
  orgId:               uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  docNumber:           varchar("doc_number", { length: 32 }),
  vendorId:            uuid("vendor_id"),
  vendorLabel:         varchar("vendor_label", { length: 255 }),
  sentItemId:          uuid("sent_item_id").notNull(),
  sentSkuId:           uuid("sent_sku_id"),
  sentQty:             numeric("sent_qty", { precision: 20, scale: 6 }).notNull(),
  sentAmount:          numeric("sent_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  dispatchDate:        date("dispatch_date").notNull(),
  dispatchEntryId:     uuid("dispatch_entry_id"),
  status:              varchar("status", { length: 32 }).notNull().default("Dispatched"), // Dispatched | PartiallyReceived | Closed
  salesOrderId:        uuid("sales_order_id"), // optional — the Sales Order this dispatch is for; drives the Order Production Tracker
  // Material leaves a store on dispatch and the transformed item comes back to
  // (usually) a different one.
  dispatchLocationId:  uuid("dispatch_location_id").references(() => stockLocations.id, { onDelete: "set null" }),
  receiveLocationId:   uuid("receive_location_id").references(() => stockLocations.id, { onDelete: "set null" }),
  expectedReturnDate:  date("expected_return_date"), // optional — set at dispatch; the supply-chain watchdog flags this order once it's still open past this date
  // "Most recent receipt" convenience pointers — kept for any existing reader,
  // but no longer the sole record of receiving once multiple tranches are
  // possible; see job_work_receipts (one row per tranche) below.
  receivedItemId:      uuid("received_item_id"),
  receivedSkuId:       uuid("received_sku_id"),
  receivedQty:         numeric("received_qty", { precision: 20, scale: 6 }), // running total across all receipts
  receivedLotId:       uuid("received_lot_id"),
  receiptId:           uuid("receipt_id"),
  receiveDate:         date("receive_date"),
  receiveEntryId:      uuid("receive_entry_id"),
  processingFeeAmount: numeric("processing_fee_amount", { precision: 14, scale: 2 }),
  // Set only when the order is explicitly closed (no more receipts expected).
  closedAt:            timestamp("closed_at"),
  closedBy:            uuid("closed_by"),
  wastageQty:          numeric("wastage_qty", { precision: 20, scale: 6 }),   // sentQty - receivedQty; negative = gain
  wastageAmount:       numeric("wastage_amount", { precision: 14, scale: 2 }),
  wastageEntryId:      uuid("wastage_entry_id"),
  expectedYieldPct:    numeric("expected_yield_pct", { precision: 9, scale: 4 }), // optional benchmark, informational only
  // 0115: same promise history as a PO line, plus why it is late and why
  // material was lost at close.
  originalExpectedReturnDate: date("original_expected_return_date"),
  returnRevisions:     integer("return_revisions").notNull().default(0),
  delayReason:         varchar("delay_reason", { length: 32 }),
  delayNote:           text("delay_note"),
  wastageReason:       varchar("wastage_reason", { length: 32 }),
  notes:               text("notes"),
  createdBy:           uuid("created_by"),
  createdAt:           timestamp("created_at").notNull().defaultNow(),
  updatedAt:           timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  job_work_orders_org_status_idx: index("job_work_orders_org_status_idx").on(t.orgId, t.status),
  job_work_orders_so_idx: index("job_work_orders_so_idx").on(t.salesOrderId),
}));
export type JobWorkOrder = typeof jobWorkOrders.$inferSelect;

/** One row per partial receipt tranche against a job_work_orders dispatch —
 *  a single dispatch may be received back across several deliveries. */
export const jobWorkReceipts = pgTable("job_work_receipts", {
  id:                  uuid("id").defaultRandom().primaryKey(),
  orgId:               uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  jobWorkOrderId:      uuid("job_work_order_id").notNull(),
  receivedItemId:      uuid("received_item_id").notNull(),
  receivedSkuId:       uuid("received_sku_id"),
  receivedQty:         numeric("received_qty", { precision: 20, scale: 6 }).notNull(),
  // How much of the DISPATCHED item (in ITS unit) this tranche represents —
  // needed whenever the received item's unit differs from the sent item's
  // (e.g. kg of fabric in -> count of garments out). Null means "assume 1:1
  // with receivedQty", which is exactly right when sent/received share a unit
  // (e.g. kg yarn -> kg fabric) and is the default for backward compatibility.
  materialQtyConsumed: numeric("material_qty_consumed", { precision: 20, scale: 6 }),
  receivedLotId:       uuid("received_lot_id"),
  receiptId:           uuid("receipt_id"),
  receiveDate:         date("receive_date").notNull(),
  receiveEntryId:      uuid("receive_entry_id"),
  processingFeeAmount: numeric("processing_fee_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  notes:               text("notes"),
  createdBy:           uuid("created_by"),
  createdAt:           timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  job_work_receipts_org_order_idx: index("job_work_receipts_org_order_idx").on(t.orgId, t.jobWorkOrderId),
}));
export type JobWorkReceipt = typeof jobWorkReceipts.$inferSelect;

// Supply-chain delay/exception flags — populated by the daily
// supplyChainWatchdog cron (inngest/functions/chase.ts), which scans open
// Job Work orders past expectedReturnDate, open PurchaseOrder trade_documents
// past expectedDeliveryDate, and open Manufacturing Orders past dueDate.
// Upserted by (orgId, sourceType, sourceId); resolvedAt is set (never
// deleted) once the underlying condition clears, so there's a real history.
export const supplyChainAlerts = pgTable("supply_chain_alerts", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sourceType:    varchar("source_type", { length: 16 }).notNull(), // po | jobwork | mo
  sourceId:      uuid("source_id").notNull(),
  salesOrderId:  uuid("sales_order_id"),
  kind:          varchar("kind", { length: 16 }).notNull(), // late | blocked
  severity:      varchar("severity", { length: 16 }).notNull().default("warning"), // warning | critical
  message:       text("message").notNull(),
  detectedAt:    timestamp("detected_at").notNull().defaultNow(),
  resolvedAt:    timestamp("resolved_at"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  supply_chain_alerts_source_idx: uniqueIndex("supply_chain_alerts_source_idx").on(t.orgId, t.sourceType, t.sourceId),
  supply_chain_alerts_open_idx: index("supply_chain_alerts_open_idx").on(t.orgId, t.resolvedAt),
  supply_chain_alerts_so_idx: index("supply_chain_alerts_so_idx").on(t.salesOrderId),
}));
export type SupplyChainAlert = typeof supplyChainAlerts.$inferSelect;

// =========================================================================
// MAKER-CHECKER APPROVAL — inventory postings above a value threshold (or
// always, for Job Work dispatch) are staged here instead of posting
// immediately; nothing touches inventory_lots/journal_entries/the domain
// tables until a DIFFERENT user approves. See lib/inventory/approvals.ts.
// =========================================================================
export const approvalThresholds = pgTable("approval_thresholds", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  entityType:      varchar("entity_type", { length: 32 }).notNull(), // jobwork_dispatch | production_build | goods_receipt | shipment
  thresholdAmount: numeric("threshold_amount", { precision: 14, scale: 2 }), // null = no value-based gate
  alwaysRequire:   boolean("always_require").notNull().default(false),       // gate regardless of amount
  createdAt:       timestamp("created_at").notNull().defaultNow(),
  updatedAt:       timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  approval_thresholds_org_entity_unique: uniqueIndex("approval_thresholds_org_entity_unique").on(t.orgId, t.entityType),
}));
export type ApprovalThreshold = typeof approvalThresholds.$inferSelect;

export const pendingApprovals = pgTable("pending_approvals", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  entityType:      varchar("entity_type", { length: 32 }).notNull(),
  payloadJson:     jsonb("payload_json").notNull(),   // the validated posting input, re-invoked verbatim on approval
  amount:          numeric("amount", { precision: 14, scale: 2 }).notNull().default("0"),
  requestedBy:     uuid("requested_by"),
  status:          varchar("status", { length: 16 }).notNull().default("Pending"), // Pending | Approved | Rejected
  approvedBy:      uuid("approved_by"),
  approvedAt:      timestamp("approved_at"),
  rejectedReason:  text("rejected_reason"),
  resultId:        uuid("result_id"),   // the id of whatever got created once approved (job_work_orders.id, production_runs.id, ...)
  createdAt:       timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  pending_approvals_org_status_idx: index("pending_approvals_org_status_idx").on(t.orgId, t.status),
}));
export type PendingApproval = typeof pendingApprovals.$inferSelect;

// =========================================================================
// SALES SHIPMENTS — the fulfilment step between a Sales Order and an Invoice
// (order-to-cash mirror of goods receipts). Posts Dr COGS / Cr Inventory at
// FIFO cost when goods leave; the Invoice created from the shipment posts
// revenue only (Dr A/R / Cr Revenue) and does not relieve stock again.
// =========================================================================
export const salesShipments = pgTable("sales_shipments", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  shipmentNo:    varchar("shipment_no", { length: 32 }),
  customerId:    uuid("customer_id"),
  customerLabel: varchar("customer_label", { length: 255 }),
  shipmentDate:  date("shipment_date").notNull(),
  currency:      varchar("currency", { length: 8 }),
  exchangeRate:  numeric("exchange_rate", { precision: 18, scale: 6 }),
  status:        varchar("status", { length: 16 }).notNull().default("Posted"), // Posted | Reversed
  entryId:       uuid("entry_id"),                                              // GL: Dr COGS / Cr Inventory
  // Where the goods shipped FROM. NULL resolves to the org default.
  locationId:    uuid("location_id").references(() => stockLocations.id, { onDelete: "set null" }),
  cogsTotal:     numeric("cogs_total", { precision: 18, scale: 4 }).notNull().default("0"),   // home cost relieved
  saleTotal:     numeric("sale_total", { precision: 18, scale: 4 }).notNull().default("0"),   // sale value shipped (for invoicing)
  invoicedAmount: numeric("invoiced_amount", { precision: 18, scale: 4 }).notNull().default("0"), // sale value invoiced to date
  carrier:       varchar("carrier", { length: 64 }),          // 0114
  carrierScac:   varchar("carrier_scac", { length: 4 }),      // 0149: the carrier's SCAC, for the 856's TD5
  trackingNo:    varchar("tracking_no", { length: 128 }),     // 0114
  deliveredDate: date("delivered_date"),                      // proof of delivery (0114)
  notes:         text("notes"),
  createdBy:     uuid("created_by"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
  updatedAt:     timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  sales_shipments_org_idx: index("sales_shipments_org_idx").on(t.orgId, t.status),
}));
export type SalesShipment = typeof salesShipments.$inferSelect;

export const shipmentLines = pgTable("shipment_lines", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  shipmentId:      uuid("shipment_id").notNull().references(() => salesShipments.id, { onDelete: "cascade" }),
  itemId:          uuid("item_id").notNull(),
  skuId:           uuid("sku_id"),       // stock SKU shipped (SI/FP)
  soId:            uuid("so_id"),        // trade_documents id (nullable — ship without an SO)
  soLineId:        uuid("so_line_id"),
  description:     text("description"),
  qtyBase:         numeric("qty_base", { precision: 20, scale: 6 }).notNull(),          // shipped, item base UoM
  unitCost:        numeric("unit_cost", { precision: 18, scale: 6 }).notNull().default("0"), // home FIFO cost relieved per base
  cogsAmount:      numeric("cogs_amount", { precision: 18, scale: 4 }).notNull().default("0"),
  saleRate:        numeric("sale_rate", { precision: 18, scale: 6 }),                    // sale price per base (for invoicing)
  incomeAccountId: varchar("income_account_id", { length: 64 }),
  taxRateId:       uuid("tax_rate_id"),
  invoicedQty:     numeric("invoiced_qty", { precision: 20, scale: 6 }).notNull().default("0"), // base invoiced to date
  createdAt:       timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  shipment_lines_shipment_idx: index("shipment_lines_shipment_idx").on(t.shipmentId),
  shipment_lines_so_idx: index("shipment_lines_so_idx").on(t.soId),
}));
export type ShipmentLine = typeof shipmentLines.$inferSelect;

// Packed units on a shipment (0143): a pallet or a carton, each with its own
// SSCC (AI 00, unique per org). A carton may sit on a pallet (parent_id), one
// level deep. What is in it: shipment_package_lines. Rules: lib/inventory/sscc.ts.
export const shipmentPackages = pgTable("shipment_packages", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  shipmentId:    uuid("shipment_id").notNull().references(() => salesShipments.id, { onDelete: "cascade" }),
  parentId:      uuid("parent_id").references((): any => shipmentPackages.id, { onDelete: "cascade" }),
  sscc:          varchar("sscc", { length: 18 }).notNull(),
  packType:      varchar("pack_type", { length: 32 }).notNull(),
  grossWeightKg: numeric("gross_weight_kg", { precision: 14, scale: 3 }),
  createdBy:     uuid("created_by"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  shipment_packages_sscc_uq: uniqueIndex("shipment_packages_sscc_uq").on(t.orgId, t.sscc),
  shipment_packages_shipment_idx: index("shipment_packages_shipment_idx").on(t.shipmentId),
}));
export const shipmentPackageLines = pgTable("shipment_package_lines", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  packageId:      uuid("package_id").notNull().references(() => shipmentPackages.id, { onDelete: "cascade" }),
  shipmentLineId: uuid("shipment_line_id").notNull().references(() => shipmentLines.id, { onDelete: "cascade" }),
  qtyBase:        numeric("qty_base", { precision: 20, scale: 6 }).notNull(),
}, (t) => ({ shipment_package_lines_package_idx: index("shipment_package_lines_package_idx").on(t.packageId) }));
// SSCCs captured on a goods receipt from the supplier's pallet labels (0143).
export const goodsReceiptPackages = pgTable("goods_receipt_packages", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  receiptId: uuid("receipt_id").notNull().references(() => goodsReceipts.id, { onDelete: "cascade" }),
  sscc:      varchar("sscc", { length: 18 }).notNull(),
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ goods_receipt_packages_uq: uniqueIndex("goods_receipt_packages_uq").on(t.receiptId, t.sscc) }));

// EXPECTED DELIVERIES (0144): what a supplier says is coming, from an ASN (856 / DESADV) or typed by hand.
// A claim, never stock. "Received" = goodsReceiptId set (voiding the receipt nulls it); only cancellation is stored.
// The reference index is on upper(reference) WHERE active, declared in the SQL migration only.
export const expectedDeliveries = pgTable("expected_deliveries", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  supplierId:     uuid("supplier_id").references(() => parties.id, { onDelete: "set null" }),
  poId:           uuid("po_id").references(() => tradeDocuments.id, { onDelete: "set null" }),
  source:         varchar("source", { length: 8 }).notNull().default("manual"),   // manual | asn
  reference:      varchar("reference", { length: 64 }),                           // the supplier ASN / delivery note no.
  shipDate:       date("ship_date"),
  expectedDate:   date("expected_date"),
  carrier:        varchar("carrier", { length: 64 }),
  trackingNo:     varchar("tracking_no", { length: 64 }),
  status:         varchar("status", { length: 12 }).notNull().default("open"),     // open | cancelled
  goodsReceiptId: uuid("goods_receipt_id").references(() => goodsReceipts.id, { onDelete: "set null" }),
  notes:          text("notes"),
  createdBy:      uuid("created_by"),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
  updatedAt:      timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ expected_deliveries_org_po_idx: index("expected_deliveries_org_po_idx").on(t.orgId, t.poId) }));

export const expectedDeliveryPackages = pgTable("expected_delivery_packages", {
  id:                 uuid("id").defaultRandom().primaryKey(),
  orgId:              uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  expectedDeliveryId: uuid("expected_delivery_id").notNull().references(() => expectedDeliveries.id, { onDelete: "cascade" }),
  sscc:               varchar("sscc", { length: 18 }).notNull(),
  packType:           varchar("pack_type", { length: 32 }),
  parentSscc:         varchar("parent_sscc", { length: 18 }),
}, (t) => ({ expected_delivery_packages_uq: uniqueIndex("expected_delivery_packages_uq").on(t.expectedDeliveryId, t.sscc) }));

export const expectedDeliveryLines = pgTable("expected_delivery_lines", {
  id:                 uuid("id").defaultRandom().primaryKey(),
  orgId:              uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  expectedDeliveryId: uuid("expected_delivery_id").notNull().references(() => expectedDeliveries.id, { onDelete: "cascade" }),
  lineNo:             integer("line_no").notNull(),
  poLineId:           uuid("po_line_id").references(() => tradeDocumentLines.id, { onDelete: "set null" }),
  itemId:             uuid("item_id").notNull().references(() => apItems.id, { onDelete: "restrict" }),
  qtyBase:            numeric("qty_base", { precision: 20, scale: 6 }).notNull(),
  sscc:               varchar("sscc", { length: 18 }),
  supplierBatchNo:    varchar("supplier_batch_no", { length: 64 }),
  productionDate:     date("production_date"),
  bestBeforeDate:     date("best_before_date"),
  expiryDate:         date("expiry_date"),
}, (t) => ({ expected_delivery_lines_delivery_idx: index("expected_delivery_lines_delivery_idx").on(t.expectedDeliveryId) }));

// EDI (0145): one profile per party, and every file in/out with its raw payload. lib/edi/**.
export const ediPartners = pgTable("edi_partners", {
  id:                uuid("id").defaultRandom().primaryKey(),
  orgId:             uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyId:           uuid("party_id").notNull().references(() => parties.id, { onDelete: "cascade" }),
  enabled:           boolean("enabled").notNull().default(true),
  mode:              varchar("mode", { length: 4 }).notNull().default("test"),        // test | live
  standard:          varchar("standard", { length: 8 }).notNull().default("x12"),
  version:           varchar("version", { length: 8 }).notNull().default("004010"),  // 004010 | 005010
  senderQualifier:   varchar("sender_qualifier", { length: 2 }).notNull(),
  senderId:          varchar("sender_id", { length: 15 }).notNull(),
  receiverQualifier: varchar("receiver_qualifier", { length: 2 }).notNull(),
  receiverId:        varchar("receiver_id", { length: 15 }).notNull(),
  senderAppId:       varchar("sender_app_id", { length: 15 }),                        // GS02; null = sender_id
  receiverAppId:     varchar("receiver_app_id", { length: 15 }),                      // GS03; null = receiver_id
  transport:         varchar("transport", { length: 16 }).notNull().default("manual"),  // manual | sftp | as2
  gatewayRef:        varchar("gateway_ref", { length: 64 }),                          // 0153: the gateway's name for this partner (null while manual)
  docsOut:           jsonb("docs_out").notNull().default(["850"]),
  requirePartNumber: boolean("require_part_number").notNull().default(true),
  requireGtin:       boolean("require_gtin").notNull().default(false),
  taxType:           varchar("tax_type", { length: 2 }).notNull().default("ZZ"),      // 0148: TXI01 on our 810 (ZZ = mutually defined)
  unitOverrides:     jsonb("unit_overrides").notNull().default({}),
  nextControlNo:     bigint("next_control_no", { mode: "number" }).notNull().default(1),
  notes:             text("notes"),
  createdBy:         uuid("created_by"),
  createdAt:         timestamp("created_at").notNull().defaultNow(),
  updatedAt:         timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ edi_partners_party_uq: uniqueIndex("edi_partners_party_uq").on(t.orgId, t.partyId) }));

export const ediMessages = pgTable("edi_messages", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partnerId:     uuid("partner_id").notNull().references(() => ediPartners.id, { onDelete: "restrict" }),
  partyId:       uuid("party_id").references(() => parties.id, { onDelete: "set null" }),
  direction:     varchar("direction", { length: 3 }).notNull(),     // out | in
  docType:       varchar("doc_type", { length: 8 }).notNull(),       // 850 …
  standard:      varchar("standard", { length: 8 }).notNull(),
  version:       varchar("version", { length: 8 }).notNull(),
  test:          boolean("test").notNull(),
  status:        varchar("status", { length: 16 }).notNull().default("generated"), // generated | sent | void
  interchangeNo: bigint("interchange_no", { mode: "number" }).notNull(),
  groupNo:       bigint("group_no", { mode: "number" }).notNull(),
  txnNo:         varchar("txn_no", { length: 9 }).notNull(),
  appDocType:    varchar("app_doc_type", { length: 24 }),
  appDocId:      uuid("app_doc_id"),
  appDocNumber:  varchar("app_doc_number", { length: 64 }),
  fileName:      varchar("file_name", { length: 128 }).notNull(),
  payload:       text("payload").notNull(),
  payloadSha256: varchar("payload_sha256", { length: 64 }).notNull(),
  error:         text("error"),
  voidReason:    text("void_reason"),
  createdBy:     uuid("created_by"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
  sentAt:        timestamp("sent_at"),
  sentBy:        uuid("sent_by"),
  // Phase 2 (0146): on an outbound file, the 997 that answered it; on an inbound file, what was done with it.
  ackStatus:     varchar("ack_status", { length: 24 }),   // accepted | accepted_with_errors | partially_accepted | rejected
  ackedAt:       timestamp("acked_at"),
  ackMessageId:  uuid("ack_message_id"),
  result:        jsonb("result"),
  // 0153: a gateway takes an outbound file (claimed_at), delivers it, and reports back; failures are counted and kept.
  claimedAt:        timestamp("claimed_at"),
  deliveryAttempts: integer("delivery_attempts").notNull().default(0),
  deliveryError:    text("delivery_error"),
}, (t) => ({
  edi_messages_control_uq: uniqueIndex("edi_messages_control_uq").on(t.partnerId, t.direction, t.interchangeNo),
  edi_messages_doc_idx: index("edi_messages_doc_idx").on(t.orgId, t.appDocId),
}));

// EDI gateway credentials (0153): ONE secret per organisation per gateway. The gateway (SFTP / AS2 server) calls
// /api/public/edi-gateway/* with it; the org comes from the credential, never from a request. Only a hash is kept.
export const ediGateways = pgTable("edi_gateways", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:       varchar("name", { length: 80 }).notNull(),
  tokenHash:  varchar("token_hash", { length: 64 }).notNull(),
  tokenLast4: varchar("token_last4", { length: 4 }).notNull(),
  createdBy:  uuid("created_by"),
  createdAt:  timestamp("created_at").notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at"),
  revokedAt:  timestamp("revoked_at"),
  status:     jsonb("status"),                 // the courier's last host report (0154), see lib/edi/gateway-health.ts
  statusAt:   timestamp("status_at"),
}, (t) => ({ edi_gateways_token_uq: uniqueIndex("edi_gateways_token_uq").on(t.tokenHash) }));

// =========================================================================
// TRANSACTION LINKS — the relationship graph (Estimate→Invoice, Payment→
// Invoice, PO→Bill, …). Queryable in both directions. See lib/accounting/links.
// =========================================================================
export const transactionLinks = pgTable("transaction_links", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  fromType:  varchar("from_type", { length: 24 }).notNull(),
  fromId:    uuid("from_id").notNull(),
  // Optional line-level target, mirroring QBO's LinkedTxn.TxnLineId — a
  // journal_lines.id or trade_document_lines.id row, when the link is more
  // specific than "this whole document". No FK: fromType/toType are
  // polymorphic across two different line tables, same tradeoff as
  // fromId/toId below.
  fromLineId: uuid("from_line_id"),
  toType:    varchar("to_type", { length: 24 }).notNull(),
  toId:      uuid("to_id").notNull(),
  toLineId:  uuid("to_line_id"),
  relation:  varchar("relation", { length: 24 }).notNull(),   // progress_invoice | conversion | po_bill | receipt_bill | payment | credit | deposit_sweep
  amount:    numeric("amount", { precision: 14, scale: 2 }).notNull().default("0"),
  // Quantity this link represents, in the FROM line's base UoM — null for
  // every relation except receipt_bill, where it's the exact qty a specific
  // Bill billed of a specific goods-receipt line (fromLineId). The GL never
  // stores quantity (journal_lines has none), so this is the one place a
  // Bill-from-receipt's per-line qty survives for editing/matching-table use.
  qty:       numeric("qty", { precision: 18, scale: 6 }),
  contextEntryId: uuid("context_entry_id"),                   // the transaction that created this link
  createdBy: uuid("created_by"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  transaction_links_org_from_idx: index("transaction_links_org_from_idx").on(t.orgId, t.fromType, t.fromId),
  transaction_links_org_to_idx:   index("transaction_links_org_to_idx").on(t.orgId, t.toType, t.toId),
}));
export type TransactionLink = typeof transactionLinks.$inferSelect;

/**
 * File attachments per document — QBO form-parity, Phase 4 (2026-10-25).
 * `docType`/`docId` are the same polymorphic discriminator Print/Download and
 * Email/Send already use (lib/accounting/document-print.ts's "ledger" |
 * "trade" kind + the journal_entries.id / trade_documents.id it points at),
 * not a new one — one table serves every document type, no FK (same
 * tradeoff transactionLinks.fromId/toId already accepts, for the same
 * reason: the id is polymorphic across two different tables).
 *
 * `blobUrl` is the real Vercel Blob storage URL and is NEVER returned to the
 * client directly — a download always proxies through an authenticated
 * route (app/api/documents/attachments/[id]/route.ts) that checks org
 * ownership first. Vercel Blob URLs are public-by-default (addRandomSuffix
 * gives obscurity, not access control), and these can be financial
 * documents (a scanned receipt, a signed PO) as sensitive as the ledger
 * entry they're attached to — so access control lives in OUR layer, not the
 * storage provider's.
 */
export const documentAttachments = pgTable("document_attachments", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  docType:     varchar("doc_type", { length: 16 }).notNull(),   // ledger | trade
  docId:       uuid("doc_id").notNull(),
  filename:    varchar("filename", { length: 255 }).notNull(),
  contentType: varchar("content_type", { length: 128 }),
  sizeBytes:   integer("size_bytes"),
  blobUrl:     varchar("blob_url", { length: 2048 }).notNull(),
  uploadedBy:  uuid("uploaded_by"),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  document_attachments_doc_idx: index("document_attachments_doc_idx").on(t.orgId, t.docType, t.docId),
}));
export type DocumentAttachment = typeof documentAttachments.$inferSelect;

export const journalLines = pgTable("journal_lines", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  entryId:      uuid("entry_id").notNull().references(() => journalEntries.id, { onDelete: "cascade" }),
  lineNo:       integer("line_no").notNull(),
  accountId:    uuid("account_id").notNull().references(() => apAccounts.id),
  description:  text("description"),
  // Exactly one of debit/credit is non-zero per line (enforced in lib/ledger).
  // numeric (not real/float) — ledger money must be exact to the cent.
  debit:        numeric("debit", { precision: 14, scale: 2 }).notNull().default("0"),
  credit:       numeric("credit", { precision: 14, scale: 2 }).notNull().default("0"),
  // Dimensions — reference ap_dimensions ids (nullable).
  classId:      uuid("class_id"),
  locationId:   uuid("location_id"),
  costCentreId: uuid("cost_centre_id"),
  // Optional business links for subledger drill-down.
  customerId:   uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
  projectId:    uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  // The line's "Name" (QBO Entity) — the party a control-account line ties to.
  // Required on A/R (Customer) and A/P (Vendor) lines; used for Payroll (Employee).
  nameType:     varchar("name_type", { length: 16 }),   // Customer | Vendor | Employee
  nameId:       uuid("name_id"),                          // party id where one exists
  nameLabel:    varchar("name_label", { length: 255 }),   // shown name (only field for free-typed employees)
  // Multi-currency: debit/credit above are HOME currency (the books). These
  // record what was entered in a foreign currency and the rate used to convert.
  currency:     varchar("currency", { length: 8 }),                 // line currency (null/home = home currency)
  exchangeRate: numeric("exchange_rate", { precision: 18, scale: 6 }),
  fxDebit:      numeric("fx_debit", { precision: 14, scale: 2 }),   // amount entered, in `currency`
  fxCredit:     numeric("fx_credit", { precision: 14, scale: 2 }),
  // Bank reconciliation: set when this line has been cleared in a reconciliation.
  reconciliationId: uuid("reconciliation_id"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
});
export type JournalLine = typeof journalLines.$inferSelect;

// =========================================================================
// BANK RECONCILIATIONS — match GL bank/credit-card lines to a statement.
// =========================================================================
export const bankReconciliations = pgTable("bank_reconciliations", {
  id:               uuid("id").defaultRandom().primaryKey(),
  orgId:            uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  accountId:        uuid("account_id").notNull(),
  statementDate:    date("statement_date").notNull(),
  beginningBalance: numeric("beginning_balance", { precision: 14, scale: 2 }).notNull().default("0"),
  statementBalance: numeric("statement_balance", { precision: 14, scale: 2 }).notNull().default("0"),
  clearedBalance:   numeric("cleared_balance", { precision: 14, scale: 2 }).notNull().default("0"),
  status:           varchar("status", { length: 16 }).notNull().default("Reconciled"),
  reconciledBy:     uuid("reconciled_by"),
  createdAt:        timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  bank_recs_acct_idx: index("bank_recs_acct_idx").on(t.orgId, t.accountId),
}));
export type BankReconciliation = typeof bankReconciliations.$inferSelect;

// Employees — a Name list (party). Same envelope as other master lists.
export const employees = pgTable("employees", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  externalId:   varchar("external_id", { length: 64 }),
  source:       varchar("source", { length: 16 }).notNull().default("native"),
  name:         varchar("name", { length: 255 }).notNull(),
  email:        varchar("email", { length: 255 }),
  phone:        varchar("phone", { length: 64 }),
  currency:     varchar("currency", { length: 8 }),
  status:       varchar("status", { length: 32 }).notNull().default("Active"),
  raw:          jsonb("raw"),
  lastSyncedAt: timestamp("last_synced_at"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
});
export type Employee = typeof employees.$inferSelect;

// =========================================================================
// PURCHASE REQUESTS
// =========================================================================
export const purchaseRequests = pgTable("purchase_requests", {
  id:                  uuid("id").defaultRandom().primaryKey(),
  orgId:               uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  requestNumber:       varchar("request_number", { length: 64 }).notNull(),
  requesterId:         uuid("requester_id").references(() => users.id, { onDelete: "set null" }),
  supplierId:          uuid("supplier_id").references(() => apSuppliers.id, { onDelete: "set null" }),
  title:               varchar("title", { length: 500 }).notNull(),
  description:         text("description"),
  businessJustification: text("business_justification"),
  requiredByDate:      varchar("required_by_date", { length: 16 }),
  currency:            varchar("currency", { length: 8 }).notNull().default("EUR"),
  estimatedTotal:      real("estimated_total"),
  status:              varchar("status", { length: 32 }).notNull().default("Draft"),
  // Draft | Submitted | Pending Review | Pending Approval | Approved | Rejected | Cancelled | Converted to PO
  workflowStage:       varchar("workflow_stage", { length: 64 }),
  assignedApproverId:  uuid("assigned_approver_id").references(() => users.id, { onDelete: "set null" }),
  departmentId:        varchar("department_id", { length: 64 }),
  projectId:           varchar("project_id", { length: 64 }),
  customerId:          varchar("customer_id_ref", { length: 64 }),
  costCentreId:        varchar("cost_centre_id", { length: 64 }),
  notes:               text("notes"),
  createdAt:           timestamp("created_at").notNull().defaultNow(),
  updatedAt:           timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  idx_purchase_requests_org_id: index("idx_purchase_requests_org_id").on(t.orgId),
}));
export type PurchaseRequest = typeof purchaseRequests.$inferSelect;

// =========================================================================
// PURCHASE ORDERS
// =========================================================================
export const purchaseOrders = pgTable("purchase_orders", {
  id:                  uuid("id").defaultRandom().primaryKey(),
  orgId:               uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  poNumber:            varchar("po_number", { length: 64 }).notNull(),
  requestId:           uuid("request_id").references(() => purchaseRequests.id, { onDelete: "set null" }),
  supplierId:          uuid("supplier_id").references(() => apSuppliers.id, { onDelete: "set null" }),
  poDate:              varchar("po_date", { length: 16 }),
  expectedDeliveryDate: varchar("expected_delivery_date", { length: 16 }),
  currency:            varchar("currency", { length: 8 }).notNull().default("EUR"),
  subtotal:            real("subtotal").notNull().default(0),
  taxTotal:            real("tax_total").notNull().default(0),
  total:               real("total").notNull().default(0),
  status:              varchar("status", { length: 32 }).notNull().default("Draft"),
  // Draft | Pending Approval | Approved | Pushed to Accounting | Partially Billed | Fully Billed | Closed | Cancelled | Rejected
  approvalStatus:      varchar("approval_status", { length: 32 }).notNull().default("Pending"),
  workflowStage:       varchar("workflow_stage", { length: 64 }),
  assignedApproverId:  uuid("assigned_approver_id").references(() => users.id, { onDelete: "set null" }),
  notes:               text("notes"),
  // QBO/Xero push
  qboId:               varchar("qbo_id", { length: 64 }),
  xeroId:              varchar("xero_id", { length: 64 }),
  externalDocNumber:   varchar("external_doc_number", { length: 64 }),
  pushedAt:            timestamp("pushed_at"),
  pushStatus:          varchar("push_status", { length: 32 }),   // 'pending' | 'success' | 'failed'
  lastPushError:       text("last_push_error"),
  createdByUserId:     uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  approvedByUserId:    uuid("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
  approvedAt:          timestamp("approved_at"),
  createdAt:           timestamp("created_at").notNull().defaultNow(),
  updatedAt:           timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  idx_purchase_orders_org_id: index("idx_purchase_orders_org_id").on(t.orgId),
}));
export type PurchaseOrder = typeof purchaseOrders.$inferSelect;

// =========================================================================
// PURCHASE ORDER LINES
// =========================================================================
export const purchaseOrderLines = pgTable("purchase_order_lines", {
  id:                  uuid("id").defaultRandom().primaryKey(),
  orgId:               uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  purchaseOrderId:     uuid("purchase_order_id").notNull().references(() => purchaseOrders.id, { onDelete: "cascade" }),
  lineNumber:          integer("line_number").notNull().default(1),
  itemId:              varchar("item_id", { length: 64 }),
  description:         text("description"),
  quantity:            real("quantity").notNull().default(1),
  unitPrice:           real("unit_price").notNull().default(0),
  accountId:           varchar("account_id", { length: 64 }),
  taxRateId:           varchar("tax_rate_id", { length: 64 }),
  projectId:           varchar("project_id", { length: 64 }),
  customerId:          varchar("customer_id_ref", { length: 64 }),
  costCentreId:        varchar("cost_centre_id", { length: 64 }),
  trackingCategoryId:  varchar("tracking_category_id", { length: 64 }),
  classId:             varchar("class_id", { length: 64 }),
  departmentId:        varchar("department_id", { length: 64 }),
  lineSubtotal:        real("line_subtotal").notNull().default(0),
  lineTax:             real("line_tax").notNull().default(0),
  lineTotal:           real("line_total").notNull().default(0),
  createdAt:           timestamp("created_at").notNull().defaultNow(),
  updatedAt:           timestamp("updated_at").notNull().defaultNow(),
});
export type PurchaseOrderLine = typeof purchaseOrderLines.$inferSelect;

// =========================================================================
// AP BILLS (synced from QBO/Xero)
// =========================================================================
export const apBills = pgTable("ap_bills", {
  id:                     uuid("id").defaultRandom().primaryKey(),
  orgId:                  uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  supplierId:             uuid("supplier_id").references(() => apSuppliers.id, { onDelete: "set null" }),
  billNumber:             varchar("bill_number", { length: 64 }),
  reference:              varchar("reference", { length: 128 }),
  billDate:               varchar("bill_date", { length: 16 }),
  dueDate:                varchar("due_date", { length: 16 }),
  currency:               varchar("currency", { length: 8 }).notNull().default("EUR"),
  subtotal:               real("subtotal").notNull().default(0),
  taxTotal:               real("tax_total").notNull().default(0),
  total:                  real("total").notNull().default(0),
  amountPaid:             real("amount_paid").notNull().default(0),
  balance:                real("balance").notNull().default(0),
  accountingPaymentStatus: varchar("accounting_payment_status", { length: 32 }).notNull().default("Unpaid"),
  // Unpaid | Partially Paid | Paid | Voided
  workflowStatus:         varchar("workflow_status", { length: 64 }).notNull().default("Synced from Accounting"),
  // Synced from Accounting | Pending Review | Pending Approval | Approved | Rejected | On Hold | Ready for Payment | Scheduled | Paid
  approvalStatus:         varchar("approval_status", { length: 32 }),
  purchaseOrderId:        uuid("purchase_order_id").references(() => purchaseOrders.id, { onDelete: "set null" }),
  externalPurchaseOrderRef: varchar("external_purchase_order_ref", { length: 128 }),
  qboPurchaseOrderId:     varchar("qbo_purchase_order_id", { length: 64 }),
  xeroPurchaseOrderId:    varchar("xero_purchase_order_id", { length: 64 }),
  qboId:                  varchar("qbo_id", { length: 64 }),
  xeroId:                 varchar("xero_id", { length: 64 }),
  sageIntacctId:          varchar("sage_intacct_id", { length: 64 }),
  // The GL entry this bill mirrors, for source='native' bills posted through
  // lib/accounting/documents.ts (Dr expense per line / Cr A/P). Null for
  // provider-mirrored bills, whose ledger lives in QBO/Xero/Sage — posting
  // those ourselves would double-count. See bridgeNativeBill().
  entryId:                uuid("entry_id"),
  source:                 varchar("source", { length: 16 }).notNull().default("native"), // 'native' | 'qbo' | 'xero' | 'sage'
  assignedApproverId:     uuid("assigned_approver_id").references(() => users.id, { onDelete: "set null" }),
  approvedByUserId:       uuid("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
  approvedAt:             timestamp("approved_at"),
  approvalNotePushedAt:   timestamp("approval_note_pushed_at"),
  approverEmail:          varchar("approver_email", { length: 256 }),  // cached external approver email
  lastApprovalSentAt:     timestamp("last_approval_sent_at"),
  privateNote:            text("private_note"),
  lastSyncAt:             timestamp("last_sync_at"),
  createdAt:              timestamp("created_at").notNull().defaultNow(),
  updatedAt:              timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  idx_ap_bills_org_id: index("idx_ap_bills_org_id").on(t.orgId),
  ap_bills_org_entry_idx: index("ap_bills_org_entry_idx").on(t.orgId, t.entryId),
  ap_bills_org_qbo_unique: uniqueIndex("ap_bills_org_qbo_unique").on(t.orgId, t.qboId).where(sql`${t.qboId} IS NOT NULL`),
  ap_bills_org_xero_unique: uniqueIndex("ap_bills_org_xero_unique").on(t.orgId, t.xeroId).where(sql`${t.xeroId} IS NOT NULL`),
  ap_bills_org_sage_unique: uniqueIndex("ap_bills_org_sage_unique").on(t.orgId, t.sageIntacctId).where(sql`${t.sageIntacctId} IS NOT NULL`),
}));
export type ApBill = typeof apBills.$inferSelect;

// =========================================================================
// AP BILL LINES
// =========================================================================
export const apBillLines = pgTable("ap_bill_lines", {
  id:                  uuid("id").defaultRandom().primaryKey(),
  orgId:               uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  billId:              uuid("bill_id").notNull().references(() => apBills.id, { onDelete: "cascade" }),
  lineNumber:          integer("line_number").notNull().default(1),
  itemId:              varchar("item_id", { length: 64 }),
  itemName:            varchar("item_name", { length: 256 }),
  description:         text("description"),
  quantity:            real("quantity").notNull().default(1),
  unitPrice:           real("unit_price").notNull().default(0),
  accountId:           varchar("account_id", { length: 64 }),
  accountName:         varchar("account_name", { length: 256 }),
  taxRateId:           varchar("tax_rate_id", { length: 64 }),
  projectId:           varchar("project_id", { length: 64 }),
  customerId:          varchar("customer_id_ref", { length: 64 }),
  costCentreId:        varchar("cost_centre_id", { length: 64 }),
  trackingCategoryId:  varchar("tracking_category_id", { length: 64 }),
  classId:             varchar("class_id", { length: 64 }),
  departmentId:        varchar("department_id", { length: 64 }),
  lineSubtotal:        real("line_subtotal").notNull().default(0),
  lineTax:             real("line_tax").notNull().default(0),
  lineTotal:           real("line_total").notNull().default(0),
  createdAt:           timestamp("created_at").notNull().defaultNow(),
  updatedAt:           timestamp("updated_at").notNull().defaultNow(),
});
export type ApBillLine = typeof apBillLines.$inferSelect;

// =========================================================================
// AP APPROVALS (generic — covers PRs, POs, Bills, Payment Runs)
// =========================================================================
export const apApprovals = pgTable("ap_approvals", {
  id:                uuid("id").defaultRandom().primaryKey(),
  orgId:             uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  entityType:        varchar("entity_type", { length: 32 }).notNull(),
  // 'purchase_request' | 'purchase_order' | 'bill' | 'payment_run'
  entityId:          uuid("entity_id").notNull(),
  workflowId:        uuid("workflow_id"),
  stepNumber:        integer("step_number").notNull().default(1),
  approverUserId:    uuid("approver_user_id").references(() => users.id, { onDelete: "set null" }),
  approverRole:      varchar("approver_role", { length: 64 }),
  status:            varchar("status", { length: 32 }).notNull().default("Pending"),
  // Pending | Approved | Rejected | Delegated | Skipped | Cancelled
  decision:          varchar("decision", { length: 32 }),
  comments:          text("comments"),
  approvedAt:        timestamp("approved_at"),
  rejectedAt:        timestamp("rejected_at"),
  delegatedToUserId: uuid("delegated_to_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt:         timestamp("created_at").notNull().defaultNow(),
  updatedAt:         timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  idx_ap_approvals_org_entity: index("idx_ap_approvals_org_entity").on(t.orgId, t.entityType, t.entityId),
}));
export type ApApproval = typeof apApprovals.$inferSelect;

// =========================================================================
// AP WORKFLOW RULES
// =========================================================================
export const apWorkflowRules = pgTable("ap_workflow_rules", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:           varchar("name", { length: 255 }).notNull(),
  entityType:     varchar("entity_type", { length: 32 }).notNull(),
  // 'purchase_request' | 'purchase_order' | 'bill' | 'payment_run'
  isActive:       boolean("is_active").notNull().default(true),
  conditionsJson: jsonb("conditions_json").notNull().default({}),
  stepsJson:      jsonb("steps_json").notNull().default([]),
  priority:       integer("priority").notNull().default(0),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
  updatedAt:      timestamp("updated_at").notNull().defaultNow(),
});
export type ApWorkflowRule = typeof apWorkflowRules.$inferSelect;

// =========================================================================
// AP SUPPLIER QUERIES (equivalent to AR disputes)
// =========================================================================
export const apSupplierQueries = pgTable("ap_supplier_queries", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  supplierId:      uuid("supplier_id").references(() => apSuppliers.id, { onDelete: "set null" }),
  billId:          uuid("bill_id").references(() => apBills.id, { onDelete: "set null" }),
  purchaseOrderId: uuid("purchase_order_id").references(() => purchaseOrders.id, { onDelete: "set null" }),
  category:        varchar("category", { length: 64 }).notNull(),
  // Missing PO | Incorrect Amount | Duplicate Bill | Wrong Tax | Goods Not Received
  // Supplier Statement Mismatch | Bank Details Verification | Internal Coding Issue
  // Approval Clarification | Other
  reason:          text("reason"),
  source:          varchar("source", { length: 32 }),
  assignedToUserId: uuid("assigned_to_user_id").references(() => users.id, { onDelete: "set null" }),
  status:          varchar("status", { length: 32 }).notNull().default("Open"),
  // Open | Under Review | Resolved | Rejected | Closed
  resolution:      text("resolution"),
  resolvedByUserId: uuid("resolved_by_user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
  resolvedAt:      timestamp("resolved_at"),
  updatedAt:       timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  idx_ap_supplier_queries_org_id: index("idx_ap_supplier_queries_org_id").on(t.orgId),
}));
export type ApSupplierQuery = typeof apSupplierQueries.$inferSelect;

// =========================================================================
// PAYMENT RUNS
// =========================================================================
export const paymentRuns = pgTable("payment_runs", {
  id:                   uuid("id").defaultRandom().primaryKey(),
  orgId:                uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  runNumber:            varchar("run_number", { length: 64 }).notNull(),
  currency:             varchar("currency", { length: 8 }).notNull().default("EUR"),
  scheduledPaymentDate: varchar("scheduled_payment_date", { length: 16 }),
  status:               varchar("status", { length: 32 }).notNull().default("Draft"),
  // Draft | Pending Approval | Approved | Scheduled | Posted | Cancelled
  totalAmount:          real("total_amount").notNull().default(0),
  billCount:            integer("bill_count").notNull().default(0),
  notes:                text("notes"),
  createdByUserId:      uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
  approvedByUserId:     uuid("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
  approvedAt:           timestamp("approved_at"),
  postedAt:             timestamp("posted_at"),
  createdAt:            timestamp("created_at").notNull().defaultNow(),
  updatedAt:            timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  idx_payment_runs_org_id: index("idx_payment_runs_org_id").on(t.orgId),
}));
export type PaymentRun = typeof paymentRuns.$inferSelect;

// =========================================================================
// PAYMENT RUN ITEMS
// =========================================================================
export const paymentRunItems = pgTable("payment_run_items", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  paymentRunId:  uuid("payment_run_id").notNull().references(() => paymentRuns.id, { onDelete: "cascade" }),
  billId:        uuid("bill_id").notNull().references(() => apBills.id, { onDelete: "cascade" }),
  supplierId:    uuid("supplier_id").references(() => apSuppliers.id, { onDelete: "set null" }),
  amount:        real("amount").notNull(),
  currency:      varchar("currency", { length: 8 }).notNull().default("EUR"),
  dueDate:       varchar("due_date", { length: 16 }),
  status:        varchar("status", { length: 32 }).notNull().default("Pending"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
  updatedAt:     timestamp("updated_at").notNull().defaultNow(),
});
export type PaymentRunItem = typeof paymentRunItems.$inferSelect;

// =========================================================================
// AP APPROVAL TOKENS (external approver portal — like customerPortalTokens)
// =========================================================================
export const apApprovalTokens = pgTable("ap_approval_tokens", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  billId:         uuid("bill_id").references(() => apBills.id, { onDelete: "set null" }),  // primary/first bill (nullable for multi-bill tokens)
  billIds:        jsonb("bill_ids").$type<string[]>().notNull().default([]),               // all bills in this batch (like invoiceIds in customerPortalTokens)
  token:          text("token").notNull().unique(),
  approverEmail:  text("approver_email").notNull(),
  approverName:   text("approver_name"),
  sentByUserId:   uuid("sent_by_user_id").references(() => users.id, { onDelete: "set null" }),
  status:         varchar("status", { length: 32 }).notNull().default("Pending"),
  // Pending | Approved | Rejected | Expired
  decision:       text("decision"),           // rejection reason or approval note
  submittedAt:    timestamp("submitted_at"),
  expiresAt:      timestamp("expires_at").notNull(),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  idx_ap_approval_tokens_bill: index("idx_ap_approval_tokens_bill").on(t.billId),
}));
export type ApApprovalToken = typeof apApprovalTokens.$inferSelect;

// =========================================================================
// AP BILL COMMENTS (chat log per bill — internal + approver + system)
// =========================================================================
export const apBillComments = pgTable("ap_bill_comments", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  billId:      uuid("bill_id").notNull().references(() => apBills.id, { onDelete: "cascade" }),
  body:        text("body").notNull(),
  authorId:    uuid("author_id").references(() => users.id, { onDelete: "set null" }),
  authorName:  text("author_name").notNull(),
  channel:     varchar("channel", { length: 32 }).notNull().default("internal"),
  // internal | approver | system | email
  createdAt:   timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  idx_ap_bill_comments_bill: index("idx_ap_bill_comments_bill").on(t.billId),
}));
export type ApBillComment = typeof apBillComments.$inferSelect;

// Type exports
export type User = typeof users.$inferSelect;
export type Customer = typeof customers.$inferSelect;
export type Contact = typeof contacts.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Invoice = typeof invoices.$inferSelect;
export type Communication = typeof communications.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type EmailTemplate = typeof emailTemplates.$inferSelect;

// =========================================================================
// ADVANCED REPORTING MODULE
// Configurable management-reporting layer on top of QBO. QBO stays the system
// of record; these tables define a SEPARATE reporting model (dimensions,
// values, classification rules, line-level overrides) that reinterprets QBO
// activity without changing any QBO data. See lib/reporting/.
// =========================================================================

// A reporting dimension — generic, NOT hard-coded to "Profit Center".
// e.g. Profit Center, Region, Business Unit, Division, Cost Centre.
export const reportingDimensions = pgTable("reporting_dimensions", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:        varchar("name", { length: 120 }).notNull(),
  slug:        varchar("slug", { length: 64 }).notNull(),   // stable machine key, unique per org
  description: text("description"),
  kind:        varchar("kind", { length: 16 }).notNull().default("dimension"),  // "dimension" | "statement"
  sortOrder:   integer("sort_order").notNull().default(0),
  active:      boolean("active").notNull().default(true),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
  updatedAt:   timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ orgSlug: uniqueIndex("reporting_dimensions_org_slug_idx").on(t.orgId, t.slug) }));

// A member of a dimension, with optional hierarchy (parentId → parent value).
export const reportingDimensionValues = pgTable("reporting_dimension_values", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  dimensionId: uuid("dimension_id").notNull().references(() => reportingDimensions.id, { onDelete: "cascade" }),
  parentId:    uuid("parent_id"),   // self-ref (FK added in SQL); hierarchy independent of QBO
  name:        varchar("name", { length: 120 }).notNull(),
  code:        varchar("code", { length: 64 }),
  // Statement-line metadata (only meaningful when the dimension kind = "statement"):
  lineKind:    varchar("line_kind", { length: 16 }).notNull().default("detail"), // detail | computed | header
  sign:        integer("sign").notNull().default(1),        // P&L contribution sign
  formula:     jsonb("formula"),                            // computed lines: [{ code, op: "+"|"-" }]
  sortOrder:   integer("sort_order").notNull().default(0),
  active:      boolean("active").notNull().default(true),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
  updatedAt:   timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ dim: index("reporting_dimension_values_dim_idx").on(t.dimensionId) }));

// A classification rule: IF <conditions> THEN dimension = targetValue.
// `conditions` is a data-driven AND/OR/NOT tree (see lib/reporting/types.ts) —
// rules are configuration, never code.
export const reportingRules = pgTable("reporting_rules", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  dimensionId:  uuid("dimension_id").notNull().references(() => reportingDimensions.id, { onDelete: "cascade" }),
  targetValueId: uuid("target_value_id").references(() => reportingDimensionValues.id, { onDelete: "cascade" }),
  name:         varchar("name", { length: 160 }),
  description:  text("description"),
  priority:     integer("priority").notNull().default(100),   // higher wins; ties broken by specificity
  conditions:   jsonb("conditions").notNull().default({ op: "AND", conditions: [] }),
  active:       boolean("active").notNull().default(true),
  effectiveFrom: date("effective_from"),
  effectiveTo:  date("effective_to"),
  createdBy:    uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  updatedBy:    uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
  updatedAt:    timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ orgDim: index("reporting_rules_org_dim_idx").on(t.orgId, t.dimensionId) }));

// A line-level manual override — always beats rules. Keyed to a QBO txn line.
export const reportingOverrides = pgTable("reporting_overrides", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  dimensionId:    uuid("dimension_id").notNull().references(() => reportingDimensions.id, { onDelete: "cascade" }),
  valueId:        uuid("value_id").references(() => reportingDimensionValues.id, { onDelete: "cascade" }),
  txnType:        varchar("txn_type", { length: 32 }).notNull(),   // Invoice, Bill, JournalEntry, ...
  txnId:          varchar("txn_id", { length: 48 }).notNull(),     // QBO internal transaction Id
  lineId:         varchar("line_id", { length: 48 }).notNull(),    // QBO line Id (or synthetic index)
  originalValueId: uuid("original_value_id").references(() => reportingDimensionValues.id, { onDelete: "set null" }),
  reason:         text("reason"),
  userId:         uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
  updatedAt:      timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ line: uniqueIndex("reporting_overrides_line_dim_idx").on(t.orgId, t.dimensionId, t.txnType, t.txnId, t.lineId) }));

export type ReportingDimension = typeof reportingDimensions.$inferSelect;
export type ReportingDimensionValue = typeof reportingDimensionValues.$inferSelect;
export type ReportingRule = typeof reportingRules.$inferSelect;
export type ReportingOverride = typeof reportingOverrides.$inferSelect;

// =========================================================================
// CRM CUSTOM FIELDS (admin portal) — admin-defined properties on
// accounts / leads / contacts. Platform-level (admin CRM isn't org-scoped).
// =========================================================================
export const crmFieldDefs = pgTable("crm_field_defs", {
  id:        uuid("id").defaultRandom().primaryKey(),
  entity:    varchar("entity", { length: 16 }).notNull(),      // account | lead | contact
  fieldKey:  varchar("field_key", { length: 64 }).notNull(),
  label:     varchar("label", { length: 120 }).notNull(),
  fieldType: varchar("field_type", { length: 16 }).notNull().default("text"),
  options:   jsonb("options"),                                 // select/multiselect choices
  required:  boolean("required").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  active:    boolean("active").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ entityKey: uniqueIndex("crm_field_defs_entity_key_idx").on(t.entity, t.fieldKey) }));

export const crmFieldValues = pgTable("crm_field_values", {
  id:        uuid("id").defaultRandom().primaryKey(),
  defId:     uuid("def_id").notNull().references(() => crmFieldDefs.id, { onDelete: "cascade" }),
  entity:    varchar("entity", { length: 16 }).notNull(),
  entityId:  varchar("entity_id", { length: 64 }).notNull(),
  value:     jsonb("value"),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  defEntity: uniqueIndex("crm_field_values_def_entity_idx").on(t.defId, t.entityId),
  entityIdx: index("crm_field_values_entity_idx").on(t.entity, t.entityId),
}));

export type CrmFieldDef = typeof crmFieldDefs.$inferSelect;

// =========================================================================
// RESOURCE MANAGEMENT (Phase 1: capacity & scheduling) — a `resources` row
// is a bookable person or piece of equipment; `resource_assignments` books
// one against a Project/Manufacturing Order/Job Work order over a date
// range. Deliberately does NOT duplicate `employees` (contact master-data)
// or `projects` (customer-grouping label) — `employeeId` links to an
// existing employee record rather than re-storing name/email.
// =========================================================================
export const resources = pgTable("resources", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  type:          varchar("type", { length: 16 }).notNull(),          // person | equipment
  employeeId:    uuid("employee_id").references(() => employees.id, { onDelete: "set null" }), // set only for type=person linked to an existing Employee
  name:          varchar("name", { length: 160 }).notNull(),
  category:      varchar("category", { length: 80 }),                // free-text role/type, e.g. "Machine Operator", "CNC Machine #2"
  dailyCapacity: numeric("daily_capacity", { precision: 6, scale: 2 }).notNull().default("1"), // hours/day (person) or slots/day (equipment)
  // Timesheets/capacity (Phase 2). All nullable — a resource with none set just
  // has no cost rate and uses the org's default calendar/working pattern.
  costRatePerHour:   numeric("cost_rate_per_hour", { precision: 10, scale: 2 }), // actual pay cost (person) or running cost (equipment)
  holidayCalendarId: uuid("holiday_calendar_id").references(() => holidayCalendars.id, { onDelete: "set null" }), // null = org's default calendar
  workingDays:       integer("working_days").array(),                // ISO weekday numbers (1=Mon..7=Sun); null = org default Mon-Fri
  // People hierarchy (2026-11-01). userId = the login this person uses to fill
  // their own timesheet; managerId = line manager (Dynamics' resource manager);
  // designationId decides which reports they may open. All nullable.
  userId:        uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  managerId:     uuid("manager_id").references((): any => resources.id, { onDelete: "set null" }),
  designationId: uuid("designation_id").references((): any => resourceDesignations.id, { onDelete: "set null" }),
  department:    varchar("department", { length: 80 }),
  // Equipment only (Phase Q1, 2026-11-03). One physical machine is already
  // three records with three jobs — this bookable resource, the work centre
  // production hours and rates are charged to, and the fixed asset it
  // depreciates as. These two nullable links join them rather than adding a
  // fourth record. Both null = nothing changes for the resource.
  workCentreId:  uuid("work_centre_id").references(() => workCentres.id, { onDelete: "set null" }),
  fixedAssetId:  uuid("fixed_asset_id").references((): any => fixedAssets.id, { onDelete: "set null" }),
  status:        varchar("status", { length: 16 }).notNull().default("active"), // active | inactive
  notes:         text("notes"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
  updatedAt:     timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  orgTypeStatus: index("resources_org_type_status_idx").on(t.orgId, t.type, t.status),
  orgManagerIdx: index("resources_org_manager_idx").on(t.orgId, t.managerId),
  orgUserUnique: uniqueIndex("resources_org_user_unique").on(t.orgId, t.userId).where(sql`${t.userId} is not null`),
  // A work centre / asset IS one machine in this model. Two resources linked to
  // the same one would each show the same usage and look like two machines.
  orgWorkCentreUnique: uniqueIndex("resources_org_work_centre_unique").on(t.orgId, t.workCentreId).where(sql`${t.workCentreId} is not null`),
  orgFixedAssetUnique: uniqueIndex("resources_org_fixed_asset_unique").on(t.orgId, t.fixedAssetId).where(sql`${t.fixedAssetId} is not null`),
}));
export type Resource = typeof resources.$inferSelect;

// Personal, employment, emergency-contact and bank details for a person
// (lib/resources/personal-details.ts). `secrets` values are ENCRYPTED
// (lib/crypto) and only ever returned masked.
export const personDetails = pgTable("person_details", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  resourceId: uuid("resource_id").notNull().references(() => resources.id, { onDelete: "cascade" }),
  details:    jsonb("details").$type<Record<string, string>>().notNull().default({}),
  secrets:    jsonb("secrets").$type<Record<string, string>>().notNull().default({}),
  updatedAt:  timestamp("updated_at").notNull().defaultNow(),
  updatedBy:  uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
}, (t) => ({
  resourceUnique: uniqueIndex("person_details_resource_unique").on(t.resourceId),
  orgIdx: index("person_details_org_idx").on(t.orgId),
}));

// A designation (Dynamics' bookable-resource "default role") — "Software
// Engineer", "Team Lead", "Head of Delivery". `accessLevel` is what the
// designation lets its holder see and approve:
//   self       = own timesheet and reports only
//   team       = self + everyone who reports to them, directly or indirectly
//   department = team + everyone in the same department (Phase E)
//   all        = every person in the organisation
//
// Leading a project is a separate, ADDITIVE grant on top of any of these —
// see lib/resources/access.ts. varchar(16), not (8): "department" is ten
// characters and the original width would have refused it outright.
export const resourceDesignations = pgTable("resource_designations", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:        varchar("name", { length: 80 }).notNull(),
  accessLevel: varchar("access_level", { length: 16 }).notNull().default("self"), // self | team | department | all
  sortOrder:   integer("sort_order").notNull().default(0),
  status:      varchar("status", { length: 16 }).notNull().default("active"),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  orgIdx: index("resource_designations_org_idx").on(t.orgId, t.status),
}));
export type ResourceDesignation = typeof resourceDesignations.$inferSelect;

export const resourceAssignments = pgTable("resource_assignments", {
  id:                uuid("id").defaultRandom().primaryKey(),
  orgId:             uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  resourceId:        uuid("resource_id").notNull().references(() => resources.id, { onDelete: "cascade" }),
  // No FK: assignableType/assignableId are polymorphic across projects /
  // manufacturing_orders / job_work_orders, same tradeoff as
  // transactionLinks.fromType/fromId above.
  assignableType:    varchar("assignable_type", { length: 24 }).notNull(), // project | manufacturing_order | job_work_order
  assignableId:      uuid("assignable_id").notNull(),
  startDate:         date("start_date").notNull(),
  endDate:           date("end_date"),                                // null = open-ended
  allocationPercent: numeric("allocation_percent", { precision: 5, scale: 2 }).notNull().default("100"),
  status:            varchar("status", { length: 16 }).notNull().default("scheduled"), // scheduled | active | completed | cancelled
  notes:             text("notes"),
  createdBy:         uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:         timestamp("created_at").notNull().defaultNow(),
  updatedAt:         timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  orgResourceDates: index("resource_assignments_org_resource_dates_idx").on(t.orgId, t.resourceId, t.startDate, t.endDate),
  orgAssignable:    index("resource_assignments_org_assignable_idx").on(t.orgId, t.assignableType, t.assignableId),
}));
export type ResourceAssignment = typeof resourceAssignments.$inferSelect;

// =========================================================================
// RESOURCE MANAGEMENT (Phase 2: timesheets, capacity & leave) — real labour
// expense capture, mapped to the GL, distinct from Phase 1's forward-looking
// `resource_assignments` (a plan) and from a Manufacturing Order's own
// standard-cost labour absorption at completion (lib/inventory/mo-completion.ts,
// hours × work-centre rate — no link to any person or real pay cost). The
// standard-vs-actual labour variance that compares the two is a deliberate,
// separate follow-on, not built here.
// =========================================================================

// A region's public-holiday list (orgs with multi-region staff, e.g. UK + Ireland,
// need more than one). `resources.holidayCalendarId` null = the org's default.
export const holidayCalendars = pgTable("holiday_calendars", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:      varchar("name", { length: 128 }).notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  orgDefaultUnique: uniqueIndex("holiday_calendars_org_default_unique").on(t.orgId).where(sql`${t.isDefault} = true`),
}));
export type HolidayCalendar = typeof holidayCalendars.$inferSelect;

export const publicHolidays = pgTable("public_holidays", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  calendarId: uuid("calendar_id").notNull().references(() => holidayCalendars.id, { onDelete: "cascade" }),
  date:       date("date").notNull(),
  name:       varchar("name", { length: 128 }).notNull(),
  createdAt:  timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  calendarDateIdx: index("public_holidays_calendar_date_idx").on(t.calendarId, t.date),
}));
export type PublicHoliday = typeof publicHolidays.$inferSelect;

// Contracted hours WITH DATES (Resources, Phase B 2026-11-02).
//
// `resources.daily_capacity` / `working_days` are a current-value column pair:
// a person moving from four days to five rewrites their own history, so last
// quarter's utilisation silently restates itself. These rows say WHEN a
// pattern applied, so a figure for a past period stays what it was.
//
// The columns on `resources` are kept as the fallback for anyone these rows do
// not cover — nobody loses capacity they already had, and an org that never
// opens this screen behaves exactly as it does today.
//
// Overlapping rows resolve to the HIGHEST hours_per_day, never the sum:
// overlapping contracts describe the same person's week, they do not stack
// into a longer one.
export const resourceWorkingHours = pgTable("resource_working_hours", {
  id:            uuid("id").defaultRandom().primaryKey(),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  resourceId:    uuid("resource_id").notNull().references((): any => resources.id, { onDelete: "cascade" }),
  hoursPerDay:   numeric("hours_per_day", { precision: 6, scale: 2 }).notNull(),
  workingDays:   integer("working_days").array(),   // ISO 1=Mon..7=Sun; null = the resource's own pattern, else org default Mon-Fri
  effectiveFrom: date("effective_from").notNull(),
  effectiveTo:   date("effective_to"),              // null = still in force
  note:          varchar("note", { length: 160 }),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
  updatedAt:     timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  orgResourceFrom: index("resource_working_hours_org_resource_from_idx").on(t.orgId, t.resourceId, t.effectiveFrom),
}));
export type ResourceWorkingHours = typeof resourceWorkingHours.$inferSelect;

// A Timesheet Type is the single, org-configurable vocabulary a time entry is
// logged against — "Work", "Sick time", "Holiday - UK", "R&D", ... (the same
// list Dynamics calls "Type"). Deliberately NOT ap_items: these aren't
// buyable/sellable things, they're an expense classification — same shape as
// Classes/Tax Rates/Cost Centres under Accounting -> Setup, just with the
// extra fields a time category needs (category/billable/requiresAssignable/
// the COA mapping).
export const timesheetTypes = pgTable("timesheet_types", {
  id:                 uuid("id").defaultRandom().primaryKey(),
  orgId:              uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:               varchar("name", { length: 128 }).notNull(),
  category:           varchar("category", { length: 16 }).notNull(), // work | leave | internal
  billable:           boolean("billable").notNull().default(false),          // only meaningful when category='work'
  requiresAssignable: boolean("requires_assignable").notNull().default(false), // true => a Project/MO/Job Work must be picked
  isPublicHoliday:    boolean("is_public_holiday").notNull().default(false),  // leave subtype auto-suggested from the calendar, never balance-tracked
  expenseAccountId:   uuid("expense_account_id").notNull().references(() => accounts.id),
  status:             varchar("status", { length: 16 }).notNull().default("active"), // active | inactive
  sortOrder:          integer("sort_order").notNull().default(0),
  createdAt:          timestamp("created_at").notNull().defaultNow(),
  updatedAt:          timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  orgCategoryIdx: index("timesheet_types_org_category_idx").on(t.orgId, t.category, t.status),
}));
export type TimesheetType = typeof timesheetTypes.$inferSelect;

// Optional accrual rule for a leave-category Timesheet Type. A row exists ONLY
// if the admin explicitly turned balance tracking on for that type — an org
// that just wants to capture leave (no PTO accrual math) leaves this unset.
export const leavePolicies = pgTable("leave_policies", {
  id:                   uuid("id").defaultRandom().primaryKey(),
  orgId:                uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  timesheetTypeId:      uuid("timesheet_type_id").notNull().references(() => timesheetTypes.id, { onDelete: "cascade" }),
  accrualMethod:        varchar("accrual_method", { length: 16 }).notNull(), // fixed_annual | monthly
  accrualAmountPerYear: numeric("accrual_amount_per_year", { precision: 8, scale: 2 }).notNull().default("0"), // hours/year
  carryForwardCap:      numeric("carry_forward_cap", { precision: 8, scale: 2 }), // null = unlimited
  resetMonth:           integer("reset_month"), // 1-12; null = org's fiscal year start
  createdAt:            timestamp("created_at").notNull().defaultNow(),
  updatedAt:            timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  typeUnique: uniqueIndex("leave_policies_type_unique").on(t.timesheetTypeId),
}));
export type LeavePolicy = typeof leavePolicies.$inferSelect;

// Append-only ledger — a leave balance is SUM(hours) as-at a date, never a
// mutable field. Same "prove it, don't assert it" rule as every other balance
// in this app (lib/payroll/leave-balance.ts).
export const leaveBalanceEntries = pgTable("leave_balance_entries", {
  id:              uuid("id").defaultRandom().primaryKey(),
  orgId:           uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  resourceId:      uuid("resource_id").notNull().references(() => resources.id, { onDelete: "cascade" }),
  timesheetTypeId: uuid("timesheet_type_id").notNull().references(() => timesheetTypes.id),
  date:            date("date").notNull(),
  hours:           numeric("hours", { precision: 8, scale: 2 }).notNull(), // signed: + opening/accrual/carry-forward, - usage
  sourceType:      varchar("source_type", { length: 16 }).notNull(), // opening | accrual | usage | carry_forward | adjustment
  sourceId:        uuid("source_id"), // e.g. the time_entries.id that consumed it
  note:            text("note"),
  createdBy:       uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:       timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  orgResourceTypeDateIdx: index("leave_balance_entries_org_resource_type_date_idx").on(t.orgId, t.resourceId, t.timesheetTypeId, t.date),
}));
export type LeaveBalanceEntry = typeof leaveBalanceEntries.$inferSelect;

// One row per hour logged — Draft -> Submitted -> Approved -> Posted (or
// Rejected). Posting only happens in a batch (see timesheetBatches below);
// nothing here writes the GL by itself.
export const timeEntries = pgTable("time_entries", {
  id:               uuid("id").defaultRandom().primaryKey(),
  orgId:            uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  resourceId:       uuid("resource_id").notNull().references(() => resources.id, { onDelete: "cascade" }),
  date:             date("date").notNull(),
  hours:            numeric("hours", { precision: 6, scale: 2 }).notNull(),
  timesheetTypeId:  uuid("timesheet_type_id").notNull().references(() => timesheetTypes.id),
  // No FK: polymorphic across projects/manufacturing_orders/job_work_orders,
  // same shape (and tradeoff) as resourceAssignments.assignableType/assignableId
  // above — null/null when the Timesheet Type doesn't requireAssignable.
  assignableType:   varchar("assignable_type", { length: 24 }), // project | manufacturing_order | job_work_order
  assignableId:     uuid("assignable_id"),
  description:      varchar("description", { length: 255 }),
  status:           varchar("status", { length: 16 }).notNull().default("draft"), // draft | submitted | approved | rejected | posted
  rejectedReason:   text("rejected_reason"),
  batchId:          uuid("batch_id").references(() => timesheetBatches.id, { onDelete: "set null" }),
  createdBy:        uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  approvedBy:       uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
  approvedAt:       timestamp("approved_at"),
  createdAt:        timestamp("created_at").notNull().defaultNow(),
  updatedAt:        timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  orgResourceDateIdx:   index("time_entries_org_resource_date_idx").on(t.orgId, t.resourceId, t.date),
  orgStatusIdx:         index("time_entries_org_status_idx").on(t.orgId, t.status),
  orgAssignableIdx:     index("time_entries_org_assignable_idx").on(t.orgId, t.assignableType, t.assignableId),
}));
export type TimeEntry = typeof timeEntries.$inferSelect;

// One row per "Post timesheets" run = one journal entry covering every
// approved, unposted time entry whose date falls in [periodStart, periodEnd]
// — grouped by expense account (+ project dimension), not one GL line per
// resource. Per-resource/per-project detail stays in time_entries (the
// subledger); the GL carries the aggregate, same control-account/subledger
// split used everywhere else in this app (AR/AP, inventory).
export const timesheetBatches = pgTable("timesheet_batches", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  periodStart: date("period_start").notNull(),
  periodEnd:   date("period_end").notNull(),
  entryId:     uuid("entry_id"), // -> journal_entries.id
  totalHours:  numeric("total_hours", { precision: 10, scale: 2 }).notNull().default("0"),
  totalAmount: numeric("total_amount", { precision: 14, scale: 2 }).notNull().default("0"),
  status:      varchar("status", { length: 16 }).notNull().default("posted"), // posted | void
  createdBy:   uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  orgPeriodUnique: uniqueIndex("timesheet_batches_org_period_unique").on(t.orgId, t.periodStart, t.periodEnd),
}));
export type TimesheetBatch = typeof timesheetBatches.$inferSelect;

// Returning time is a conversation, not a verdict (Resources, Phase A
// 2026-11-02). Rejecting an entry opens one of these: the approver's reason,
// then the person's acknowledgement and their reply, which the approver reads
// back on their own queue. `time_entries.rejected_reason` still carries the
// latest reason for the grid; this table is the thread and the history, so a
// resubmit-and-reject cycle does not erase what was said the first time.
export const timesheetReturns = pgTable("timesheet_returns", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  timeEntryId:    uuid("time_entry_id").notNull().references(() => timeEntries.id, { onDelete: "cascade" }),
  // Denormalised from the entry so "my open returns" is one indexed read, and
  // kept because it is who the return is ABOUT, not who happens to own the row.
  resourceId:     uuid("resource_id").notNull().references(() => resources.id, { onDelete: "cascade" }),
  returnedBy:     uuid("returned_by").references(() => users.id, { onDelete: "set null" }),
  reason:         text("reason").notNull(),
  acknowledgedAt: timestamp("acknowledged_at"),
  response:       text("response"),
  respondedAt:    timestamp("responded_at"),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  orgResourceIdx: index("timesheet_returns_org_resource_idx").on(t.orgId, t.resourceId, t.acknowledgedAt),
  entryIdx:       index("timesheet_returns_entry_idx").on(t.timeEntryId),
}));
export type TimesheetReturn = typeof timesheetReturns.$inferSelect;

// Hours over plan (Resources, Phase D 2026-11-02). One enquiry per person,
// booking and MONTH, opened at most once — the unique index is what makes the
// nightly assessor safe to re-run rather than something that must be tracked.
//
// `assignable_type`/`assignable_id` are the same no-FK polymorphic pair as
// time_entries and resource_assignments, for the same reason.
//
// A month is assessed only once it has ENDED and settled; the figures are
// frozen onto the row at that point, so later edits to a closed month cannot
// silently restate an enquiry somebody has already answered.
export const hoursVarianceEnquiries = pgTable("hours_variance_enquiries", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  resourceId:     uuid("resource_id").notNull().references((): any => resources.id, { onDelete: "cascade" }),
  assignableType: varchar("assignable_type", { length: 24 }).notNull(),
  assignableId:   uuid("assignable_id").notNull(),
  month:          varchar("month", { length: 7 }).notNull(),           // YYYY-MM
  kind:           varchar("kind", { length: 16 }).notNull(),           // over_plan | unplanned
  plannedHours:   numeric("planned_hours", { precision: 10, scale: 2 }).notNull().default("0"),
  actualHours:    numeric("actual_hours", { precision: 10, scale: 2 }).notNull().default("0"),
  // Who should answer: the project's lead where there is one, else the
  // person's line manager. Null when neither exists — reported, not guessed.
  assignedTo:     uuid("assigned_to").references((): any => resources.id, { onDelete: "set null" }),
  status:         varchar("status", { length: 16 }).notNull().default("open"), // open | answered | closed
  response:       text("response"),
  respondedBy:    uuid("responded_by").references(() => users.id, { onDelete: "set null" }),
  respondedAt:    timestamp("responded_at"),
  closedBy:       uuid("closed_by").references(() => users.id, { onDelete: "set null" }),
  closedAt:       timestamp("closed_at"),
  escalatedAt:    timestamp("escalated_at"),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  onceUnique: uniqueIndex("hours_variance_once_unique").on(t.orgId, t.resourceId, t.assignableType, t.assignableId, t.month),
  orgStatus:  index("hours_variance_org_status_idx").on(t.orgId, t.status, t.month),
  orgAssigned: index("hours_variance_org_assigned_idx").on(t.orgId, t.assignedTo, t.status),
}));
export type HoursVarianceEnquiry = typeof hoursVarianceEnquiries.$inferSelect;

export type CrmFieldValue = typeof crmFieldValues.$inferSelect;

// ── Budgets (2026-11-01) ─────────────────────────────────────────────────────
// One budget = a named plan for a fiscal year. Lines are per account per month
// (month 1..12 of the budget's own year, calendar months — the report maps them
// onto the org's fiscal year). Amounts are in home currency, natural sign:
// income positive, expense positive (the report compares like with like).
export const budgets = pgTable("budgets", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  name:      varchar("name", { length: 120 }).notNull(),
  year:      integer("year").notNull(),
  status:    varchar("status", { length: 16 }).notNull().default("active"), // active | archived
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ orgYearIdx: index("budgets_org_year_idx").on(t.orgId, t.year) }));

export const budgetLines = pgTable("budget_lines", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  budgetId:  uuid("budget_id").notNull().references(() => budgets.id, { onDelete: "cascade" }),
  accountId: uuid("account_id").notNull().references(() => accounts.id, { onDelete: "cascade" }),
  month:     integer("month").notNull(), // 1..12 calendar month of budgets.year
  amount:    numeric("amount", { precision: 14, scale: 2 }).notNull().default("0"),
}, (t) => ({
  budgetIdx: index("budget_lines_budget_idx").on(t.budgetId),
  uniq:      uniqueIndex("budget_lines_budget_account_month_uq").on(t.budgetId, t.accountId, t.month),
}));

// ── Fixed assets (2026-11-01) ────────────────────────────────────────────────
// Straight-line only. Each depreciation run posts ONE journal entry per asset
// month (Dr expense / Cr accumulated depreciation) and records it in
// fixed_asset_depreciation so a month is never depreciated twice.
export const fixedAssets = pgTable("fixed_assets", {
  id:                      uuid("id").defaultRandom().primaryKey(),
  orgId:                   uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  code:                    varchar("code", { length: 32 }),
  name:                    varchar("name", { length: 160 }).notNull(),
  purchaseDate:            varchar("purchase_date", { length: 16 }).notNull(), // YYYY-MM-DD
  cost:                    numeric("cost", { precision: 14, scale: 2 }).notNull(),
  salvageValue:            numeric("salvage_value", { precision: 14, scale: 2 }).notNull().default("0"),
  usefulLifeMonths:        integer("useful_life_months").notNull(),
  assetAccountId:          uuid("asset_account_id").notNull().references(() => accounts.id),
  accumDepAccountId:       uuid("accum_dep_account_id").notNull().references(() => accounts.id),
  depreciationExpenseAccountId: uuid("depreciation_expense_account_id").notNull().references(() => accounts.id),
  status:                  varchar("status", { length: 16 }).notNull().default("active"), // active | disposed
  disposedDate:            varchar("disposed_date", { length: 16 }),
  notes:                   text("notes"),
  createdAt:               timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ orgStatusIdx: index("fixed_assets_org_status_idx").on(t.orgId, t.status) }));

export const fixedAssetDepreciation = pgTable("fixed_asset_depreciation", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  assetId:        uuid("asset_id").notNull().references(() => fixedAssets.id, { onDelete: "cascade" }),
  period:         varchar("period", { length: 7 }).notNull(), // YYYY-MM
  amount:         numeric("amount", { precision: 14, scale: 2 }).notNull(),
  journalEntryId: uuid("journal_entry_id"),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ uniq: uniqueIndex("fixed_asset_dep_asset_period_uq").on(t.assetId, t.period) }));

// =========================================================================
// MCP SERVER — OAuth clients, authorization codes, issued tokens (0125)
// =========================================================================
// A user connects their own AI client (Claude, ChatGPT, …) to the app over MCP.
// Tokens are OPAQUE and stored only as SHA-256 hashes, so a database read cannot
// replay one, and — unlike the mobile JWTs — each can be revoked individually.
export const mcpClients = pgTable("mcp_clients", {
  id:           uuid("id").defaultRandom().primaryKey(),
  clientId:     varchar("client_id", { length: 64 }).notNull().unique(),
  clientName:   varchar("client_name", { length: 200 }).notNull(),
  redirectUris: jsonb("redirect_uris").notNull().default([]),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
});

export const mcpAuthCodes = pgTable("mcp_auth_codes", {
  id:            uuid("id").defaultRandom().primaryKey(),
  codeHash:      varchar("code_hash", { length: 64 }).notNull().unique(),
  clientId:      varchar("client_id", { length: 64 }).notNull(),
  userId:        uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  orgId:         uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  scopes:        text("scopes").notNull(),
  codeChallenge: varchar("code_challenge", { length: 128 }).notNull(),
  redirectUri:   text("redirect_uri").notNull(),
  expiresAt:     timestamp("expires_at").notNull(),
  usedAt:        timestamp("used_at"),
  createdAt:     timestamp("created_at").notNull().defaultNow(),
});

export const mcpTokens = pgTable("mcp_tokens", {
  id:               uuid("id").defaultRandom().primaryKey(),
  clientId:         varchar("client_id", { length: 64 }).notNull(),
  userId:           uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  orgId:            uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  scopes:           text("scopes").notNull(),
  accessHash:       varchar("access_hash", { length: 64 }).notNull().unique(),
  refreshHash:      varchar("refresh_hash", { length: 64 }).notNull().unique(),
  accessExpiresAt:  timestamp("access_expires_at").notNull(),
  refreshExpiresAt: timestamp("refresh_expires_at").notNull(),
  revokedAt:        timestamp("revoked_at"),
  lastUsedAt:       timestamp("last_used_at"),
  createdAt:        timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ byUser: index("mcp_tokens_user_idx").on(t.userId) }));

// =========================================================================
// PAX CONSOLE — in-app chat where each user connects their OWN model (0128)
// =========================================================================
// One model + key per USER (not per org): the cost and the key are the user's.
// The key is encrypted with lib/crypto.ts and is never returned to a browser;
// only its last four characters are kept in the clear, to show which key is saved.
export const userAiModels = pgTable("user_ai_models", {
  id:        uuid("id").defaultRandom().primaryKey(),
  userId:    uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  provider:  varchar("provider", { length: 40 }).notNull(),
  model:     varchar("model", { length: 160 }).notNull(),
  baseUrl:   text("base_url"),
  apiKeyEnc: text("api_key_enc").notNull(),
  keyLast4:  varchar("key_last4", { length: 8 }).notNull(),
  /** "full" may be offered write tools (a later phase); "read" never. */
  tier:      varchar("tier", { length: 8 }).notNull().default("read"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ byUser: uniqueIndex("user_ai_models_user_idx").on(t.userId) }));

export const paxConversations = pgTable("pax_conversations", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId:    uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  title:     varchar("title", { length: 200 }).notNull().default("New chat"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({ byOwner: index("pax_conversations_owner_idx").on(t.userId, t.orgId, t.updatedAt) }));

export const paxMessages = pgTable("pax_messages", {
  id:             uuid("id").defaultRandom().primaryKey(),
  conversationId: uuid("conversation_id").notNull().references(() => paxConversations.id, { onDelete: "cascade" }),
  role:           varchar("role", { length: 12 }).notNull(),
  /** The OpenAI-format message object, stored whole so a conversation replays exactly. */
  message:        jsonb("message").notNull(),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ byConversation: index("pax_messages_conversation_idx").on(t.conversationId, t.createdAt) }));

// A change the model PROPOSED. The model never runs it: the server runs this stored
// request, as the user, only after the user presses Apply (0129).
export const paxPendingActions = pgTable("pax_pending_actions", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId:         uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  conversationId: uuid("conversation_id").notNull().references(() => paxConversations.id, { onDelete: "cascade" }),
  method:         varchar("method", { length: 8 }).notNull(),
  path:           text("path").notNull(),
  query:          jsonb("query"),
  body:           jsonb("body"),
  /** What the model said it would do, shown on the card. The request itself is what runs. */
  summary:        text("summary").notNull(),
  /** pending | applied | rejected | expired | failed */
  status:         varchar("status", { length: 10 }).notNull().default("pending"),
  result:         text("result"),
  createdAt:      timestamp("created_at").notNull().defaultNow(),
  expiresAt:      timestamp("expires_at").notNull(),
  decidedAt:      timestamp("decided_at"),
}, (t) => ({ byConversation: index("pax_pending_actions_conversation_idx").on(t.conversationId, t.createdAt) }));

// What an organisation's admin allows (0129). No row = the defaults: every provider, custom
// endpoints allowed, the console may not propose changes.
export const paxOrgSettings = pgTable("pax_org_settings", {
  orgId:                uuid("org_id").primaryKey().references(() => organisations.id, { onDelete: "cascade" }),
  /** null = every provider; otherwise the provider ids that may be used. */
  allowedProviders:     jsonb("allowed_providers"),
  allowCustomEndpoints: boolean("allow_custom_endpoints").notNull().default(true),
  writesEnabled:        boolean("writes_enabled").notNull().default(true),
  /** Under writesEnabled: may a proposal send email? */
  emailEnabled:         boolean("email_enabled").notNull().default(true),
  /** Under writesEnabled: may a proposal change QuickBooks (admins only)? */
  qboWritesEnabled:     boolean("qbo_writes_enabled").notNull().default(true),
  consentText:          text("consent_text"),
  updatedAt:            timestamp("updated_at").notNull().defaultNow(),
  updatedBy:            uuid("updated_by"),
});

export const paxConsents = pgTable("pax_consents", {
  userId:     uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  acceptedAt: timestamp("accepted_at").notNull().defaultNow(),
}, (t) => ({ pk: primaryKey({ columns: [t.userId, t.orgId] }) }));

// Notifications and announcements (2026-11-06, migration 0132). Generic across
// organisations: events name a person (the recipient's LOGIN), never a role.
// Idempotent by (user, kind, source) so a retried producer never notifies twice.
// "Needs your attention" counts are derived live, never stored here.
export const notifications = pgTable("notifications", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId:     uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind:       varchar("kind", { length: 32 }).notNull(),   // see lib/notifications/rules.ts NOTIFICATION_KINDS
  title:      varchar("title", { length: 200 }).notNull(),
  body:       text("body"),
  href:       varchar("href", { length: 300 }),             // an in-app path; the portal maps it (portalHref)
  sourceType: varchar("source_type", { length: 32 }),
  sourceId:   uuid("source_id"),
  readAt:     timestamp("read_at"),
  createdAt:  timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  userIdx:    index("notifications_user_idx").on(t.orgId, t.userId, t.createdAt),
  onceUnique: uniqueIndex("notifications_once_unique").on(t.userId, t.kind, t.sourceId).where(sql`${t.sourceId} IS NOT NULL`),
}));
export type Notification = typeof notifications.$inferSelect;

// Company news an org admin posts to everyone in the organisation.
export const announcements = pgTable("announcements", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  title:       varchar("title", { length: 200 }).notNull(),
  body:        text("body").notNull(),
  pinned:      boolean("pinned").notNull().default(false),
  publishedAt: timestamp("published_at").notNull().defaultNow(),
  expiresAt:   timestamp("expires_at"),
  createdBy:   uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
  updatedAt:   timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  orgIdx: index("announcements_org_idx").on(t.orgId, t.publishedAt),
}));
export type Announcement = typeof announcements.$inferSelect;

/** A person's named choice of period / columns / compare-to for one report. Settings only, never figures. */
export const reportViews = pgTable("report_views", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId:    uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  reportKey: varchar("report_key", { length: 64 }).notNull(),
  name:      varchar("name", { length: 80 }).notNull(),
  params:    jsonb("params").notNull().default({}),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  byUser: index("report_views_user_idx").on(t.orgId, t.userId, t.reportKey),
}));
export type ReportView = typeof reportViews.$inferSelect;

// PAX Console saved reports (Stage 2, "just me"): a RECIPE, never figures. `definition` is the strict
// analyze lookup plus its date mode; it is re-validated against the live schema on every run. Every query
// is scoped by org AND owner. The unique-name index is on lower(title) and lives in the SQL migration only.
export const paxSavedReports = pgTable("pax_saved_reports", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  ownerUserId: uuid("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  title:       varchar("title", { length: 80 }).notNull(),
  definition:  jsonb("definition").notNull(),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
  updatedAt:   timestamp("updated_at").notNull().defaultNow(),
  lastRunAt:   timestamp("last_run_at"),
  // 0199: sent to its owner by email. Null hour = not sent. Days are 1 (Monday) to 7, or one day of the month (1 to 28).
  sendDays:     integer("send_days").array(),
  sendMonthDay: integer("send_month_day"),
  sendHour:     integer("send_hour"),
  sendTimeZone: varchar("send_time_zone", { length: 64 }),
  lastSentOn:   date("last_sent_on"),
  sendNote:     varchar("send_note", { length: 255 }),   // why the last one was not sent
}, (t) => ({
  byOwner: index("pax_saved_reports_owner_idx").on(t.orgId, t.ownerUserId),
  toSend:  index("pax_saved_reports_send_idx").on(t.orgId).where(sql`${t.sendHour} IS NOT NULL`),
}));
export type PaxSavedReport = typeof paxSavedReports.$inferSelect;

export const announcementReads = pgTable("announcement_reads", {
  id:             uuid("id").defaultRandom().primaryKey(),
  announcementId: uuid("announcement_id").notNull().references(() => announcements.id, { onDelete: "cascade" }),
  userId:         uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  readAt:         timestamp("read_at").notNull().defaultNow(),
}, (t) => ({
  once: uniqueIndex("announcement_reads_unique").on(t.announcementId, t.userId),
}));

// =========================================================================
// DATA POINTS MAPPING (migration 0155)
// Where a company keeps Rep / Region in its own books (QuickBooks Class, Location or a
// sales-form custom field) and how each value there matches a Ledger rep or region.
// Rules: lib/data-points/rules.ts. Mapping never creates or changes a rep or region.
// =========================================================================
export const dataPointMappings = pgTable("data_point_mappings", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  dataPoint:   varchar("data_point", { length: 16 }).notNull(),          // 'rep' | 'region'
  sourceKind:  varchar("source_kind", { length: 24 }).notNull(),         // qbo_class | qbo_location | qbo_custom_field
  sourceRef:   varchar("source_ref", { length: 64 }),                    // custom field definition id
  sourceLabel: varchar("source_label", { length: 255 }),                 // what the admin saw, e.g. "Custom field: Sales Rep"
  lineRule:    varchar("line_rule", { length: 12 }).notNull().default("largest"), // largest | first | flag
  mode:        varchar("mode", { length: 16 }).notNull().default("fill_blanks"),  // fill_blanks | overwrite
  updatedBy:   uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:   timestamp("created_at").notNull().defaultNow(),
  updatedAt:   timestamp("updated_at").notNull().defaultNow(),
}, (t) => ({
  onePerPoint: uniqueIndex("data_point_mappings_org_point_unique").on(t.orgId, t.dataPoint),
}));

export const dataPointValueMaps = pgTable("data_point_value_maps", {
  id:          uuid("id").defaultRandom().primaryKey(),
  orgId:       uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  dataPoint:   varchar("data_point", { length: 16 }).notNull(),
  sourceValue: varchar("source_value", { length: 255 }).notNull(),       // as written in the books
  valueKey:    varchar("value_key", { length: 255 }).notNull(),          // normName(sourceValue): letters and digits, lower case
  targetId:    uuid("target_id"),                                        // reps.id or regions.id by data_point; no FK, it is polymorphic
  skipped:     boolean("skipped").notNull().default(false),              // admin said: leave these unassigned
  createdAt:   timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  oneValue: uniqueIndex("data_point_value_maps_unique").on(t.orgId, t.dataPoint, t.valueKey),
}));

export const dataPointSettings = pgTable("data_point_settings", {
  orgId:          uuid("org_id").primaryKey().references(() => organisations.id, { onDelete: "cascade" }),
  backfillStatus: varchar("backfill_status", { length: 12 }).notNull().default("idle"), // idle | running | done | error
  backfillCursor: integer("backfill_cursor").notNull().default(0),
  backfillDone:   integer("backfill_done").notNull().default(0),
  backfillError:  text("backfill_error"),
  lastResolvedAt: timestamp("last_resolved_at"),
  lastSummary:    jsonb("last_summary"),
  updatedAt:      timestamp("updated_at").notNull().defaultNow(),
});

/** 0173: values an organisation added to the customer-material drop-downs. Uniqueness (ignoring capitals) is in the migration. */
export const materialListValues = pgTable("material_list_values", {
  id:        uuid("id").defaultRandom().primaryKey(),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  list:      varchar("list", { length: 16 }).notNull(),
  value:     varchar("value", { length: 40 }).notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

// Testing reports (0181): a frozen result per dye lot; a re-test is the next revision.
export const testReports = pgTable("test_reports", {
  id:               uuid("id").defaultRandom().primaryKey(),
  orgId:            uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  dyeLotId:         uuid("dye_lot_id").notNull().references(() => dyeLots.id, { onDelete: "cascade" }),
  partyId:          uuid("party_id").notNull(),
  reportNo:         varchar("report_no", { length: 32 }).notNull(),
  revision:         integer("revision").notNull(),
  result:           varchar("result", { length: 4 }).notNull(),
  computedResult:   varchar("computed_result", { length: 4 }).notNull(),
  concessionReason: varchar("concession_reason", { length: 255 }),
  testedBy:         varchar("tested_by", { length: 128 }),
  testDate:         date("test_date").notNull(),
  note:             varchar("note", { length: 255 }),
  header:           jsonb("header").notNull(),
  lines:            jsonb("lines").notNull(),
  limits:           jsonb("limits").notNull(),
  createdBy:        uuid("created_by"),
  createdAt:        timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  test_reports_revision: uniqueIndex("test_reports_revision").on(t.orgId, t.dyeLotId, t.revision),
}));

// Limits a report is judged against (0181): party_id null = the organisation. One row per scope (SQL-only unique index).
export const testLimits = pgTable("test_limits", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyId:        uuid("party_id"),
  limits:         jsonb("limits").notNull().default({}),
  reportRequired: boolean("report_required").notNull().default(false),
});

/** 0196: a customer's private page (lib/dyeing/customer-window-server.ts). One link per customer, looked up by its hash. */
export const customerWindows = pgTable("customer_windows", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyId:      uuid("party_id").notNull(),
  tokenHash:    varchar("token_hash", { length: 64 }).notNull(),
  tokenEnc:     text("token_enc").notNull(),               // encrypted, so our own staff can copy the link again
  expiresAt:    timestamp("expires_at").notNull(),
  lastOpenedAt: timestamp("last_opened_at"),
  createdBy:    uuid("created_by"),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  tokenUnique: uniqueIndex("customer_windows_token_unique").on(t.tokenHash),
  partyUnique: uniqueIndex("customer_windows_party_unique").on(t.orgId, t.partyId),
}));

/** 0196: what the customer said about a lab dip on that page. It changes nothing until the lab records it on the dip. */
export const labDipReplies = pgTable("lab_dip_replies", {
  dipId:     uuid("dip_id").primaryKey().references(() => labDips.id, { onDelete: "cascade" }),
  orgId:     uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  sampleId:  uuid("sample_id").notNull().references(() => dyeSamples.id, { onDelete: "cascade" }),
  decision:  varchar("decision", { length: 12 }).notNull(),
  reason:    varchar("reason", { length: 20 }),
  saidBy:    varchar("said_by", { length: 80 }).notNull(),
  note:      varchar("note", { length: 500 }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ sampleIdx: index("lab_dip_replies_sample_idx").on(t.orgId, t.sampleId) }));

/** 0200: messages with a dyeing customer, one conversation per order (lib/dyeing/customer-messages-server.ts). Read by the customer: never a private note. */
export const customerMessages = pgTable("customer_messages", {
  id:           uuid("id").defaultRandom().primaryKey(),
  orgId:        uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  partyId:      uuid("party_id").notNull().references(() => parties.id, { onDelete: "cascade" }),
  orderId:      uuid("order_id").references(() => dyeOrders.id, { onDelete: "set null" }),   // null: about anything else
  fromCustomer: boolean("from_customer").notNull(),
  author:       varchar("author", { length: 80 }).notNull(),
  userId:       uuid("user_id").references(() => users.id, { onDelete: "set null" }),
  aboutColour:  boolean("about_colour").notNull().default(false),
  body:         varchar("body", { length: 2000 }).notNull(),
  answeredAt:   timestamp("answered_at"),                   // on a customer's message: somebody dealt with it
  answeredBy:   uuid("answered_by").references(() => users.id, { onDelete: "set null" }),
  createdAt:    timestamp("created_at").notNull().defaultNow(),
}, (t) => ({
  partyIdx: index("customer_messages_party_idx").on(t.orgId, t.partyId, t.createdAt),
  openIdx:  index("customer_messages_open_idx").on(t.orgId).where(sql`${t.fromCustomer} and ${t.answeredAt} is null`),
}));

/** 0197: people who asked for the morning message about dates at risk (lib/dyeing/late-server.ts). */
export const morningMessages = pgTable("morning_messages", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId:     uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  hour:       integer("hour").notNull(),
  timeZone:   varchar("time_zone", { length: 64 }).notNull(),
  lastSentOn: date("last_sent_on"),
  createdAt:  timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ oneEach: uniqueIndex("morning_messages_unique").on(t.orgId, t.userId) }));

/** 0199: what each person asked to be told about. `told` keeps which problems they already know of, never a figure. */
export const paxAlerts = pgTable("pax_alerts", {
  id:         uuid("id").defaultRandom().primaryKey(),
  orgId:      uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId:     uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind:       varchar("kind", { length: 24 }).notNull(),         // lib/pax/messages.ts ALERTS
  threshold:  numeric("threshold", { precision: 8, scale: 2 }),
  timeZone:   varchar("time_zone", { length: 64 }).notNull(),
  told:       jsonb("told").notNull().default({}),
  rev:        integer("rev").notNull().default(0),               // claimed before sending, so two runs at once send one message
  lastSentAt: timestamp("last_sent_at"),
  note:       varchar("note", { length: 255 }),                  // why it could not be checked
  createdAt:  timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ oneEach: uniqueIndex("pax_alerts_unique").on(t.orgId, t.userId, t.kind) }));

/** 0198: what people said about an answer. The question and answer are kept only when somebody presses the button. */
export const paxFeedback = pgTable("pax_feedback", {
  id:             uuid("id").defaultRandom().primaryKey(),
  orgId:          uuid("org_id").notNull().references(() => organisations.id, { onDelete: "cascade" }),
  userId:         uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  conversationId: uuid("conversation_id").references(() => paxConversations.id, { onDelete: "set null" }),
  verdict:        varchar("verdict", { length: 8 }).notNull(),   // right | wrong
  note:           varchar("note", { length: 1000 }),
  question:       text("question").notNull(),
  answer:         text("answer").notNull(),
  requests:       jsonb("requests"),                             // the reports behind it: requests, never figures
  createdAt:      timestamp("created_at").notNull().defaultNow(),
}, (t) => ({ byOrg: index("pax_feedback_org_idx").on(t.orgId, t.createdAt) }));
