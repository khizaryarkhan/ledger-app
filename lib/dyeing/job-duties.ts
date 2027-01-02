/**
 * Who does what in the dye house (pure, client-safe). One table of DUTIES says which jobs hold each piece of work; one table says which
 * duty a request needs; one function says which screens a job opens. The server (requireOrg), the menu, the page gate and every button read
 * these, so a button is never offered that the server would refuse.
 *
 * It binds only a person whose access is "Their job only" (user-access.ts): `job` below is read from the role they hold, never from the
 * job tidying their menu. An admin, "Everything" and a hand-made role are not narrowed. null = not narrowed. One person may hold several
 * jobs: `job` is then the list of them, and they may do what any one of them does. An empty list may do nothing.
 */
import { moduleForApi, moduleForPage } from "@/lib/modules";
import { MY_WORK_HREF, WORK_ROLE_INFO, asJobs, jobsFrom, jobsLabel, type Held, type WorkRole } from "@/lib/dyeing/work-roles";
import type { JobFlow, JobNext } from "@/lib/dyeing/job-flow";

export const DUTIES = {
  receive: { jobs: ["store"], what: "receive customers' goods" },
  own_stock: { jobs: ["store"], what: "change our own stock" },
  buy_in: { jobs: ["store", "buyer"], what: "receive what we buy" },
  buy: { jobs: ["buyer"], what: "order from suppliers" },
  sample_in: { jobs: ["store", "lab"], what: "take in a sample" },
  lab: { jobs: ["lab"], what: "test fabric and settle lab dips" },
  shade: { jobs: ["store", "planner", "lab"], what: "add a colour" },
  shade_edit: { jobs: ["planner", "lab"], what: "change a colour" },
  customer: { jobs: ["store", "planner", "lab", "accounts"], what: "add a customer" },
  material: { jobs: ["store", "planner", "lab"], what: "add a fabric or trim" },
  job_card: { jobs: ["store", "planner"], what: "change a job card" },
  order: { jobs: ["planner"], what: "change customer orders" },
  plan: { jobs: ["planner"], what: "make dye lots and plan batches" },
  redye: { jobs: ["planner", "quality"], what: "plan a re-dye" },
  weigh: { jobs: ["kitchen", "dyemaster"], what: "weigh dyes and chemicals" },
  start: { jobs: ["machine"], what: "start and finish batches on the machine" },
  bath: { jobs: ["dyemaster"], what: "check the colour in the bath and drain" },
  finish: { jobs: ["finishing"], what: "record finishing steps" },
  stoppage: { jobs: ["planner", "machine", "kitchen", "dyemaster", "finishing"], what: "log a machine stoppage" },
  check: { jobs: ["quality"], what: "check and test finished goods" },
  deliver: { jobs: ["dispatch"], what: "deliver goods" },
  window: { jobs: ["planner", "lab", "dispatch"], what: "share a customer's page with them" },
  bill: { jobs: ["accounts"], what: "bill work and see its money" },
  /** Set-up that is done by an admin. */
  setup: { jobs: [], what: "change the set-up" },
} as const satisfies Record<string, { jobs: readonly WorkRole[]; what: string }>;
export type Duty = keyof typeof DUTIES;

export function holds(job: Held, ...duties: Duty[]): boolean {
  const jobs = asJobs(job);
  return !jobs || duties.some(d => (DUTIES[d].jobs as readonly WorkRole[]).some(j => jobs.includes(j)));
}

/** Why it is refused, naming whose work it is; null when this person may do it. */
export function refusal(job: Held, ...duties: Duty[]): string | null {
  if (holds(job, ...duties)) return null;
  const d = DUTIES[duties[0] ?? "setup"], who = (d.jobs as readonly WorkRole[]).map(j => WORK_ROLE_INFO[j].label);
  const jobs = asJobs(job) ?? [], mine = jobs.length > 1 ? `Your jobs (${jobsLabel(jobs)}) do` : jobs.length ? `Your job (${jobsLabel(jobs)}) does` : "Your access does";
  return `${mine} not ${d.what}. ${who.length ? `This is for: ${who.join(", ")}.` : "Ask an admin."}`;
}

/** Papers, attachments and links of a buyer are those of an order (`kind` "trade"); an invoice, bill or payment is for whoever keeps the books. */
export const paperRefusal = (job: Held, isOrder: boolean): string | null => (isOrder ? null : refusal(job, "bill"));

