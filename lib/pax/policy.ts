// The rules an organisation's admin sets for PAX Console, and the rules a PROPOSED
// change must pass. Pure: no db, no network, so every rule here is provable in a test.
//
// A model never changes anything. It may PROPOSE a change; the proposal is stored and
// shown as a card; only the user's click runs it, on the server, as that user.

import { authorizeCall, isAccountingSystemWrite, isSensitiveRoute, largestArray, MAX_ACCOUNTING_SYSTEM_ROWS, refusedEntity } from "@/lib/mcp/policy";
import { classifyQboRequest } from "@/lib/qbo/passthrough";

export interface OrgPolicy {
  /** null = every provider. */
  allowedProviders: string[] | null;
  allowCustomEndpoints: boolean;
  /** May a model propose changes at all? Off until an admin turns it on. */
  writesEnabled: boolean;
  /** Within that: may a proposal send email to a customer or supplier? */
  emailEnabled: boolean;
  /** Within that: may a proposal change QuickBooks (admins only; the QuickBooks route enforces that too)? */
  qboWritesEnabled: boolean;
  consentText: string | null;
}

export const DEFAULT_POLICY: OrgPolicy = {
  allowedProviders: null, allowCustomEndpoints: true, writesEnabled: true, emailEnabled: true, qboWritesEnabled: true, consentText: null,
};

/** Shown when an admin has not written their own. */
export const DEFAULT_CONSENT =
  "PAX Console sends what it reads from your organisation's records (invoices, customers, dye house batches, amounts) to an AI provider, so the model can answer. " +
  "Unless you connect your own model, that is the built-in model, which Fireworks runs on Prime Accountax's account; if you connect your own, it is the provider you chose. " +
  "The provider handles it under its own terms. Only use a provider your organisation is comfortable sharing this data with.";

/** Who may change the organisation's PAX Console rules, and who is offered the live QuickBooks read. */
export const isOrgAdminRole = (role: string | null | undefined): boolean =>
  role === "company_admin" || role === "super_admin" || role === "platform_admin";

/** The QuickBooks route allows exactly these two, so the tool is offered to exactly these two. */
export const isQboAdminRole = (role: string | null | undefined): boolean => role === "company_admin" || role === "super_admin";

/** How long a proposal stays applicable. A stale one must not be applied by a late click. */
export const PROPOSAL_TTL_MS = 30 * 60_000;
export const MAX_PROPOSAL_CHARS = 20_000;
export const MAX_SUMMARY_CHARS = 300;

export function normalisePolicy(row: Partial<{ allowedProviders: unknown; allowCustomEndpoints: boolean; writesEnabled: boolean; emailEnabled: boolean; qboWritesEnabled: boolean; consentText: string | null }> | null | undefined): OrgPolicy {
  if (!row) return { ...DEFAULT_POLICY };
  const list = Array.isArray(row.allowedProviders) ? row.allowedProviders.filter((x): x is string => typeof x === "string") : null;
  return {
    allowedProviders: list,
    allowCustomEndpoints: row.allowCustomEndpoints !== false,
    writesEnabled: row.writesEnabled !== false,
    // A row from before these two existed carries undefined: the default (on, under the master switch).
    emailEnabled: row.emailEnabled !== false,
    qboWritesEnabled: row.qboWritesEnabled !== false,
    consentText: row.consentText?.trim() ? row.consentText.trim() : null,
  };
}

/** null = allowed. `isCustom` is true when the user supplied the address (a provider's own address is ours). */
export function providerRefusal(policy: OrgPolicy, providerId: string, isCustom: boolean): string | null {
  if (policy.allowedProviders && !policy.allowedProviders.includes(providerId)) {
    return "Your organisation's admin has not allowed that provider. Choose one from the allowed list, or ask an admin.";
  }
  if (isCustom && !policy.allowCustomEndpoints) {
    return "Your organisation's admin does not allow custom endpoints. Choose a provider with a built-in address.";
  }
  return null;
}

/**
 * May this conversation be offered the change tool? All three must hold: the admin turned
 * proposals on here, the organisation's AI write switch is on, and the user's model is one
 * we trust with it (small, reasoning and untested models stay read-only).
 */
export function canPropose(a: { policy: OrgPolicy; aiWritesEnabled: boolean; tier: "read" | "full" }): boolean {
  return readOnlyReason(a) === null;
}

/** Why a conversation is read-only (the first condition that fails), or null when it may propose. */
export type ReadOnlyReason = "org_switch" | "ai_writes_off" | "model";
export function readOnlyReason(a: { policy: OrgPolicy; aiWritesEnabled: boolean; tier: "read" | "full" }): ReadOnlyReason | null {
  if (!a.policy.writesEnabled) return "org_switch";
  if (!a.aiWritesEnabled) return "ai_writes_off";
  if (a.tier !== "full") return "model";
  return null;
}

/**
 * What a proposal touches, for the card, the audit row and the organisation's switches:
 * an ordinary change to the app's records, one that SENDS a message to someone outside,
 * or one that changes QuickBooks (directly, or through Data Studio / a push).
 */
