/**
 * Process routes (pure): the ordered steps a line goes through. A route is picked by process, type, width form and
 * Lycra; the most specific wins. Each line of a dye lot has its own route, sharing the Dye step.
 * Design: docs/lot-job-card-research.md.
 */

export const STEPS = ["heat_set", "peach", "brush", "dye", "hydro", "slit", "dry", "stenter", "compact"] as const;
export type Step = (typeof STEPS)[number];
export const STEP_LABELS: Record<Step, string> = {
  heat_set: "Heat-set", peach: "Peach", brush: "Brush", dye: "Dye / Wash", hydro: "Hydro", slit: "Slit",
  dry: "Dry", stenter: "Stenter", compact: "Compact",
};

export const FORMS = ["tube", "open"] as const;
export const MACHINE_FORMS = ["tube", "open", "both"] as const;
export const FABRIC_TYPES = ["fabric", "trim"] as const;

export type RouteRule = {
  id: string | null; name: string;
  /** Null matches anything. */
  process: string | null; fabricType: string | null; form: string | null; lycra: boolean | null;
  steps: Step[];
};

const rule = (name: string, m: Partial<Pick<RouteRule, "process" | "fabricType" | "form" | "lycra">>, steps: Step[]): RouteRule =>
  ({ id: null, name, process: null, fabricType: null, form: null, lycra: null, ...m, steps });

/** Used until the organisation saves its own. */
export const BUILT_IN_ROUTES: RouteRule[] = [
  rule("Tube finish", { fabricType: "fabric", form: "tube" }, ["dye", "hydro", "dry", "compact"]),
  rule("Open width", { fabricType: "fabric", form: "open" }, ["dye", "hydro", "slit", "dry", "stenter", "compact"]),
  rule("Open width, Lycra", { fabricType: "fabric", form: "open", lycra: true }, ["heat_set", "dye", "hydro", "slit", "dry", "stenter", "compact"]),
  rule("Trim", { fabricType: "trim" }, ["dye", "hydro", "dry"]),
  rule("Wash only", { process: "Wash only" }, ["dye", "hydro", "dry"]),
];

const FALLBACK: Step[] = ["dye", "hydro", "dry"];

export type LineFacts = {
  processes: string[] | null; fabricType: string | null; lycra: boolean;
  greyForm: string | null; reqForm: string | null; finishes: string[];
  /** Nobody has recorded what this fabric is made of. */
  fibresUnknown?: boolean;
};

const score = (r: RouteRule) => (r.process ? 8 : 0) + (r.lycra !== null ? 4 : 0) + (r.form ? 2 : 0) + (r.fabricType ? 1 : 0);

export function matchRoute(rules: RouteRule[], f: LineFacts): RouteRule | null {
  const fits = rules.filter(r => (!r.process || !!f.processes?.includes(r.process)) && (!r.fabricType || r.fabricType === f.fabricType)
    && (!r.form || r.form === f.reqForm) && (r.lycra === null || r.lycra === f.lycra));
  return fits.length ? fits.reduce((best, r) => (score(r) > score(best) ? r : best)) : null;
}

/** Treatments that are a step of their own. Bio-polish and softening are done in the bath and only go on the job card. */
export const FINISH_STEP: Record<string, Step> = { "Heat-set": "heat_set", Peached: "peach", Brushed: "brush", Compacted: "compact" };

/** A step placed where it belongs: heat-set before dyeing, compacting last, the others before compacting. */
export function withStep(steps: Step[], step: Step): Step[] {
  if (steps.includes(step)) return steps;
  const at = step === "heat_set" ? steps.indexOf("dye") : step === "compact" ? -1 : steps.lastIndexOf("compact");
  return at < 0 ? [...steps, step] : [...steps.slice(0, at), step, ...steps.slice(at)];
}

/** The steps for one line: its route, with slitting only for tube grey wanted open, and any finish asked for. */
export function lineRoute(rules: RouteRule[], f: LineFacts): { name: string; steps: Step[]; warnings: string[] } {
  const found = matchRoute(rules.length ? rules : BUILT_IN_ROUTES, f);
  let steps: Step[] = [...(found?.steps ?? FALLBACK)];
  const warnings: string[] = [];
  if (!(f.greyForm === "tube" && f.reqForm === "open")) steps = steps.filter(s => s !== "slit");
  if (f.greyForm === "open" && f.reqForm === "tube") warnings.push("Grey is open width but tube is required: a tube cannot be made again.");
  if (f.fibresUnknown) warnings.push("Its fibres are not known, so heat-setting for elastane may be missing. Test the fabric first.");
  for (const finish of f.finishes) {
    const step = FINISH_STEP[finish];
    if (step) steps = withStep(steps, step);
  }
  return { name: found?.name ?? "Basic", steps, warnings };
}

/** A typed or edited list of steps: known steps only, each once, and Dye must be there. */
export function readSteps(v: unknown): { steps: Step[] } | { error: string } {
  if (!Array.isArray(v)) return { error: "Choose the steps." };
  const steps = v.map(String) as Step[];
  if (steps.some(s => !(STEPS as readonly string[]).includes(s))) return { error: "Unknown step." };
  if (new Set(steps).size !== steps.length) return { error: "A step is listed twice." };
  if (!steps.includes("dye")) return { error: "Every route has the Dye / Wash step." };
  return { steps };
}