/** For a change that is otherwise an admin's: also whoever holds the job it belongs to. A person not held to their job is judged by their role alone. */
export const adminOr = (role: string | null | undefined, job: Held, ...duties: Duty[]): boolean =>
  role === "company_admin" || role === "super_admin" || (!!asJobs(job) && holds(job, ...duties));

const PRESET = "dyehouse:";
/** The jobs a role was made for, or null for any other role. One made for a job that no longer exists gives an empty list: nothing is allowed. */
export function jobsOfPreset(preset: string | null | undefined): WorkRole[] | null {
  return preset?.startsWith(PRESET) ? jobsFrom(preset.slice(PRESET.length)) : null;
}

/** Everything these jobs do, in words, for the person giving it out. */
export const workOf = (jobs: readonly WorkRole[]): string[] => Object.values(DUTIES).filter(d => (d.jobs as readonly WorkRole[]).some(j => jobs.includes(j))).map(d => d.what);

/** "METHODS path" → the duties any one of which allows it. `*` = one part, a last `**` = everything below. The first match wins. */
const RULES: readonly (readonly [string, ...Duty[]])[] = [
  // Money, also to read.
  ["GET,POST,PUT,DELETE customer-stock/rates/**", "bill"],
  ["GET,POST,PATCH customer-stock/claims/**", "bill"],
  ["POST customer-stock/deliveries/invoice", "bill"],
  ["GET,PUT,POST production/batches/*/service-cost", "bill"],
  ["GET,PUT production/utility-rates", "bill"],
  ["GET production/margin", "bill"],
  ["POST,PATCH inventory/receiving/bill", "bill"],
  ["POST inventory/shipping/invoice", "bill"],

  // Lists and reports that are one job's screen, also to read. Lists another job works from (dye lots, orders, samples) stay open to all of them.
  ["GET customer-stock/deliveries/**", "deliver", "bill"],
  ["GET customer-stock/statement", "deliver", "bill"],
  ["GET customer-stock/wip", "deliver", "bill"],
  ["GET customer-stock/on-time", "plan", "deliver"],
  ["GET customer-stock/test-limits", "check"],
  ["GET customer-stock/colour-memory", "lab"],                     // formulas of every customer
  ["GET,POST,PUT,DELETE customer-stock/chemical-sets/**", "lab"],
  ["PUT customer-stock/lab-strengths", "lab"],
  ["GET production/load-reports", "check"],
  ["GET production/batches/loss", "plan", "bath", "check"],
  ["GET production/dyehouse", "setup"],
  ["GET,POST,PATCH production/late", "plan"],
  ["PUT,DELETE production/late/message", "plan"],
  ["GET production/performance", "bill"],

  ["GET,POST,DELETE customer-stock/windows/**", "window"],            // whoever holds the address sees that customer's work

  // Customers' goods
  ["POST customer-stock", "receive"],
  ["PUT customer-stock/receiving-settings", "setup"],
  ["GET customer-stock/setup", "setup"],
  ["PATCH customer-stock/colour-approvals/*", "lab"],
  ["POST customer-stock/deliveries", "deliver"],
  ["DELETE customer-stock/deliveries/*", "deliver"],
  ["POST customer-stock/dye-lots", "plan"],
  ["PATCH customer-stock/dye-lots/*", "plan", "lab"],               // the lab only its lab dip: the route decides
  ["POST,PATCH,DELETE customer-stock/dye-lots/**", "plan"],
  ["POST customer-stock/fabric-tests/*", "lab"],
  ["PUT customer-stock/job-cards/*", "job_card"],
  ["POST,PUT,PATCH,DELETE customer-stock/lab-dips/**", "lab"],
  ["PATCH customer-stock/orders/*", "order", "lab"],                // same
  ["POST,PUT customer-stock/orders/**", "order"],
  ["POST customer-stock/rework/lines/*/batch", "plan"],
  ["PATCH customer-stock/rework/lines/*", "setup"],
  ["POST,DELETE customer-stock/rework/**", "receive"],
  ["PUT customer-stock/rolls/*", "receive"],
  ["PUT customer-stock/routes", "plan"],
  ["POST,PATCH customer-stock/samples/*/dips", "lab"],
  ["PUT customer-stock/samples/*/reading", "lab"],
  ["POST customer-stock/samples/*/tests", "lab"],
  ["POST,PUT,PATCH customer-stock/samples/**", "sample_in"],
  ["POST customer-stock/shades", "shade"],
  ["POST customer-stock/shades/*/photo", "shade"],                 // the photo of a colour just added
  ["POST customer-stock/shades/*/photo/token", "shade"],
  ["POST,PATCH customer-stock/shades/**", "shade_edit"],
  ["PUT customer-stock/test-limits", "check"],
  ["POST customer-stock/testing-reports", "check"],
  ["POST customer-stock/*/photo/**", "receive"],
  ["DELETE customer-stock/*", "receive"],

  // Batches and machines
  ["POST production/batches", "plan"],
  ["POST production/batches/suggest", "plan"],
  ["PATCH production/batches/*", "start", "plan"],                  // start or cancel: the route decides
  ["POST production/batches/*/checks", "check"],
  ["POST production/batches/*/complete", "start"],
  ["POST production/batches/*/finishing", "bath", "finish"],        // each action: the route decides
  ["POST,DELETE production/batches/*/formula", "plan"],
  ["PUT,POST production/batches/*/ingredients", "weigh"],
  ["POST production/batches/*/preflight", "start"],
  ["POST production/batches/*/rerun", "redye"],
  ["DELETE production/load-checks/*", "check"],
  ["POST,PATCH,DELETE production/downtime/**", "stoppage"],
  ["POST,PUT,PATCH,DELETE production/formulas/**", "lab"],
  ["PATCH,DELETE production/formula-trials/*", "lab"],
  ["PUT production/loss-tolerances", "setup"],
  ["POST production/schedule", "plan"],
  ["POST,PATCH,DELETE production/work-centres/**", "setup"],
  ["POST,PUT,PATCH,DELETE production/mos/**", "setup"],

  // Our own stock and what we buy
  ["POST,PATCH inventory/materials/**", "material"],
  ["POST,PATCH,DELETE inventory/adjustments", "own_stock"],
  ["POST inventory/relot", "job_card"],
  ["POST inventory/merge-lots", "job_card"],
  ["POST inventory/transfers", "own_stock"],
  ["POST,PATCH,DELETE inventory/receiving/**", "buy_in"],
  ["POST,PATCH,DELETE inventory/expected-deliveries/**", "buy_in"],
  ["POST,DELETE inventory/po-lines/*/close", "buy_in"],
  ["POST,PATCH,DELETE inventory/items/**", "buy"],
  ["POST,PATCH,DELETE inventory/skus", "buy"],
  ["POST,PATCH,DELETE inventory/supplier-skus", "buy"],
  ["POST,PUT,PATCH,DELETE inventory/**", "setup"],                  // recipes, job work, locations, shipping: not a dye house job

  // Shared with the rest of the app
  ["POST trade-documents/purchase-orders/*/convert", "bill"],
  ["GET trade-documents/purchase-orders/**", "buy", "bill"],
  ["POST,DELETE,PATCH trade-documents/purchase-orders/**", "buy"],
  ["GET trade-documents/stages", "buy", "bill"],
  ["GET numbering", "buy", "bill"],
  ["GET accounting/tax-rates", "buy_in", "bill"],
  ["GET accounting/*", "buy", "bill"],
  ["GET parties/suppliers", "buy_in", "bill"],
  ["GET parties/suppliers/**", "buy", "bill"],
  ["GET payables/suppliers/**", "buy", "bill"],
  // The buyer only for an order, never an invoice: the route decides.
  ["GET transactions/links", "buy", "bill"],
  ["GET documents/audit", "buy", "bill"],
  ["POST parties/customers", "customer"],                          // adding only: changing one is for whoever keeps the books
  ["POST,PATCH,DELETE parties/suppliers/**", "buy", "bill"],
  ["GET print/document", "buy", "bill"],
  ["GET print/pdf", "buy", "bill"],
  ["GET,POST,DELETE documents/attachments/**", "buy", "bill"],
];