export type ProposalKind = "app" | "email" | "qbo";

export interface Proposal {
  method: "POST" | "PUT" | "PATCH";
  path: string;
  query?: Record<string, unknown>;
  body?: unknown;
  summary: string;
  kind: ProposalKind;
  /** True when it emails someone (an app send, or QuickBooks' own <entity>/<id>/send). */
  sends: boolean;
}

/** The QuickBooks API route. Reached by a proposal only through the qbo_api tool, never api_write. */
export const QBO_API_PATH = "/api/qbo/api";

/** Most records one proposal may name. A bigger job is done in the app, where a person reviews it row by row. */
export const MAX_PROPOSAL_ROWS = MAX_ACCOUNTING_SYSTEM_ROWS;

/** A path segment that names removing, undoing or detaching records: bulk-delete, void, purge, merge, reset, disconnect, revoke … */
export const DESTRUCTIVE_SEGMENT = /(^|[-_])(delete|deletes|remove|removes|void|purge|undo|merge|reset|wipe|disconnect|revoke|destroy|erase|clear|cancel)([-_]|$)/i;

/**
 * Routes that are not business records but the rules the business runs by: settings, users and
 * roles, approval thresholds, period close, posting-group mapping, email templates and stages.
 * Changing one changes how every later document behaves (or lets one skip an approval), which is
 * the workflow a person must own. A model may still propose the WORK those rules govern: creating
 * a bill that then needs approval, an approver approving it, a payment, an email.
 */
export const NOT_PROPOSABLE: readonly { pattern: RegExp; why: string }[] = [
  { pattern: /^\/api\/org(\/|$)/i, why: "organisation settings, users and roles" },
  { pattern: /(^|\/)[a-z-]*settings(\/|$)/i, why: "settings" },
  { pattern: /(^|\/)approval-thresholds(\/|$)/i, why: "approval thresholds decide what needs approving" },
  { pattern: /^\/api\/period-close(\/|$)/i, why: "closing or reopening a period decides what may be posted" },
  { pattern: /^\/api\/accounting\/posting-groups(\/|$)/i, why: "posting groups decide which accounts every stock document posts to" },
  { pattern: /^\/api\/accounts\/seed$/i, why: "it rebuilds the chart of accounts" },
  { pattern: /(^|\/)(email-templates|stages)(\/|$)/i, why: "templates and stages are organisation set-up" },
  { pattern: /(^|\/)blob-token$/i, why: "file uploads happen in the browser" },
  { pattern: /^\/api\/chat(\/|$)/i, why: "it is the older in-app assistant" },
  { pattern: /^\/api\/resources\/[^/]+\/login$/i, why: "giving or removing a login" },
  { pattern: /^\/api\/numbering(\/|$)/i, why: "document number series are organisation set-up (setting one back re-uses numbers)" },
  { pattern: /^\/api\/(regions|countries)(\/|$)/i, why: "regions and countries are organisation set-up" },
  { pattern: /^\/api\/((qbo|xero|sage)\/)?sync(\/|$)/i, why: "a sync is started from Settings → Integrations, where its progress shows" },
];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

type Checked = { ok: true; proposal: Proposal } | { ok: false; reason: string };

function common(args: Record<string, unknown>): { ok: true; summary: string } | { ok: false; reason: string } {
  const summary = typeof args.summary === "string" ? args.summary.trim() : "";
  if (!summary) return { ok: false, reason: "summary is required: one plain sentence saying what will change, for the user to read before applying." };
  if (summary.length > MAX_SUMMARY_CHARS) return { ok: false, reason: `summary must be at most ${MAX_SUMMARY_CHARS} characters.` };
  if (args.query !== undefined && !isRecord(args.query)) return { ok: false, reason: "query must be an object." };
  if (args.body !== undefined && !isRecord(args.body) && !Array.isArray(args.body)) return { ok: false, reason: "body must be a JSON object or array." };
  if (JSON.stringify([args.query ?? null, args.body ?? null]).length > MAX_PROPOSAL_CHARS) return { ok: false, reason: "that request is too large to propose." };
  if (largestArray(args.body) > MAX_PROPOSAL_ROWS) return { ok: false, reason: `one proposal may name at most ${MAX_PROPOSAL_ROWS} records. Split it, or tell the user to use the bulk screen.` };
  return { ok: true, summary };
}

/**
 * A change to QuickBooks itself. `body` is the qbo_api request ({ method, path, query?, body? }).
 * Classified by the same code the QuickBooks route uses, so the two cannot disagree about what a
 * request does. Deletes and voids, money movement (QuickBooks Payments charges and refunds), file
 * uploads and employee records are refused; a plain read has nothing to propose.
 */
