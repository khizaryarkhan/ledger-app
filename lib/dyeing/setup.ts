/**
 * Getting a dye house ready (pure, client-safe). Every step is worked out from what is on record, never ticked by hand, so the page can
 * never say "done" about something that is not. The first four are needed before a job can run; the others can wait.
 */

export type SetupFacts = {
  hasAddress: boolean; hasLogo: boolean; machines: number; machinesNoHours: number; customers: number; fabrics: number; ingredients: number;
  rates: number; people: number; receipts: number; dyeLots: number; batches: number; finished: number; deliveries: number; invoiced: number;
};
export type SetupKey = "company" | "machines" | "customers" | "fabrics" | "ingredients" | "rates" | "people";
export type SetupStep = { key: SetupKey; title: string; why: string; button: string; done: boolean; state: string; needed: boolean };

const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

export function setupSteps(f: SetupFacts): SetupStep[] {
  return [
    { key: "company", needed: true, title: "Your company", button: "Company details", done: f.hasAddress,
      why: "Your name, address and logo print on every challan, job card and invoice.",
      state: f.hasAddress ? (f.hasLogo ? "Address and logo are in" : "Address is in. The logo can follow") : "No address yet" },
    { key: "machines", needed: true, title: "Your machines", button: "Add machines", done: f.machines > 0,
      why: "The app splits every lot to fit your machines and fills their days.",
      state: f.machines ? `${many(f.machines, "machine")}${f.machinesNoHours ? `, ${f.machinesNoHours} without working hours` : ""}` : "None yet" },
    { key: "customers", needed: true, title: "Your customers", button: "Add a customer", done: f.customers > 0,
      why: "The fabric you dye always belongs to one of them.", state: f.customers ? many(f.customers, "customer") : "None yet" },
    { key: "fabrics", needed: true, title: "The fabrics you dye", button: "Add a fabric", done: f.fabrics > 0,
      why: "Pick the construction and fibres once. After that it is chosen from a list.", state: f.fabrics ? many(f.fabrics, "fabric or trim", "fabrics and trims") : "None yet" },
    { key: "ingredients", needed: false, title: "Dyes and chemicals", button: "Add dyes and chemicals", done: f.ingredients > 0,
      why: "Formulas are made from these, and the app warns before one runs out.", state: f.ingredients ? many(f.ingredients, "item") : "None yet" },
    { key: "rates", needed: false, title: "Your prices", button: "Set prices", done: f.rates > 0,
      why: "Set your price per kg once and invoices fill themselves in.", state: f.rates ? many(f.rates, "price") : "None yet" },
    { key: "people", needed: false, title: "Your team", button: "Add a person", done: f.people > 1,
      why: "Each person sees only the work of their own job, or jobs.", state: f.people > 1 ? many(f.people, "person", "people") : "Only you so far" },
  ];
}

export type JourneyStep = { title: string; text: string; href: string; button: string; done: boolean };
/** The first job, from the truck to the invoice. One step at a time: the first one not done is the next. */
export function firstJob(f: SetupFacts): JourneyStep[] {
  return [
    { title: "Receive fabric", text: "Copy the gate pass: rolls and kilos.", href: "/supply-chain/customer-stock?new=1", button: "Receive goods", done: f.receipts > 0 },
    { title: "Make a dye lot", text: "One customer, one colour.", href: "/supply-chain/jobs", button: "Open the job board", done: f.dyeLots > 0 },
    { title: "Plan the batches", text: "Choose a machine and a day.", href: "/supply-chain/jobs", button: "Open the job board", done: f.batches > 0 },
    { title: "Dye and finish", text: "Start, match the colour, weigh.", href: "/supply-chain/station", button: "Open the floor station", done: f.finished > 0 },
    { title: "Deliver", text: "Print the challan.", href: "/supply-chain/customer-deliveries", button: "Open deliveries", done: f.deliveries > 0 },
    { title: "Invoice", text: "The price is filled in.", href: "/supply-chain/customer-deliveries", button: "Open deliveries", done: f.invoiced > 0 },
  ];
}

/** Ready = a job can be run from start to finish. */
export const setupReady = (f: SetupFacts) => setupSteps(f).every(s => s.done || !s.needed);

// ── starting lists ──

/** Machine types found in a knit dye house, with the steps each does. No capacity is suggested: only the owner knows it. */
export const MACHINE_TYPES: { type: string; what: string; steps: string[]; form?: "tube" | "open" | "both"; dyes?: boolean }[] = [
  { type: "Soft flow", what: "Dyes in rope form", steps: ["dye"], dyes: true },
  { type: "Jet", what: "Dyes in rope form", steps: ["dye"], dyes: true },
  { type: "Winch", what: "Dyes in rope form", steps: ["dye"], dyes: true },
  { type: "Sample machine", what: "Small dyeing batches", steps: ["dye"], dyes: true },
  { type: "Hydro extractor", what: "Spins the water out", steps: ["hydro"], form: "both" },
  { type: "Slitter", what: "Opens tubular fabric", steps: ["slit"], form: "tube" },
  { type: "Dryer", what: "Dries", steps: ["dry"], form: "both" },
  { type: "Stenter", what: "Sets width, GSM and heat", steps: ["heat_set", "stenter"], form: "open" },
  { type: "Compactor", what: "Controls shrinkage", steps: ["compact"], form: "both" },
  { type: "Raising machine", what: "Brushes", steps: ["brush"], form: "both" },
  { type: "Peaching machine", what: "Peaches", steps: ["peach"], form: "open" },
];
/** Free names for `count` machines of a type: "Winch 1", "Winch 2", skipping those already there. */
export function machineNames(type: string, count: number, taken: readonly string[]): string[] {
  const used = new Set(taken.map(n => n.trim().toLowerCase())), out: string[] = [];
  for (let i = 1; out.length < count && i <= 500; i++) if (!used.has(`${type} ${i}`.toLowerCase())) out.push(`${type} ${i}`);
  return out;
}

export const COMMON_CHEMICALS = ["Glauber's salt", "Common salt", "Soda ash", "Caustic soda", "Hydrogen peroxide", "Peroxide stabiliser", "Peroxide killer",
  "Acetic acid", "Wetting agent", "Sequestering agent", "Levelling agent", "Anti-crease agent", "Dispersing agent", "Reduction clearing agent",
  "Soaping agent", "Fixing agent", "Softener", "Silicone softener", "Bio-polish enzyme"] as const;
/** Names typed one per line, each once. */
export const namesFrom = (text: string): string[] => {
  const seen = new Set<string>();
  return text.split(/\r?\n/).map(x => x.replace(/\s+/g, " ").trim()).filter(x => x && !seen.has(x.toLowerCase()) && !!seen.add(x.toLowerCase()));
};