/** What every job may read from the parts shared with the whole app. Anything not here, or named by a rule above, belongs to whoever keeps the books. */
const EVERYONE_READS = ["customers", "parties/*", "countries", "regions", "org/settings", "inventory/items/**", "inventory/skus", "inventory/supplier-skus",
  "inventory/customer-part-numbers", "billing/access", "user/orgs", "guide/*", "auth/**", "mobile/me", "mobile/notifications"];
/** Anyone may, whatever their job: their own report download. */
const EVERYONE_WRITES = ["print/report", "print/report/audit"];
const MODULES_HERE = ["customer_stock", "manufacturing"];

function matches(pattern: string, path: string): boolean {
  const p = pattern.split("/"), s = path.split("/"), open = p[p.length - 1] === "**";
  const fixed = open ? p.slice(0, -1) : p;
  return (open ? s.length >= fixed.length : s.length === fixed.length) && fixed.every((x, i) => x === "*" ? !!s[i] : x === s[i]);
}
const parsed = RULES.map(([where, ...duties]) => { const [methods, pattern] = where.split(" "); return { methods: methods.split(","), pattern, duties: duties as Duty[] }; });
const clean = (path: string) => path.replace(/^\/api\//, "").replace(/\/+$/, "");
const reads = (m: string) => m === "GET" || m === "HEAD" || m === "OPTIONS";

/** The duties a request needs, or null when no rule names it. */
export function dutiesFor(method: string, path: string): Duty[] | null {
  const m = reads(method) ? "GET" : method, p = clean(path);
  return parsed.find(r => r.methods.includes(m) && matches(r.pattern, p))?.duties ?? null;
}

/**
 * Why this person's job may not make this request, or null when it may. A route of another module (Accounting, Payables, …) is already decided
 * by the modules of their role. Anything that changes data and is named by no rule is refused, and so is a request whose address is unknown.
 */
export function jobRequestRefusal(job: Held, method: string | null | undefined, path: string | null | undefined): string | null {
  const jobs = asJobs(job);
  if (!jobs) return null;
  // An encoded address reaches the same route while reading as another one here, and no screen sends one.
  if (!path || path.includes("%")) return refusal(job, "setup");
  const owner = moduleForApi(path);
  if (owner && !MODULES_HERE.includes(owner)) return null;
  const m = (method ?? "POST").toUpperCase(), need = dutiesFor(m, path);
  if (need) return refusal(job, ...need);
  if (owner) return reads(m) ? null : refusal(job, "setup");
  if (jobs.includes("accounts")) return null;                               // keeps the books, which the shared routes are
  const p = clean(path);
  if (reads(m)) return EVERYONE_READS.some(x => matches(x, p)) ? null : refusal(job, "bill");
  return EVERYONE_WRITES.includes(p) ? null : refusal(job, "setup");
}

/** Screens a job reaches from its work without having them in its menu. */
const ALSO: Partial<Record<WorkRole, string[]>> = { lab: ["/supply-chain/customer-stock"], quality: ["/supply-chain/schedule"] };
const ALWAYS = [MY_WORK_HREF, "/supply-chain/guide", "/supply-chain/approval-card", "/guide"];

export function jobMayOpen(job: Held, href: string): boolean {
  const jobs = asJobs(job);
  if (!jobs) return true;
  const path = href.split("?")[0], owner = moduleForPage(path);
  if (owner && !MODULES_HERE.includes(owner)) return true;           // the module gate decides
  if (!owner && jobs.includes("accounts")) return true;
  const own = jobs.flatMap(j => [...WORK_ROLE_INFO[j].menu, ...WORK_ROLE_INFO[j].shortcuts.map(s => s.href.split("?")[0]), ...(ALSO[j] ?? [])]);
  return [...ALWAYS, ...own].some(p => path === p || path.startsWith(`${p}/`));
}

/** Whose work a job's next step is. */
export function dutyOfNext(next: JobNext, stage: JobFlow["stage"]): Duty[] {
  switch (next.action) {
    case "plan": case "formula": case "rework": return ["plan"];
    case "labdip": return ["lab"];
    case "start": return ["start"];
    case "work": return [stage === "finishing" ? "finish" : "bath"];
    case "resolve": return ["check"];
    case "report": return ["check"];
    case "deliver": return ["deliver"];
    case "invoice": return ["bill"];
  }
}
/** "Waiting for: Planner", for a step that is somebody else's. */
export const whoHolds = (...duties: Duty[]) => [...new Set(duties.flatMap(d => DUTIES[d].jobs as readonly WorkRole[]))].map(j => WORK_ROLE_INFO[j].label).join(" or ");
