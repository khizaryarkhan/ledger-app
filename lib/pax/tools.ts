// The tools PAX Console offers a model. They are NOT a second tool set: whoami,
// list_api_routes and api_get are the MCP server's own (lib/mcp/server.ts), run
// through the same `callTool`, so the route deny-list, redaction, paging and —
// above all — the replay of every call under the signed-in user's own role are
// the very same code for both doors.
//
// `analyze` is PAX Console's own read tool: it asks the app for totals computed
// on the server (receivables by stage, payments in a range), because a model
// cannot total thousands of invoices by paging a 500-row list. It is still a call
// to the app under the user's token, so rep scope and role checks apply.
//
// A model never changes anything itself. api_write (and a non-GET qbo_api) only
// PROPOSES: the request is checked here, stored, and shown as a card that runs on
// the user's click. A tool not offered in this conversation is refused here even
// if a model invents it.

import { callTool, formatResult, toolsFor, type McpContext } from "@/lib/mcp/server";
import { MAX_LIMIT, PAYMENT_GROUPS, RECEIVABLE_GROUPS } from "./analysis";
import { redactText } from "@/lib/mcp/policy";
import { checkProposal, checkQboProposal, MAX_PROPOSAL_ROWS, MAX_SUMMARY_CHARS, type Proposal } from "./policy";
import { ASK_TOOL_NAME, askTool, isDyeHouseWork } from "./dyeing/agents";
import { CHANGE_TOOL_NAME, changeTool, isPreparedRoute, type Outcome } from "./dyeing/changes";
import { MESSAGE_TOOL_NAME, messageTool } from "./dyeing/message-tool";
import { runBibleTool } from "./bible";
import { resolvePayment, type OpenDocRecord, type PaymentRequest } from "./payment-resolve";
import { resolveJournal, type AccountRecord, type JournalRequest } from "./journal-resolve";
import { DOCUMENT_TYPES, isSalesType, matchName, resolveDocument, type DocumentRequest, type NamedRecord, type ProjectRecord } from "./document-resolve";

export const PAX_READ_TOOLS = ["whoami", "list_api_routes", "api_get", "analyze", "bible"] as const;
export type PaxToolName = (typeof PAX_READ_TOOLS)[number];

export const isPaxReadTool = (name: unknown): name is PaxToolName =>
  typeof name === "string" && (PAX_READ_TOOLS as readonly string[]).includes(name);

/** More than this reaches a model only as noise, and a small model's context is small. */
export const MAX_TOOL_CHARS = 24_000;

export const ANALYZE_PATH = "/api/pax-console/analyze";

export interface OpenAiTool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

