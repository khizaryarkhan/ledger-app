// What is worth capturing when PAX Console creates a record, per kind of record.
//
// Two uses, one list, so they cannot drift:
//   1. The assistant is told to ASK for these details once before it proposes a new record
//      (customer, supplier, item, project, document), unless the user already gave them or
//      said to just create it.
//   2. The proposal card shows them as fields the person can fill in or correct before Apply.
//      What they type is merged into the stored request by `mergeEdits`, and the server then
//      re-checks the merged request exactly as it checked the model's.
//
// Keys are the ones each route already accepts (checked against the route handlers), so an
// edit can never introduce a field the app would not have taken from the model. Pure.

export type ProfileFieldKind = "text" | "email" | "number" | "date" | "select" | "textarea";

export interface ProfileField {
  key: string;
  label: string;
  kind: ProfileFieldKind;
  options?: { value: string; label: string }[];
  /** Ask the user for this before proposing. Others only appear on the card. */
  ask?: boolean;
  /** Cannot be left empty (the route refuses it). */
  required?: boolean;
}

export interface CreateProfile {
  /** "customer", "supplier", "product or service" */
  noun: string;
  fields: ProfileField[];
}

const PARTY_FIELDS: ProfileField[] = [
  { key: "name", label: "Name", kind: "text", required: true },
  { key: "companyName", label: "Company name", kind: "text" },
  { key: "firstName", label: "Contact first name", kind: "text", ask: true },
  { key: "lastName", label: "Contact last name", kind: "text", ask: true },
  { key: "email", label: "Email", kind: "email", ask: true },
  { key: "phone", label: "Phone", kind: "text", ask: true },
  { key: "mobile", label: "Mobile", kind: "text" },
  { key: "website", label: "Website", kind: "text" },
  { key: "addressStreet", label: "Street", kind: "text", ask: true },
  { key: "addressLine2", label: "Address line 2", kind: "text" },
  { key: "addressCity", label: "City", kind: "text", ask: true },
  { key: "addressState", label: "State or county", kind: "text" },
  { key: "addressPostcode", label: "Postcode", kind: "text", ask: true },
  { key: "country", label: "Country", kind: "text", ask: true },
  { key: "currency", label: "Currency", kind: "text", ask: true },
  { key: "paymentTerms", label: "Payment terms (days)", kind: "number", ask: true },
  { key: "taxNumber", label: "Tax number", kind: "text", ask: true },
  { key: "code", label: "Code", kind: "text" },
  { key: "notes", label: "Notes", kind: "textarea" },
];

const ITEM_TYPES = [
  ["Service", "Service"], ["NonInventory", "Non-inventory"], ["OtherCharge", "Other charge"],
  ["FinishedProduct", "Finished product"], ["StockItem", "Trading goods"], ["RawMaterial", "Raw material"],
  ["WorkInProgress", "Work in progress"],
] as const;

const DOC_FIELDS: ProfileField[] = [
  { key: "date", label: "Date", kind: "date", required: true },
  { key: "dueDate", label: "Due date", kind: "date", ask: true },
  { key: "reference", label: "Reference", kind: "text", ask: true },
  { key: "memo", label: "Memo", kind: "textarea" },
];

const PROFILES: { match: RegExp; profile: CreateProfile }[] = [
  { match: /^\/api\/parties\/customers$/, profile: { noun: "customer", fields: PARTY_FIELDS } },
  {
    match: /^\/api\/parties\/suppliers$/,
    profile: { noun: "supplier", fields: [...PARTY_FIELDS, { key: "leadTimeDays", label: "Lead time (days)", kind: "number" }] },
  },
  {
    match: /^\/api\/inventory\/items$/,
    profile: {
      noun: "product or service",
      fields: [
        { key: "name", label: "Name", kind: "text", required: true },
        { key: "productType", label: "Type", kind: "select", ask: true, options: ITEM_TYPES.map(([value, label]) => ({ value, label })) },
        { key: "code", label: "Code or SKU", kind: "text", ask: true },
        { key: "category", label: "Category", kind: "text" },
        { key: "unitPrice", label: "Sales price", kind: "number", ask: true },
        { key: "unitCost", label: "Purchase cost", kind: "number", ask: true },
        { key: "baseUom", label: "Unit (e.g. each, kg)", kind: "text" },
      ],
    },
  },
  {
    match: /^\/api\/projects$/,
    profile: {
      noun: "project",
      fields: [
        { key: "name", label: "Name", kind: "text", required: true },
        { key: "code", label: "Code", kind: "text", required: true, ask: true },
        {
          key: "status", label: "Status", kind: "select",
          options: ["Pending", "Active", "In Progress", "Completed", "On Hold", "Cancelled"].map((v) => ({ value: v, label: v })),
        },
      ],
    },
  },
  {
    match: /^\/api\/documents\/(Invoice|SalesReceipt|CreditNote|RefundReceipt|Bill|Expense|VendorCredit)$/,
    profile: { noun: "document", fields: DOC_FIELDS },
  },
  { match: /^\/api\/documents\/(Payment|BillPayment|Deposit|Transfer)$/, profile: { noun: "document", fields: DOC_FIELDS.filter((f) => f.key !== "dueDate") } },
];