export function checkQboProposal(args: Record<string, unknown>): Checked {
  const c0 = common(args);
  if (c0.ok === false) return c0;
  const raw = isRecord(args.body) ? args.body : null;
  if (!raw) return { ok: false, reason: "a QuickBooks change needs the QuickBooks request: { method, path, query?, body? }." };
  // The apply step sets the idempotency key (the proposal's id), so a retry can never create twice.
  const { idempotencyKey: _k, preview: _p, withCount: _w, ...req } = raw;
  const c = classifyQboRequest(req);
  if (c.ok === false) return { ok: false, reason: c.error };
  if (c.kind === "read") return { ok: false, reason: "that is a read: call qbo_api with method GET instead of proposing it." };
  if (c.kind === "delete") return { ok: false, reason: "deleting or voiding in QuickBooks is not available in PAX Console. Tell the user to do it in QuickBooks." };
  if (c.movesMoney) return { ok: false, reason: "charging a card, an eCheck or a refund moves money and is not available in PAX Console. Tell the user to do it in QuickBooks Payments." };
  if (c.file) return { ok: false, reason: "files cannot be passed through a conversation. Tell the user to attach it in QuickBooks." };
  if (c.entities.some((e) => e.toLowerCase() === "employee")) return { ok: false, reason: "employee records hold personal identifiers and are not available here." };
  return {
    ok: true,
    proposal: { method: "POST", path: QBO_API_PATH, body: req, summary: c0.summary, kind: "qbo", sends: c.sends },
  };
}

/**
 * Validate a change a model proposed to the app. Deny-by-default was right while the console could
 * only do collections follow-up; it can now propose any change the user's own role allows, so the
 * walls are the ones that are not about the user's permissions at all:
 *   - the AI-connection route rules (credentials, logins, billing, admin, integration hand-shakes),
 *   - nothing that deletes, voids or undoes, by method or by name (a POST to bulk-delete is a delete),
 *   - nothing that changes the rules the business runs by (NOT_PROPOSABLE),
 *   - at most MAX_PROPOSAL_ROWS records at once.
 * Whatever passes still runs only when the person presses Apply, as that person, so the app's own
 * role checks, approval thresholds and posting rules decide whether it succeeds.
 */
export function checkProposal(args: Record<string, unknown>): Checked {
  const method = String(args.method ?? "").toUpperCase();
  if (method === "DELETE") return { ok: false, reason: "deleting is not available in PAX Console. Tell the user which screen deletes it." };
  if (method !== "POST" && method !== "PUT" && method !== "PATCH") return { ok: false, reason: "method must be POST, PUT or PATCH." };
  if (typeof args.path === "string" && args.path.replace(/\/+$/, "").toLowerCase() === QBO_API_PATH) {
    return { ok: false, reason: "QuickBooks changes are proposed with the qbo_api tool, not api_write." };
  }

  const d = authorizeCall(["mcp:read", "mcp:write", "mcp:sensitive", "mcp:accounting_system"], method, args.path);
  if (d.ok === false) return { ok: false, reason: d.reason };

  const hit = d.path.split("/").find((seg) => DESTRUCTIVE_SEGMENT.test(seg));
  if (hit) return { ok: false, reason: `"${hit}" removes or undoes records, which is not available in PAX Console. Tell the user which screen does it.` };
  const rule = NOT_PROPOSABLE.find((r) => r.pattern.test(d.path));
  if (rule) return { ok: false, reason: `that route changes ${rule.why}, which a person sets in the app, not PAX Console. Tell the user which screen does it.` };

  const c0 = common(args);
  if (c0.ok === false) return c0;
  const entity = refusedEntity(d.path, args.query, args.body);
  if (entity) return { ok: false, reason: `the "${entity}" records hold personal identifiers and are not available here.` };

  // Settings and logins were refused above, so a sensitive route still standing is one that sends a message.
  const sends = isSensitiveRoute(d.path);
  const kind: ProposalKind = isAccountingSystemWrite(d.path) ? "qbo" : sends ? "email" : "app";
  return {
    ok: true,
    proposal: { method: method as Proposal["method"], path: d.path, query: args.query as Record<string, unknown> | undefined, body: args.body, summary: c0.summary, kind, sends },
  };
}

/**
 * The organisation's switches for a proposal that passed the route rules. null = allowed.
 * Checked when the model proposes (so it hears why at once) and again at Apply (an admin may
 * have changed them since).
 */
export function policyRefusal(p: Pick<Proposal, "kind" | "sends">, a: { policy: OrgPolicy; isQboAdmin: boolean }): string | null {
  if (p.sends && !a.policy.emailEnabled) return "your organisation's admin has not allowed PAX Console to send email. Tell the user to send it from the app.";
  if (p.kind === "qbo") {
    if (!a.isQboAdmin) return "changes to QuickBooks are limited to organisation admins. Tell the user to ask an admin, or to make the change in the app.";
    if (!a.policy.qboWritesEnabled) return "your organisation's admin has not allowed PAX Console to change QuickBooks. Tell the user to make the change in QuickBooks.";
  }
  return null;
}

/** The same rules, re-run at apply time on the STORED request (policy may have changed since). */
export function recheckStored(p: { method: string; path: string; query: unknown; body: unknown; summary: string }): Checked {
  const args = { method: p.method, path: p.path, query: p.query ?? undefined, body: p.body ?? undefined, summary: p.summary };
  return p.path.toLowerCase() === QBO_API_PATH ? checkQboProposal(args) : checkProposal(args);
}