const ANALYZE_TOOL: OpenAiTool = {
  type: "function",
  function: {
    name: "analyze",
    description:
      "Totals and lists computed on the server, so you never have to page through records. " +
      "dataset receivables: open balances as at asOf (default today), grouped by groupBy (stage, escalated_to, escalation_type, customer, project, bucket, currency, disputed). " +
      "Narrow it with filters: stage (array), bucket (array), customer (name contains), currency, escalatedTo (name contains), minDaysPastDue, disputed, type (exactly Invoice or Credit Memo: use type Invoice to count invoices, because credits are listed with them), number (document number contains, e.g. INV-1007). " +
      "Ageing grid (rows x age columns, with totals): receivables with across age and groupBy; bands sets the column edges in days. " +
      "It returns totals per currency, the groups, and the largest items with their document numbers and txnId, the id that /api/invoices/{id}/... routes take. " +
      "To act on an invoice you know by number: analyze receivables with filters.number and withRows, then use that row's txnId. " +
      "Payments carry an unapplied figure: money received that is not yet applied to an invoice. " +
      "dataset payables: open supplier bills as at asOf, grouped by groupBy (supplier, bucket, currency); filters.supplier (name contains) and filters.overdueOnly; the largest bills are listed with supplier, bill number, due date and balance. " +
      "dataset bank: the ledger balance of every bank and credit card account, with totals; it takes no other arguments. " +
      "dataset payments: payments received between from and to (YYYY-MM-DD; both default to today), grouped by day, month, customer, method or currency. " +
      "Amounts are never added across currencies. Use this instead of reading /api/invoices or looping over customers.",
    parameters: {
      type: "object",
      properties: {
        dataset: { type: "string", enum: ["receivables", "payments", "payables", "bank"] },
        groupBy: { type: "string", enum: [...new Set([...RECEIVABLE_GROUPS, ...PAYMENT_GROUPS, "supplier"])], description: "For receivables: stage, customer, project, currency, bucket, escalated_to, escalation_type, disputed, type. For payments: day, month, customer, method, currency." },
        across: { type: "string", enum: ["age"], description: "Receivables only: put the age bands across as columns (a grid with Total column and row)." },
        bands: { type: "array", items: { type: "number" }, description: "With across: ascending upper edges in days past due, 1 to 4 of them, e.g. [30, 60]." },
        asOf: { type: "string", description: "Receivables only. YYYY-MM-DD." },
        from: { type: "string", description: "Payments only. YYYY-MM-DD." },
        to: { type: "string", description: "Payments only. YYYY-MM-DD." },
        limit: { type: "number", description: `Groups or rows to return (1-${MAX_LIMIT}, default 30).` },
        withRows: { type: "boolean", description: "Receivables: also list the largest items when grouping." },
        filters: {
          type: "object",
          properties: {
            stage: { type: "array", items: { type: "string" } },
            bucket: { type: "array", items: { type: "string" } },
            customer: { type: "string" },
            currency: { type: "string" },
            escalatedTo: { type: "string" },
            minDaysPastDue: { type: "number" },
            disputed: { type: "boolean" },
            type: { type: "string", description: "Invoice or Credit Memo." },
            number: { type: "string", description: "Document number contains, e.g. INV-1007." },
            supplier: { type: "string", description: "Payables: supplier name contains." },
            overdueOnly: { type: "boolean", description: "Payables: only bills past their due date." },
          },
          additionalProperties: false,
        },
      },
      required: ["dataset"],
      additionalProperties: false,
    },
  },
};