/** The create profile for a stored request, or null when it is not a create we know. */
export function profileFor(method: string, path: string): CreateProfile | null {
  if (method.toUpperCase() !== "POST") return null;
  const p = path.split("?")[0].replace(/\/+$/, "");
  return PROFILES.find((x) => x.match.test(p))?.profile ?? null;
}

/** For the prompt: what to ask for, per kind of record. */
export function createAskLines(): string[] {
  const named: [string, CreateProfile][] = [
    ["customer", PROFILES[0].profile], ["supplier", PROFILES[1].profile], ["product or service", PROFILES[2].profile],
    ["project", PROFILES[3].profile], ["invoice, bill or other document", PROFILES[4].profile],
  ];
  return named.map(([what, p]) => `A new ${what}: ${p.fields.filter((f) => f.ask).map((f) => f.label.toLowerCase()).join(", ")}.`);
}

export type EditValue = string | number | boolean | null;
const MAX_LEN = 500;

/**
 * Merge what the person typed on the card into the stored body. Only the profile's own top-level
 * scalar fields may change; the path and method never do. "" or null removes a field, except a
 * required one. Returns the new body, or the reason it was refused.
 */
export function mergeEdits(
  method: string, path: string, body: unknown, edits: Record<string, EditValue> | undefined,
): { ok: true; body: unknown; changed: string[] } | { ok: false; reason: string } {
  if (!edits || !Object.keys(edits).length) return { ok: true, body, changed: [] };
  const profile = profileFor(method, path);
  if (!profile) return { ok: false, reason: "This change cannot be edited here. Reject it and ask again with the details." };
  if (body !== undefined && body !== null && (typeof body !== "object" || Array.isArray(body))) {
    return { ok: false, reason: "This change cannot be edited here." };
  }
  const out: Record<string, unknown> = { ...((body as Record<string, unknown> | null) ?? {}) };
  const changed: string[] = [];
  for (const [key, raw] of Object.entries(edits)) {
    const field = profile.fields.find((f) => f.key === key);
    if (!field) return { ok: false, reason: `"${key}" cannot be changed on this card.` };
    if (raw !== null && typeof raw === "object") return { ok: false, reason: `${field.label} must be a single value.` };
    const text = raw === null || raw === undefined ? "" : String(raw).trim();
    if (text.length > MAX_LEN) return { ok: false, reason: `${field.label} is too long.` };
    if (text === "") {
      if (field.required) return { ok: false, reason: `${field.label} cannot be empty.` };
      if (key in out) { delete out[key]; changed.push(key); }
      continue;
    }
    let value: unknown = text;
    if (field.kind === "number") {
      const n = Number(text);
      if (!Number.isFinite(n) || n < 0) return { ok: false, reason: `${field.label} must be a number.` };
      value = n;
    } else if (field.kind === "date") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return { ok: false, reason: `${field.label} must be a date (YYYY-MM-DD).` };
    } else if (field.kind === "email") {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return { ok: false, reason: `${field.label} is not a valid email address.` };
    } else if (field.kind === "select") {
      if (!field.options?.some((o) => o.value === text)) return { ok: false, reason: `${field.label} is not one of the choices.` };
    }
    if (out[key] !== value) { out[key] = value; changed.push(key); }
  }
  return { ok: true, body: out, changed };
}
