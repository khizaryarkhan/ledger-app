// Plain words for what PAX Console looked up or proposes, for people who do not read HTTP.
//
// The card must still show what WILL RUN, not the model's description of it (a model can
// describe a change one way and send another). So everything here is derived from the
// STORED request (method, path, body), never from the model's text; the raw request stays
// one click away under "Technical details". Pure: no db, no React.

import { describeChange } from "./dyeing/changes";

export interface PlainField { label: string; value: string }
export interface PlainTable { label: string; columns: string[]; rows: string[][]; more: number }
export interface PlainRequest {
  /** "Create a customer", "Add a promise to pay to an invoice", "Create a customer in QuickBooks" */
  title: string;
  fields: PlainField[];
  tables: PlainTable[];
}

const ID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\[[^\]]+\]|\d+)$/i;
const isId = (s: string) => ID_RE.test(s);

/** Words a path segment reads as. Anything not listed is de-hyphenated and lower-cased. */
const NOUN: Record<string, string> = {
  customers: "customer", suppliers: "supplier", employees: "employee", parties: "", invoices: "invoice",
  promises: "promise to pay", disputes: "dispute", communications: "note or call", tasks: "task",
  projects: "project", bills: "bill", payments: "payment", documents: "", "trade-documents": "",
  "purchase-orders": "purchase order", "sales-orders": "sales order", estimates: "estimate",
  items: "product or service", accounts: "account", "goods-receipts": "goods receipt", receiving: "goods receipt",
  shipping: "shipment", "ship-to": "delivery address", contacts: "contact", approvals: "approval",
  stage: "stage", escalation: "escalation", responses: "customer response", "bulk-update": "",
  "batch-update": "", api: "", accounting: "", inventory: "", payables: "", resources: "", "time-entries": "time entry",
  Invoice: "invoice", Bill: "bill", Payment: "payment received", BillPayment: "bill payment", Expense: "expense",
  CreditNote: "credit note", VendorCredit: "supplier credit", SalesReceipt: "sales receipt", Deposit: "bank deposit",
  Transfer: "transfer", Manual: "journal entry", RefundReceipt: "refund", PurchaseOrder: "purchase order",
  SalesOrder: "sales order", Estimate: "estimate",
};
/** A last segment that is an action, not a thing. */
const ACTION: Record<string, string> = {
  send: "Send", approve: "Approve", reject: "Reject", confirm: "Confirm", close: "Close", reopen: "Reopen",
  submit: "Submit", recall: "Recall", acknowledge: "Acknowledge", resolve: "Resolve", convert: "Convert",
  post: "Post", sync: "Sync",
};

function nounOf(seg: string): string {
  if (seg in NOUN) return NOUN[seg];
  return seg.replace(/[-_]/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/s$/, "");
}
/** "customer" -> "customers", "search" -> "searches", "tax" -> "taxes"; already-plural words are kept. */
export const plural = (n: string): string => (/(s|x|ch|sh)$/i.test(n) ? (/(ch|sh|x)$/i.test(n) ? `${n}es` : n) : `${n}s`);
const article = (n: string) => (/^[aeiou]/i.test(n) ? "an" : "a");

/** "Create a customer" / "Update an invoice" / "Add a promise to pay to an invoice" / "Send an invoice". */
export function titleFor(method: string, path: string): string {
  const segs = path.split("/").filter(Boolean);
  const last = segs[segs.length - 1] ?? "";
  const lastIsId = isId(last);
  if (ACTION[last.toLowerCase()]) {
    const thing = segs.slice(0, -1).filter((s) => !isId(s)).map(nounOf).filter(Boolean).pop() ?? "record";
    return `${ACTION[last.toLowerCase()]} ${article(thing)} ${thing}`;
  }
  const things = segs.filter((s) => !isId(s)).map(nounOf).filter(Boolean);
  const thing = things.pop() ?? "record";
  const parent = things.pop();
  const m = method.toUpperCase();
  if (m === "POST" && !lastIsId) {
    const hadParentId = segs.length >= 2 && isId(segs[segs.length - 2]);
    return parent && hadParentId ? `Add ${article(thing)} ${thing} to ${article(parent)} ${parent}` : `Create ${article(thing)} ${thing}`;
  }
  return `Update ${article(thing)} ${thing}`;
}

/** camelCase / snake_case key → "Payment terms". An id field reads as the thing it points at. */
export function labelFor(key: string): string {
  const k = key.replace(/Ids?$|_ids?$/i, "").replace(/Ref$/, "");
  const words = k.replace(/[_-]/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : key;
}

/** id -> name for the request being described (set for the duration of one describeRequest call). */
let NAMES: Record<string, string> = {};

const MAX_TEXT = 200;
function valueText(v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") {
    // An id means nothing to a person; say what it is and keep a tail to tell two apart.
    if (ID_RE.test(v) && v.length > 12) return NAMES[v.toLowerCase()] ?? `linked record (…${v.slice(-4)})`;
    return v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v;
  }
  if (Array.isArray(v)) return v.every((x) => typeof x !== "object" || x === null) ? v.map(valueText).filter(Boolean).join(", ") : `${v.length} item${v.length === 1 ? "" : "s"}`;
  if (typeof v === "object") {
    // QuickBooks references: {value, name}. Prefer the name.
    const o = v as Record<string, unknown>;
    if (typeof o.name === "string") return o.name;
    if (typeof o.value === "string" || typeof o.value === "number") return valueText(o.value);
    return Object.entries(o).map(([k, x]) => `${labelFor(k)}: ${valueText(x)}`).filter((s) => !s.endsWith(": ")).join(", ");
  }
  return String(v);
}