// The application bible: how the app works, what it refuses, when to ask. Read-only, local,
// holds no figures (numbers always come from a tool call), so it needs no call to the app.
const BIBLE_TOOL: OpenAiTool = {
  type: "function",
  function: {
    name: "bible",
    description:
      "The application's own reference: how each area works, what each document type posts, what the system refuses, and when to ask the user instead of guessing. " +
      "Use it BEFORE you act on anything you are not sure of, and say which chapter you relied on. " +
      "action list: what exists (playbooks for an accountant's tasks, chapters per area). " +
      "action search {query}: find the relevant sections by words. " +
      "action read {id, section?}: read a playbook or chapter, or one section of it (for example 'Ask the user when'). " +
      "action table {name}: one database table's columns and notes. " +
      "action routes {contains}: routes whose path contains the text, with their query and body fields. " +
      "It holds rules, never figures: never take a balance, total or count from it. If it and a tool disagree, the tool is right.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "search", "read", "table", "routes"] },
        query: { type: "string", description: "For search: a few words, e.g. 'supplier bill duplicate reference'." },
        id: { type: "string", description: "For read: a document id from list or search." },
        section: { type: "string", description: "For read: part of a heading, e.g. 'Ask the user when'." },
        name: { type: "string", description: "For table: the table name, e.g. journal_entries." },
        contains: { type: "string", description: "For routes: text in the path, e.g. /api/documents." },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
};

/** `final` is an answer that goes to the user as it is, with no further pass by the model. */
export type ToolOutcome = { ok: boolean; text: string; final?: string };

/**
 * What THIS conversation may use beyond the four read tools. Decided by the server per
 * message (role, the organisation's switches, the model's tier) — never by the model.
 */
export interface PaxToolEnv {
  /** api_write is offered: it only ever PROPOSES, through `propose`. */
  canPropose?: boolean;
  /** qbo_api is offered (organisation admins only; the route enforces that too). Reads run; anything else needs canQboWrite. */
  canQbo?: boolean;
  /** qbo_api may also PROPOSE a change to QuickBooks (it still runs only on Apply). */
  canQboWrite?: boolean;
  /** The organisation's switches for a proposal that passed the route rules (email, QuickBooks). null = allowed. */
  refusal?: (p: Proposal) => string | null;
  propose?: (p: Proposal) => Promise<ToolOutcome>;
  /** The dye house agents, in an organisation with the Dyeing Suite (lib/pax/dyeing). Read-only. */
  askDyeing?: (args: Record<string, unknown>) => Promise<ToolOutcome>;
  /** Fills in the form for a report by email or an alert (lib/pax/dyeing/message-tool.ts). Sets nothing up. */
  offerMessage?: (args: Record<string, unknown>) => Promise<ToolOutcome>;
  /** Works out a change to dye house work from names (lib/pax/dyeing/changes.ts). Writes nothing. */
  prepareDyeing?: (args: Record<string, unknown>) => Promise<Outcome>;
  /** Last look at an answer before it is shown: takes out figures that are not in the data, and names what is missing. */
  checkAnswer?: (text: string, material: string) => string;
}

const PROPOSE_TOOL: OpenAiTool = {
  type: "function",
  function: {
    name: "api_write",
    description:
      "PROPOSE a change to the app (POST, PUT or PATCH to an app API route). Nothing is changed by this call: it shows the user a card with your summary and an Apply button, " +
      "and the change happens only if they press it, as them, so their role, approval rules and posting checks decide whether it succeeds. " +
      "Any change the user could make in the app can be proposed: creating or editing invoices, bills, payments and other documents, customers, suppliers, items, tasks, notes, stages, approving what they are the approver for, and sending email from their mailbox. " +
      "Before proposing, read what you need so the request is exact: find the route with list_api_routes (its body{} lists field names), read one existing record if unsure of the shape, and never guess an id or amount. " +
      "Write summary as one plain sentence saying what will change, to which records, and whether anything is emailed. After proposing, tell the user to review the card; never say it is done. " +
      `Not available: deleting, voiding or undoing anything; changing settings, users, roles, approval thresholds, posting groups or closing periods; more than ${MAX_PROPOSAL_ROWS} records at once. ` +
      "QuickBooks changes go through qbo_api, not this tool.",
    parameters: {
      type: "object",
      properties: {
        method: { type: "string", enum: ["POST", "PUT", "PATCH"] },
        path: { type: "string", description: "Route path starting with /api/, no query string." },
        query: { type: "object", additionalProperties: true },
        body: { type: "object", additionalProperties: true },
        summary: { type: "string", description: `One plain sentence for the user to read before applying (max ${MAX_SUMMARY_CHARS} characters).` },
      },
      required: ["method", "path", "summary"],
      additionalProperties: false,
    },
  },
};


const PREPARE_DOCUMENT_TOOL: OpenAiTool = {
  type: "function",
  function: {
    name: "prepare_document",
    description:
      "Propose an invoice, bill, credit or similar document from NAMES, in ONE call. It finds the customer or supplier, each product or service and each tax rate by name, " +
      "checks the arithmetic and shows the user the card to apply. Use it instead of looking those records up one by one and instead of api_write for these documents. " +
      "If a name matches nothing or more than one record it returns the problem and proposes nothing: tell the user, or create the missing record first. " +
      "Pass docNumber when the user gave a document number. Dates are YYYY-MM-DD. A credit's reasonCode is chosen from the memo and line wording if you leave it out; give it only when the user stated a reason.",
    parameters: {
      type: "object",
      properties: {
        type: { type: "string", enum: [...DOCUMENT_TYPES] },
        party: { type: "string", description: "Customer name (sales documents) or supplier name (Bill, Expense, VendorCredit)." },
        date: { type: "string", description: "YYYY-MM-DD." },
        docNumber: { type: "string" },
        reference: { type: "string", description: "Supplier's bill number or the customer's PO." },
        memo: { type: "string" },
        dueDate: { type: "string", description: "YYYY-MM-DD." },
        termsDays: { type: "number" },
        reasonCode: { type: "string", description: "Credits only, and only when the user stated a reason; otherwise it is chosen from the wording." },
        project: { type: "string", description: "A project of that customer, by code or name (sales documents). It must already exist." },
        bankAccount: { type: "string", description: "Expense, SalesReceipt, RefundReceipt: the bank, card or cash account paid through, exactly as in the chart." },
        currency: { type: "string", description: "3-letter code, only when the document is in a currency other than the customer's or the organisation's own." },
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: {
              item: { type: "string", description: "Product or service name." },
              account: { type: "string", description: "Purchase documents only, when the line has no product: the ledger account name exactly as in the chart (e.g. Subscriptions). Give item OR account." },
              description: { type: "string" },
              qty: { type: "number", description: "Default 1." },
              rate: { type: "number", description: "The line amount when the quantity is 1." },
              taxRate: { type: "string", description: "Tax rate name, or omit for none." },
            },
            required: ["rate"],
            additionalProperties: false,
          },
        },
      },
      required: ["type", "party", "date", "lines"],
      additionalProperties: false,
    },
  },
};

async function listOf(ctx: McpContext, path: string): Promise<NamedRecord[] | null> {
  const r = await ctx.callApi({ method: "GET", path });
  if (r.ok === false || r.status >= 400) return null;
  try {
    const j = JSON.parse(r.text);
    const rows = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : [];
    return rows.filter((x: any) => x && typeof x.id === "string" && typeof x.name === "string");
  } catch { return null; }
}

/** Active native tax codes. Fails soft to none: a synced organisation, or a role that cannot read them, just uses flat rates. */
async function nativeTaxCodes(ctx: McpContext): Promise<NamedRecord[]> {
  try {
    const r = await ctx.callApi({ method: "GET", path: "/api/accounting/tax-codes" });
    if (r.ok === false || r.status >= 400) return [];
    const j = JSON.parse(r.text);
    const codes = Array.isArray(j?.codes) ? j.codes : Array.isArray(j?.data?.codes) ? j.data.codes : [];
    return codes.filter((c: any) => c && typeof c.id === "string" && typeof c.name === "string" && (c.status ?? "Active") === "Active");
  } catch { return []; }
}

async function runPrepareDocument(ctx: McpContext, args: Record<string, unknown>, env: PaxToolEnv): Promise<ToolOutcome> {
  const type = String(args.type ?? "");
  const wantsAccounts = (typeof args.bankAccount === "string" && args.bankAccount.trim().length > 0) || Array.isArray(args.lines) && (args.lines as any[]).some((l) => l && typeof l.account === "string" && l.account.trim());
  const [parties, items, taxRates, accounts] = await Promise.all([
    listOf(ctx, isSalesType(type) ? "/api/parties/customers" : "/api/parties/suppliers"),
    listOf(ctx, "/api/accounting/items"),
    listOf(ctx, "/api/accounting/tax-rates"),
    wantsAccounts ? listOf(ctx, "/api/accounting/accounts") : Promise.resolve([] as NamedRecord[]),
  ]);
  if (!parties || !items || !taxRates || !accounts) return { ok: false, text: "Could not read the customers, items, accounts or tax rates. Tell the user to try again." };
  let projects: ProjectRecord[] | undefined;
  if (typeof args.project === "string" && args.project.trim()) {
    const who = parties.find((p) => p.name.toLowerCase().replace(/\s+/g, " ").trim() === String(args.party ?? "").toLowerCase().replace(/\s+/g, " ").trim());
    const list = await listOf(ctx, who ? `/api/projects?customerId=${encodeURIComponent(who.id)}` : "/api/projects");
    projects = (list ?? []) as ProjectRecord[];
  }
  const taxCodes = await nativeTaxCodes(ctx);
  const res = resolveDocument(args as unknown as DocumentRequest, { parties, items, taxRates, taxCodes, projects, accounts });
  if (res.ok === false) return { ok: false, text: `Nothing proposed. ${res.problems.join(" ")}` };
  const checked = checkProposal({ method: "POST", path: `/api/documents/${type}`, body: res.body, summary: res.summary });
  if (checked.ok === false) return { ok: false, text: `Refused: ${checked.reason}` };
  return proposeChecked(checked.proposal, env);
}

const PREPARE_PAYMENT_TOOL: OpenAiTool = {
  type: "function",
  function: {
    name: "prepare_payment",
    description:
      "Propose a payment RECEIVED from a customer (type Payment) or PAID to a supplier (type BillPayment), in ONE call, from NAMES. " +
      "It finds the party and the bank account, looks at the party's open invoices or bills, and settles the one whose open balance equals the amount; " +
      "if none is exactly that amount the payment is recorded on account. Give applyTo (document numbers, optional amount each) when the user named the documents. " +
      "If two open documents have the same balance it reports that and proposes nothing: ask the user which. Dates are YYYY-MM-DD.",
    parameters: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["Payment", "BillPayment"] },
        party: { type: "string", description: "Customer (Payment) or supplier (BillPayment) name." },
        date: { type: "string", description: "YYYY-MM-DD." },
        amount: { type: "number" },
        bankAccount: { type: "string", description: "The bank, card or cash account, exactly as in the chart." },
        paymentMethod: { type: "string", description: "Cheque, Card, Cash, Bank transfer..." },
        reference: { type: "string" },
        memo: { type: "string" },
        applyTo: {
          type: "array",
          items: { type: "object", properties: { document: { type: "string", description: "Invoice or bill number." }, amount: { type: "number" } }, required: ["document"], additionalProperties: false },
        },
      },
      required: ["type", "party", "date", "amount", "bankAccount"],
      additionalProperties: false,
    },
  },
};