const MAX_ROWS = 25;
/** Debit and Credit belong side by side, Debit first, after the descriptive columns (as in any ledger). */
export function debitCreditLast(keys: string[]): string[] {
  const has = (k: string) => keys.includes(k);
  if (!has("debit") && !has("credit")) return keys;
  return [...keys.filter((k) => k !== "debit" && k !== "credit"), ...(has("debit") ? ["debit"] : []), ...(has("credit") ? ["credit"] : [])];
}
function tableFor(key: string, arr: Record<string, unknown>[]): PlainTable {
  let keys: string[] = [];
  for (const r of arr) for (const k of Object.keys(r)) if (!keys.includes(k) && arr.some((x) => valueText(x[k]) !== "")) keys.push(k);
  keys = debitCreditLast(keys);
  return {
    label: labelFor(key),
    columns: keys.map(labelFor),
    rows: arr.slice(0, MAX_ROWS).map((r) => keys.map((k) => valueText(r[k]))),
    more: Math.max(0, arr.length - MAX_ROWS),
  };
}

function bodyParts(body: unknown): { fields: PlainField[]; tables: PlainTable[] } {
  const fields: PlainField[] = [];
  const tables: PlainTable[] = [];
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    const t = valueText(body);
    if (t) fields.push({ label: "Value", value: t });
    return { fields, tables };
  }
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (Array.isArray(v) && v.length && v.every((x) => x && typeof x === "object" && !Array.isArray(x))) {
      tables.push(tableFor(k, v as Record<string, unknown>[]));
      continue;
    }
    const t = valueText(v);
    if (t) fields.push({ label: labelFor(k), value: t });
  }
  return { fields, tables };
}

const QBO_PATH = "/api/qbo/api";

/** The whole card body: a title and the fields that will be sent, in plain words. */
export function describeRequest(r: { method: string; path: string; body: unknown }, names?: Record<string, string>): PlainRequest {
  const dyeing = describeChange(r.method, r.path, r.body, names ?? {});
  if (dyeing) return dyeing;
  NAMES = names ?? {};
  try { return describeRequestInner(r); } finally { NAMES = {}; }
}

function describeRequestInner(r: { method: string; path: string; body: unknown }): PlainRequest {
  if (r.path.toLowerCase() === QBO_PATH) {
    const q = (r.body ?? {}) as { method?: unknown; path?: unknown; body?: unknown; query?: unknown };
    const qPath = String(q.path ?? "").replace(/^\/+|\/+$/g, "");
    const op = String((q.query as { operation?: unknown } | undefined)?.operation ?? "").toLowerCase();
    const segs = qPath.split("/");
    const entity = nounOf(segs[0] ?? "record") || "record";
    const title = segs[segs.length - 1]?.toLowerCase() === "send"
      ? `Send ${article(entity)} ${entity} from QuickBooks`
      : `${op === "update" || (q.body as { Id?: unknown } | undefined)?.Id ? "Update" : "Create"} ${article(entity)} ${entity} in QuickBooks`;
    const parts = bodyParts(q.body);
    // QuickBooks' own bookkeeping fields mean nothing to a person.
    parts.fields = parts.fields.filter((f) => !/^(sync token|sparse|domain)$/i.test(f.label));
    return { title, ...parts };
  }
  return { title: titleFor(r.method, r.path), ...bodyParts(r.body) };
}

/** A chip for something the assistant looked up: "Looked up customers". */
export function lookupLabel(path: string): string {
  const segs = path.split("?")[0].split("/").filter(Boolean);
  const things = segs.filter((s) => !isId(s)).map(nounOf).filter(Boolean);
  const thing = things.pop();
  if (!thing) return "Looked up your data";
  const one = segs.length > 0 && isId(segs[segs.length - 1]);
  return one ? `Opened ${article(thing)} ${thing}` : `Looked up ${plural(thing)}`;
}

/**
 * What happened when it ran, in words. Results are stored as "HTTP <status> <json>"; a person
 * wants "Done: AM Merchandising Pvt Ltd" or the app's own error message, not the body.
 */
export function describeResult(status: string, result: string | null): string {
  if (!result) return "";
  const m = /^HTTP (\d{3})\s*([\s\S]*)$/.exec(result);
  if (!m) return result.slice(0, 300);
  const code = Number(m[1]);
  let j: unknown = null;
  try { j = JSON.parse(m[2]); } catch { /* not JSON */ }
  const o = (j && typeof j === "object" ? j : {}) as Record<string, unknown>;
  const inner = (o.Customer ?? o.Invoice ?? o.Bill ?? o.Vendor ?? o.Item ?? o.Payment ?? o.Estimate ?? null) as Record<string, unknown> | null;
  const src = inner ?? o;
  if (code >= 400 || status === "failed") {
    const e = o.error ?? (o.Fault as { Error?: { Detail?: string; Message?: string }[] } | undefined)?.Error?.[0]?.Detail ?? (o.Fault as any)?.Error?.[0]?.Message;
    return typeof e === "string" && e ? e.slice(0, 300) : "The app refused it.";
  }
  // What the app wants the person to know about what it just did, such as a formula that could not be added.
  if (Array.isArray(o.notes) && o.notes.length && o.notes.every((n) => typeof n === "string")) return o.notes.join(" ").slice(0, 300);
  const name = [src.docNumber, src.DocNumber, src.entryNumber, src.number, src.name, src.DisplayName, src.Name]
    .find((x) => typeof x === "string" && x.trim());
  return name ? String(name).slice(0, 200) : "";
}