const PREPARE_JOURNAL_TOOL: OpenAiTool = {
  type: "function",
  function: {
    name: "prepare_journal",
    description:
      "Propose a manual journal entry in ONE call, from ACCOUNT NAMES. It checks that debits equal credits, that each line is a debit or a credit, and that every account exists, then raises the card. " +
      "Use it for accruals, prepayments, payroll, transfers between accounts and a tax payment against a suspense account. It cannot use receivable or payable accounts. " +
      "reason is the purpose, only when the user stated one (otherwise it is chosen from the wording): accrual, prepayment, depreciation, provision, reclass, correction, payroll, fx_revaluation, write_off or other. Copy descriptions exactly as given.",
    parameters: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD." },
        docNumber: { type: "string", description: "The journal number the user gave, if any." },
        memo: { type: "string" },
        reason: { type: "string" },
        lines: {
          type: "array",
          items: {
            type: "object",
            properties: {
              account: { type: "string", description: "Account name exactly as in the chart." },
              debit: { type: "number" },
              credit: { type: "number" },
              description: { type: "string" },
            },
            required: ["account"],
            additionalProperties: false,
          },
        },
      },
      required: ["date", "lines"],
      additionalProperties: false,
    },
  },
};

async function runPreparePayment(ctx: McpContext, args: Record<string, unknown>, env: PaxToolEnv): Promise<ToolOutcome> {
  const type = String(args.type ?? "");
  const isCust = type === "Payment";
  const [parties, accounts] = await Promise.all([
    listOf(ctx, isCust ? "/api/parties/customers" : "/api/parties/suppliers"),
    listOf(ctx, "/api/accounting/accounts"),
  ]);
  if (!parties || !accounts) return { ok: false, text: "Could not read the parties or accounts. Tell the user to try again." };
  const who = matchName(String(args.party ?? ""), parties, isCust ? "customer" : "supplier");
  let openDocs: OpenDocRecord[] = [];
  if (who.ok) {
    const r = await ctx.callApi({ method: "GET", path: `/api/transactions/open?side=${isCust ? "customer" : "vendor"}&partyId=${encodeURIComponent(who.row.id)}` });
    if (r.ok === false || r.status >= 400) return { ok: false, text: "Could not read the open documents. Tell the user to try again." };
    try {
      const j = JSON.parse(r.text);
      const rows = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : [];
      openDocs = rows.filter((x: any) => x && typeof x.id === "string" && typeof x.docNumber === "string" && Number.isFinite(Number(x.open)))
        .map((x: any) => ({ id: x.id, docNumber: x.docNumber, open: Number(x.open) }));
    } catch { return { ok: false, text: "Could not read the open documents. Tell the user to try again." }; }
  }
  const res = resolvePayment(args as unknown as PaymentRequest, { parties, accounts, openDocs });
  if (res.ok === false) return { ok: false, text: `Nothing proposed. ${res.problems.join(" ")}` };
  const checked = checkProposal({ method: "POST", path: `/api/documents/${type}`, body: res.body, summary: res.summary });
  if (checked.ok === false) return { ok: false, text: `Refused: ${checked.reason}` };
  const out = await proposeChecked(checked.proposal, env);
  return out.ok ? { ok: true, text: `${out.text} ${res.note}` } : out;
}

async function runPrepareJournal(ctx: McpContext, args: Record<string, unknown>, env: PaxToolEnv): Promise<ToolOutcome> {
  const accounts = await listOf(ctx, "/api/accounting/accounts");
  if (!accounts) return { ok: false, text: "Could not read the chart of accounts. Tell the user to try again." };
  const res = resolveJournal(args as unknown as JournalRequest, accounts as AccountRecord[]);
  if (res.ok === false) return { ok: false, text: `Nothing proposed. ${res.problems.join(" ")}` };
  const checked = checkProposal({ method: "POST", path: "/api/ledger/journal", body: res.body, summary: res.summary });
  if (checked.ok === false) return { ok: false, text: `Refused: ${checked.reason}` };
  return proposeChecked(checked.proposal, env);
}

const MAX_PROJECTS_PER_CALL = 10; // a conversation holds at most 10 waiting cards

const PREPARE_PROJECT_TOOL: OpenAiTool = {
  type: "function",
  function: {
    name: "prepare_project",
    description:
      "Propose one or MANY projects in ONE call, each as its own card. Give the customer by NAME: it is looked up here, so do not search for customers or ids first. " +
      "A customer that matches nothing, or more than one record, is reported and no card is made for that project. Use it for every request to create projects, at most 10 per call (that is how many cards may wait at once: for more, make 10, tell the user to apply them, then do the next batch).",
    parameters: {
      type: "object",
      properties: {
        projects: {
          type: "array",
          items: {
            type: "object",
            properties: {
              customer: { type: "string", description: "Customer name." },
              code: { type: "string", description: "Project code, e.g. L26010." },
              name: { type: "string", description: "Project name." },
            },
            required: ["customer", "code", "name"],
            additionalProperties: false,
          },
        },
      },
      required: ["projects"],
      additionalProperties: false,
    },
  },
};

async function runPrepareProject(ctx: McpContext, args: Record<string, unknown>, env: PaxToolEnv): Promise<ToolOutcome> {
  const asked = Array.isArray(args.projects) ? (args.projects as any[]) : [];
  if (asked.length === 0) return { ok: false, text: "Nothing proposed. Give at least one project." };
  if (asked.length > MAX_PROJECTS_PER_CALL) return { ok: false, text: `Nothing proposed. At most ${MAX_PROJECTS_PER_CALL} projects at a time: send the rest in another call.` };
  const customers = await listOf(ctx, "/api/parties/customers");
  if (!customers) return { ok: false, text: "Could not read the customers. Tell the user to try again." };
  const notes: string[] = [];
  let made = 0;
  for (const a of asked) {
    const code = String(a?.code ?? "").trim();
    const name = String(a?.name ?? "").trim();
    const who = matchName(String(a?.customer ?? ""), customers, "customer");
    if (!code || !name) { notes.push(`${code || name || "A project"}: a code and a name are both needed.`); continue; }
    if (who.ok === false) { notes.push(`${code}: ${who.problem}`); continue; }
    const checked = checkProposal({
      method: "POST",
      path: "/api/projects",
      body: { customerId: who.row.id, code, name },
      summary: `Create project ${code} - ${name} for ${who.row.name}.`,
    });
    if (checked.ok === false) { notes.push(`${code}: refused - ${checked.reason}`); continue; }
    const out = await proposeChecked(checked.proposal, env);
    if (out.ok) made += 1; else notes.push(`${code}: ${out.text}`);
  }
  return { ok: made > 0, text: `${made} of ${asked.length} project card${asked.length === 1 ? "" : "s"} prepared for the user to apply.${notes.length ? ` Not prepared: ${notes.join(" ")}` : ""}` };
}

/**
 * The MCP server's own QuickBooks tool. In PAX Console a GET reads; any other request becomes a
 * PROPOSAL (a card the user applies), never a call, and only when changes to QuickBooks are allowed.
 */
function qboTool(canWrite: boolean): OpenAiTool | null {
  const t = toolsFor(["mcp:read"]).find((x) => x.name === "qbo_api");
  if (!t) return null;
  const schema = t.inputSchema as { properties?: Record<string, unknown>; required?: string[] };
  const lead = canWrite
    ? "In PAX Console, method GET reads at once. A POST (create, update, send) is not sent: it is PROPOSED to the user as a card with an Apply button, and runs only if they press it. " +
      "Give a summary (one plain sentence for the user) with every POST. Deleting or voiding, charging cards or refunds (payments/...), uploads and employee records are not available. Read the record first (GET <entity>/<id>) before an update: QuickBooks needs its Id and current SyncToken. "
    : "In PAX Console this tool can only READ (method GET); it cannot create, change, delete, send or move money. ";
  const props: Record<string, unknown> = {
    ...(schema.properties ?? {}),
    method: { type: "string", enum: canWrite ? ["GET", "POST"] : ["GET"] },
    ...(canWrite ? { summary: { type: "string", description: `With POST: one plain sentence for the user to read before applying (max ${MAX_SUMMARY_CHARS} characters).` } } : {}),
  };
  return { type: "function", function: { name: "qbo_api", description: lead + t.description, parameters: { ...schema, properties: props, required: ["path"] } } };
}

export function paxToolDefs(env: PaxToolEnv = {}): OpenAiTool[] {
  const shared = toolsFor(["mcp:read"])
    .filter((t) => isPaxReadTool(t.name))
    .map((t) => ({ type: "function" as const, function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
  const out: OpenAiTool[] = [...shared, ANALYZE_TOOL, BIBLE_TOOL];
  if (env.askDyeing) out.unshift(askTool);
  if (mayPrepare(env)) out.push(changeTool);
  if (env.offerMessage) out.push(messageTool);
  if (env.canQbo) { const q = qboTool(env.canQboWrite === true && !!env.propose); if (q) out.push(q); }
  if (env.canPropose && env.propose) out.push(PREPARE_DOCUMENT_TOOL, PREPARE_PROJECT_TOOL, PREPARE_PAYMENT_TOOL, PREPARE_JOURNAL_TOOL, PROPOSE_TOOL);
  return out;
}

const mayPrepare = (env: PaxToolEnv) => env.canPropose === true && !!env.propose && !!env.prepareDyeing;
const isOffered = (name: unknown, env: PaxToolEnv): boolean =>
  (name === CHANGE_TOOL_NAME && mayPrepare(env)) || (name === MESSAGE_TOOL_NAME && !!env.offerMessage) ||   isPaxReadTool(name) || (name === ASK_TOOL_NAME && !!env.askDyeing) || (name === "qbo_api" && env.canQbo === true) || ((name === "api_write" || name === "prepare_document" || name === "prepare_project" || name === "prepare_payment" || name === "prepare_journal") && env.canPropose === true && !!env.propose);

const cut = (text: string): string =>
  text.length > MAX_TOOL_CHARS
    ? `${text.slice(0, MAX_TOOL_CHARS)}\n[cut for the model: ask for fewer fields (fields) or a narrower query (limit, offset, filters)]`
    : text;

async function runAnalyze(ctx: McpContext, args: Record<string, unknown>): Promise<ToolOutcome> {
  const result = await ctx.callApi({ method: "POST", path: ANALYZE_PATH, body: args });
  // A read, audited as one (the call itself is a POST only because it carries a body).
  await ctx.audit({ method: "GET", path: ANALYZE_PATH, scope: "mcp:read", status: result.ok ? result.status : null }).catch(() => {});
  const formatted = formatResult(result);
  return { ok: !formatted.isError, text: cut(formatted.content.map((c) => c.text).join("\n")) };
}

/** `prepared`: worked out by our own code from names (runDyeingChange). A model's own request to a dye house route is never proposed. */
async function proposeChecked(p: Proposal, env: PaxToolEnv, prepared = false): Promise<ToolOutcome> {
  if (env.askDyeing && isDyeHouseWork(p.path) && !(prepared && isPreparedRoute(p.method, p.path))) return { ok: false, text: `Nothing proposed. ${mayPrepare(env) ? `Dye house work is changed only with ${CHANGE_TOOL_NAME}. If that tool does not have this change` : "Dye house work can only be read in this conversation"}: tell the user it cannot be changed here, and name the screen.` };
  const refused = env.refusal?.(p);
  if (refused) return { ok: false, text: `Refused: ${refused}` };
  return env.propose!(p);
}

async function runDyeingChange(args: Record<string, unknown>, env: PaxToolEnv): Promise<ToolOutcome> {
  const got = await env.prepareDyeing!(args);
  if (got.ok === false) return { ok: false, text: `Nothing prepared. Tell the user, in these words: ${got.error}` };
  const said: string[] = [], failed: string[] = [];
  for (const c of got.changes) {
    const checked = checkProposal({ method: c.method, path: c.path, body: c.body, summary: c.summary });
    const out = checked.ok === false ? { ok: false, text: `Refused: ${checked.reason}` } : await proposeChecked(checked.proposal, env, true);
    if (out.ok) said.push([c.summary, ...c.notes].join(" ")); else failed.push(`${c.summary} ${out.text}`);
  }
  return { ok: said.length > 0, text: [
    said.length ? `Prepared, and waiting for the user on ${said.length === 1 ? "a card" : `${said.length} cards`}. NOTHING HAS CHANGED YET. ${said.join(" ")} Say in one or two sentences what is on the card and what to watch for, and ask them to press Apply. Never say it is done.` : "",
    failed.length ? `Not prepared: ${failed.join(" ")}` : "", got.left.length ? `Left out, tell the user: ${got.left.join(" ")}` : "",
  ].filter(Boolean).join(" ") };
}

export async function runPaxTool(ctx: McpContext, name: unknown, rawArgs: string | undefined | null, env: PaxToolEnv = {}): Promise<ToolOutcome> {
  if (!isOffered(name, env)) return { ok: false, text: `Refused: ${String(name)} is not available in PAX Console in this conversation.` };

  let args: Record<string, unknown> = {};
  if (rawArgs && rawArgs.trim()) {
    let parsed: unknown;
    try { parsed = JSON.parse(rawArgs); } catch { return { ok: false, text: "Refused: the arguments were not valid JSON." }; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, text: "Refused: the arguments must be a JSON object." };
    args = parsed as Record<string, unknown>;
  }

  if (name === ASK_TOOL_NAME) { const out = await env.askDyeing!(args); return { ...out, text: cut(out.text) }; }
  if (name === CHANGE_TOOL_NAME) return runDyeingChange(args, env);
  if (name === MESSAGE_TOOL_NAME) return env.offerMessage!(args);
  if (name === "bible") return runBibleTool(args);
  if (name === "analyze") return runAnalyze(ctx, args);

  if (name === "prepare_document") return runPrepareDocument(ctx, args, env);
  if (name === "prepare_project") return runPrepareProject(ctx, args, env);
  if (name === "prepare_payment") return runPreparePayment(ctx, args, env);
  if (name === "prepare_journal") return runPrepareJournal(ctx, args, env);

  if (name === "api_write") {
    const checked = checkProposal(args);
    if (checked.ok === false) return { ok: false, text: `Refused: ${checked.reason}` };
    return proposeChecked(checked.proposal, env);
  }

  if (name === "qbo_api" && String(args.method ?? "GET").toUpperCase() !== "GET") {
    if (!env.canQboWrite || !env.propose) {
      return { ok: false, text: "Refused: in this conversation PAX Console can only read from QuickBooks. Tell the user to make that change in QuickBooks or in the app." };
    }
    const { summary, ...request } = args;
    const checked = checkQboProposal({ summary, body: request });
    if (checked.ok === false) return { ok: false, text: `Refused: ${checked.reason}` };
    return proposeChecked(checked.proposal, env);
  }
  // Employee records hold SSNs and dates of birth; the app's own routes refuse them for AI, so this does too.
  if (name === "qbo_api" && /\bemployee\b|taxidentifier/i.test(JSON.stringify([args.path, args.query]))) {
    return { ok: false, text: "Refused: employee records hold personal identifiers and are not available to PAX Console." };
  }

  if (name === "qbo_api") delete args.summary; // only meaningful on a proposal
  const result = await callTool(name, args, ctx);
  let text = result.content.map((c) => c.text).join("\n");
  // The QuickBooks API redacts credentials only. Here the answer goes to a third-party model, so it gets
  // the same personal-identifier redaction as every app route (SSN, date of birth, tax ids).
  if (name === "qbo_api") text = redactText(text, "personal").text;
  // whoami describes the internal MCP context, which grants read only: PAX never writes directly.
  // Left alone, "write: false" reads as "cannot propose" and a model refuses a change it may propose.
  if (name === "whoami") text += `\n\n${whoamiNote(env)}`;
  return { ok: !result.isError, text: cut(text) };
}

/** What this PAX conversation may do, appended to whoami (whose `access` is the read-only internal context). */
export function whoamiNote(env: PaxToolEnv): string {
  if (env.canPropose && env.propose) {
    return "PAX Console note: the access above is the internal read connection. In this conversation you CAN propose changes " +
      "with api_write" + (env.canQboWrite ? " (and QuickBooks changes with qbo_api)" : "") +
      "; the user reviews and applies each one from a card. Do not tell the user you are read-only.";
  }
  return "PAX Console note: this conversation is read-only. You cannot change anything; tell the user how to do it themselves.";
}
