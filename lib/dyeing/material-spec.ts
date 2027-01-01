/**
 * What a customer material IS, as picks instead of a typed name (pure, client-safe; used by the drawer and the server).
 *
 * The item carries only what stays true for that cloth on every delivery. Colour, process, finish, width, GSM and certified claims
 * belong to the received lot or the job card. Organic and recycled are claims on a delivery, not fibres.
 */

export type MaterialType = "fabric" | "trim";
export type CountSystem = "ne" | "nm" | "denier" | "dtex";
export type Position = "face" | "tie" | "loop";

export type Fibre = { fibre: string; pct?: number | null };
export type Yarn = {
  count: number;
  system: CountSystem;
  ply?: number | null;
  position?: Position | null;
  spinning?: string | null;
  style?: string | null;
};
export type MaterialSpec = {
  type: MaterialType;
  structure: string;
  ribRatio?: string | null;
  lycra?: boolean | null;
  sizeMm?: number | null;
  fibres: Fibre[];
  yarns: Yarn[];
  lycraDenier?: number | null;
};

/** Lists an organisation's admin may add to. Built-in values are here; additions are rows in material_list_values. */
export type CountList = "countNe" | "countNm" | "countDenier" | "countDtex";
export type ListKey = "structure" | "trim" | "ribRatio" | "fibre" | "lycraDenier" | CountList;
export const LIST_KEYS: ListKey[] = ["structure", "trim", "ribRatio", "fibre", "lycraDenier", "countNe", "countNm", "countDenier", "countDtex"];
/** Each count system has its own list: a 30 Ne and a 30 Denier are very different yarns. */
export const COUNT_LIST: Record<CountSystem, CountList> = { ne: "countNe", nm: "countNm", denier: "countDenier", dtex: "countDtex" };
export const BUILT_IN: Record<ListKey, string[]> = {
  structure: ["Single Jersey", "Slub Jersey", "Single Lacoste", "Double Lacoste", "Pique", "Rib", "Interlock", "Loop Terry",
    "Two-Thread Fleece", "Three-Thread Fleece", "Waffle", "Jacquard", "Mesh"],
  trim: ["Twill Tape", "Round Drawcord", "Flat Drawcord", "Flat-Knit Collar", "Flat-Knit Cuff"],
  ribRatio: ["1x1", "2x1", "2x2"],
  fibre: ["Cotton", "Polyester", "Viscose", "Modal", "Lyocell", "Elastane", "Polyamide", "Acrylic", "Linen", "Wool", "Silk"],
  lycraDenier: ["20", "30", "40", "70"],
  countNe: ["6", "8", "10", "12", "14", "16", "18", "20", "22", "24", "26", "28", "30", "32", "34", "36", "40", "50", "60", "70", "80", "100"],
  countNm: ["17", "20", "28", "30", "34", "40", "50", "60", "70", "85", "100", "135"],
  countDenier: ["30", "40", "50", "70", "75", "100", "150", "200", "300", "450", "600"],
  countDtex: ["33", "44", "56", "78", "84", "110", "167", "220", "330"],
};
export type Lists = Record<ListKey, string[]>;

export const FIBRE_ALIASES: Record<string, string[]> = {
  Viscose: ["rayon", "bamboo viscose"], Lyocell: ["tencel"], Elastane: ["lycra", "spandex"], Polyamide: ["nylon"], Linen: ["flax"],
};
/** Another name the trade uses for a construction, shown beside it. The stored value is the one on the list. */
export const STRUCTURE_ALIASES: Record<string, string> = { "Loop Terry": "French terry" };
/** Offered first, until an organisation's own goods say what it really sees most. */
export const QUICK_STRUCTURES = ["Single Jersey", "Pique", "Interlock", "Rib", "Two-Thread Fleece", "Three-Thread Fleece", "Loop Terry", "Single Lacoste"];
const mix = (...f: [string, number][]): Fibre[] => f.map(([fibre, pct]) => ({ fibre, pct }));
export const QUICK_BLENDS: { label: string; fibres: Fibre[] }[] = [
  { label: "100% Cotton", fibres: mix(["Cotton", 100]) },
  { label: "Cotton / Elastane (95/5)", fibres: mix(["Cotton", 95], ["Elastane", 5]) },
  { label: "CVC (60/40)", fibres: mix(["Cotton", 60], ["Polyester", 40]) },
  { label: "PC (65/35)", fibres: mix(["Polyester", 65], ["Cotton", 35]) },
  { label: "100% Polyester", fibres: mix(["Polyester", 100]) },
  { label: "Polyester / Elastane (92/8)", fibres: mix(["Polyester", 92], ["Elastane", 8]) },
  { label: "100% Viscose", fibres: mix(["Viscose", 100]) },
];
export const blendKey = (f: Fibre[]) => f.map(x => `${x.fibre}:${x.pct ?? ""}`).sort().join("|");
/** "Cotton / Elastane (95/5)", "100% Modal". */
export const blendLabel = (f: Fibre[]) => QUICK_BLENDS.find(b => blendKey(b.fibres) === blendKey(f))?.label
  ?? (f.length === 1 ? `${f[0].pct}% ${f[0].fibre}` : `${f.map(x => x.fibre).join(" / ")} (${f.map(x => x.pct).join("/")})`);
type Typed = { fibre: string; pct: string };
/**
 * Elastane is the small share added to a blend, so the largest other fibre makes room for it: 100% cotton with 5 becomes 95/5, and 60/40 becomes
 * 55/40/5. `from` is the rows as they were before this edit, so half-typed figures never add up on each other. Only rows that were complete
 * (100, with or without elastane's own share) are adjusted; anything else is a person still typing and is left alone.
 */
export function withElastane(from: Typed[], pct: string | null): Typed[] {
  const at = from.findIndex(r => r.fibre === "Elastane"), others = from.filter((_, i) => i !== at);
  const plain = pct === null ? others : from.map((r, i) => (i === at ? { ...r, pct } : r));
  if (at < 0 || !others.length || others.some(r => !r.fibre || !(Number(r.pct) > 0))) return plain;
  const rest = round1(others.reduce((a, r) => a + Number(r.pct), 0)), had = Number(from[at].pct) || 0, now = Number(pct ?? 0) || 0;
  if (round1(rest + had) !== 100 || now < 0) return plain;
  const largest = others.reduce((a, r) => (Number(r.pct) > Number(a.pct) ? r : a));
  const left = round1(Number(largest.pct) + had - now);
  return left > 0 ? plain.map(r => (r.fibre === largest.fibre ? { ...r, pct: String(left) } : r)) : plain;
}
/** What to offer as buttons: the ones used most, then the usual ones. One that is neither is found under Other. */
export function mostUsed(usual: string[], used: Map<string, number>, max = 8): string[] {
  const at = (v: string) => { const i = usual.indexOf(v); return i < 0 ? usual.length : i; };
  return [...new Set([...usual, ...used.keys()])].sort((a, b) => (used.get(b) ?? 0) - (used.get(a) ?? 0) || at(a) - at(b)).slice(0, max);
}

/** The dye class each fibre usually takes. Acrylic needs one we do not list, so nothing is suggested for it. */
const DYED_WITH: Record<string, string> = {
  Cotton: "Reactive", Viscose: "Reactive", Modal: "Reactive", Lyocell: "Reactive", Linen: "Reactive", Polyester: "Disperse", Polyamide: "Acid", Wool: "Acid", Silk: "Acid",
};
/** How these fibres are usually dyed, for a person to confirm. Null when a fibre is not known or has no usual method on our list. Elastane is not dyed for. */
export function usualProcesses(fibres: Fibre[] | null | undefined): string[] | null {
  const found = (fibres ?? []).filter(f => f.fibre !== "Elastane").map(f => DYED_WITH[f.fibre]);
  return found.length && found.every(Boolean) ? ["Reactive", "Disperse", "Acid"].filter(p => found.includes(p)) : null;
}
export const COUNT_SYSTEMS: { value: CountSystem; label: string }[] = [
  { value: "ne", label: "Ne" }, { value: "denier", label: "Denier" }, { value: "dtex", label: "dtex" }, { value: "nm", label: "Nm" },
];
export const POSITIONS: { value: Position; label: string }[] = [
  { value: "face", label: "Face" }, { value: "tie", label: "Tie" }, { value: "loop", label: "Loop" },
];
export const SPINNING: { value: string; label: string }[] = [
  { value: "carded", label: "Carded" }, { value: "combed", label: "Combed" }, { value: "compact", label: "Compact" }, { value: "open_end", label: "Open End" },
];
export const STYLES: { value: string; label: string }[] = [{ value: "plain", label: "Plain" }, { value: "melange", label: "Melange" }];

const POSITIONED = ["Loop Terry", "Two-Thread Fleece", "Three-Thread Fleece"];
export const hasPositions = (s: Pick<MaterialSpec, "type" | "structure">) => s.type === "fabric" && POSITIONED.includes(s.structure);
export const isRib = (s: Pick<MaterialSpec, "type" | "structure">) => s.type === "fabric" && s.structure === "Rib";
/** A width or thickness in mm means something for tapes and cords, not for collars and cuffs. */
export const hasSize = (s: Pick<MaterialSpec, "type" | "structure">) => s.type === "trim" && !/collar|cuff/i.test(s.structure);
export const usesPly = (system: CountSystem) => system === "ne" || system === "nm";

export const cleanText = (v: unknown, max = 80) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const lower = (v: string) => v.toLowerCase();
const round1 = (n: number) => Math.round(n * 10) / 10;
const oneDecimal = (n: number) => Math.abs(n * 10 - Math.round(n * 10)) < 1e-9;
const blank = (v: unknown) => v === null || v === undefined || v === "";

/** "1 X 1" -> "1x1". Null when it is not two small whole numbers. */
export function normaliseRatio(v: unknown): string | null {
  const m = cleanText(v).toLowerCase().replace(/\s/g, "").match(/^([1-9]\d?)[x:×*]([1-9]\d?)$/);
  return m ? `${m[1]}x${m[2]}` : null;
}

/** A value an admin wants to add to a list, written the one way it is stored; null if it cannot be. */
export function normaliseListValue(list: ListKey, raw: unknown): string | null {
  if (list === "ribRatio") return normaliseRatio(raw);
  if (list === "lycraDenier") {
    const n = Number(cleanText(raw).replace(/d$/i, ""));
    return Number.isInteger(n) && n > 0 && n <= 1000 ? String(n) : null;
  }
  if (list.startsWith("count")) {
    const n = Number(cleanText(raw));
    return Number.isFinite(n) && n > 0 && n <= 10000 && oneDecimal(n) ? String(round1(n)) : null;
  }
  const t = cleanText(raw, 40);
  if (!t || !/[a-z]/i.test(t)) return null;
  return t.replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase());
}

/** A fabric nobody could name the fibres of yet. Several customers' goods may stand on it, so it is never filled in later: the fabric test moves the goods. */
export const fibresUnknown = (s: MaterialSpec | null | undefined) => !!s && s.type === "fabric" && s.lycra == null && !s.fibres.length;

const pick = (list: string[], v: unknown) => list.find(x => lower(x) === lower(cleanText(v))) ?? null;

/** Fibres highest share first (name order on ties or with no shares), so entry order never changes the name. */
const sortFibres = (f: Fibre[]) => [...f].sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0) || a.fibre.localeCompare(b.fibre));
const POS_ORDER: Record<string, number> = { face: 0, tie: 1, loop: 2 };
const sortYarns = (y: Yarn[]) => [...y].sort((a, b) =>
  (POS_ORDER[a.position ?? ""] ?? 3) - (POS_ORDER[b.position ?? ""] ?? 3) || a.count - b.count || a.system.localeCompare(b.system) || (a.ply ?? 0) - (b.ply ?? 0)
  || String(a.spinning ?? "").localeCompare(String(b.spinning ?? "")) || String(a.style ?? "").localeCompare(String(b.style ?? "")));

/** Fibre rows checked against the list: each once, and a share for every fibre (adding up to 100) or for none. */
export function parseFibres(raw: any, list: string[]): { fibres: Fibre[] } | { error: string } {
  const fibres: Fibre[] = [];
  for (const f of Array.isArray(raw) ? raw : []) {
    if (blank(f?.fibre) && blank(f?.pct)) continue;
    const name = pick(list, f?.fibre);
    if (!name) return { error: "Pick each fibre from the list." };
    if (fibres.some(x => x.fibre === name)) return { error: `${name} is listed twice.` };
    let pct: number | null = null;
    if (!blank(f?.pct)) {
      const n = Number(f.pct);
      if (!Number.isFinite(n) || n <= 0 || n > 100 || !oneDecimal(n)) return { error: `The share of ${name} must be above 0, up to 100, with at most one decimal.` };
      pct = round1(n);
    }
    fibres.push({ fibre: name, pct });
  }
  const shares = fibres.filter(f => f.pct != null);
  if (shares.length && shares.length !== fibres.length) return { error: "Give a percentage for every fibre, or for none." };
  if (shares.length) {
    const total = round1(shares.reduce((a, f) => a + (f.pct as number), 0));
    if (total !== 100) return { error: `The fibre percentages add up to ${total}. They must add up to 100.` };
  }
  return { fibres: sortFibres(fibres) };
}

export type Parsed = { spec: MaterialSpec } | { error: string };

/** Checks an untrusted body against the lists and writes it the one canonical way. */
export function parseSpec(raw: any, lists: Lists): Parsed {
  const type: MaterialType | null = raw?.type === "fabric" || raw?.type === "trim" ? raw.type : null;
  if (!type) return { error: "Pick the type: fabric or trim." };
  const structure = pick(type === "fabric" ? lists.structure : lists.trim, raw?.structure);
  if (!structure) return { error: type === "fabric" ? "Pick the construction." : "Pick the kind of trim." };
  const spec: MaterialSpec = { type, structure, ribRatio: null, lycra: null, sizeMm: null, fibres: [], yarns: [], lycraDenier: null };

  if (isRib(spec)) {
    spec.ribRatio = pick(lists.ribRatio, normaliseRatio(raw?.ribRatio));
    if (!spec.ribRatio) return { error: "Pick the rib ratio." };
  }

  const parsedFibres = parseFibres(raw?.fibres, lists.fibre);
  if ("error" in parsedFibres) return parsedFibres;
  const fibres = parsedFibres.fibres, shares = fibres.filter(f => f.pct != null);
  spec.fibres = fibres;

  if (type === "fabric") {
    const hasElastane = fibres.some(f => f.fibre === "Elastane");
    // The fibres answer it. Records from before they did may still say yes or no on their own.
    if (!fibres.length && typeof raw?.lycra !== "boolean" && raw?.fibresUnknown !== true) return { error: "Pick what it is made of, or Not sure yet." };
    spec.lycra = hasElastane || raw?.lycra === true ? true : fibres.length || raw?.lycra === false ? false : null;
    if (spec.lycra && shares.length && !hasElastane) return { error: "This fabric is on file as having elastane. Add Elastane to the percentages." };
  }

  if (!blank(raw?.sizeMm) && hasSize(spec)) {
    const n = Number(raw.sizeMm);
    if (!Number.isFinite(n) || n <= 0 || n > 1000 || !oneDecimal(n)) return { error: "The size must be in mm, with at most one decimal." };
    spec.sizeMm = round1(n);
  }

  const yarns: Yarn[] = [];
  for (const y of Array.isArray(raw?.yarns) ? raw.yarns : []) {
    if (blank(y?.count) && !y?.position && !y?.spinning && !y?.style) continue;
    const count = Number(y?.count);
    if (!Number.isFinite(count) || count <= 0 || count > 10000 || !oneDecimal(count)) return { error: "Every yarn line needs a count above 0." };
    const system = COUNT_SYSTEMS.find(x => x.value === y?.system)?.value;
    if (!system) return { error: "Pick the count system for every yarn." };
    if (!lists[COUNT_LIST[system]].includes(String(round1(count)))) return { error: "Pick each yarn count from the list." };
    let ply: number | null = null;
    if (usesPly(system)) {
      ply = blank(y?.ply) ? 1 : Number(y.ply);
      if (![1, 2, 3].includes(ply)) return { error: "Ply must be 1, 2 or 3." };
    }
    const position = hasPositions(spec) ? POSITIONS.find(x => x.value === y?.position)?.value ?? null : null;
    if (position && yarns.some(x => x.position === position)) return { error: `Only one yarn can be the ${position} yarn.` };
    yarns.push({
      count: round1(count), system, ply, position,
      spinning: SPINNING.find(x => x.value === y?.spinning)?.value ?? null,
      style: STYLES.find(x => x.value === y?.style)?.value ?? null,
    });
  }
  if (yarns.length > 6) return { error: "A material can list up to six yarns." };
  spec.yarns = sortYarns(yarns);

  if (!blank(raw?.lycraDenier) && spec.lycra) {
    const d = pick(lists.lycraDenier, String(raw.lycraDenier).replace(/d$/i, ""));
    if (!d) return { error: "Pick the Lycra denier from the list." };
    spec.lycraDenier = Number(d);
  }
  return { spec };
}

const label = (list: { value: string; label: string }[], v: string | null | undefined) => list.find(x => x.value === v)?.label ?? "";

export function yarnText(y: Yarn): string {
  const base = y.system === "ne" ? `${y.count}/${y.ply ?? 1}`
    : y.system === "nm" ? `${y.count}/${y.ply ?? 1} Nm`
    : y.system === "denier" ? `${y.count}D` : `${y.count} dtex`;
  return [base, label(POSITIONS, y.position), label(SPINNING, y.spinning), label(STYLES, y.style)].filter(Boolean).join(" ");
}

/** The item's name, built from the picks. Everything that separates two records shows in it. */
export function specName(s: MaterialSpec): string {
  let head = isRib(s) ? `${s.structure} ${s.ribRatio}` : s.structure;
  if (s.sizeMm != null) head += ` ${s.sizeMm} mm`;
  const parts = [head];
  if (s.lycra && !s.fibres.some(f => f.fibre === "Elastane")) parts.push("Lycra");
  if (s.fibres.length) {
    parts.push(s.fibres[0].pct != null ? s.fibres.map(f => `${f.pct}% ${f.fibre}`).join(" ") : s.fibres.map(f => f.fibre).join(" / "));
  }
  if (fibresUnknown(s)) parts.push("fibres not known");
  const yarns = s.yarns.map(yarnText);
  if (s.lycraDenier != null) yarns.push(`${s.lycraDenier}D`);
  if (yarns.length) parts.push(yarns.join(" + "));
  return parts.join(" · ").slice(0, 255);
}

/** One string per distinct set of picks; a unique index on it stops an exact repeat, even from two saves at once. */
export function specKey(s: MaterialSpec): string {
  return JSON.stringify([
    s.type, s.structure, s.ribRatio ?? "", s.lycra ?? "", s.sizeMm ?? "",
    s.fibres.map(f => [f.fibre, f.pct ?? ""]),
    s.yarns.map(y => [y.count, y.system, y.ply ?? "", y.position ?? "", y.spinning ?? "", y.style ?? ""]),
    s.lycraDenier ?? "",
  ]).toLowerCase();
}

const clash = (x: unknown, y: unknown) => !blank(x) && !blank(y) && x !== y;

/** "differs": two materials. "same": an exact repeat. "maybe": nothing filled on both disagrees, but one says more than the other. */
export function compareSpecs(a: MaterialSpec, b: MaterialSpec): "same" | "maybe" | "differs" {
  if (specKey(a) === specKey(b)) return "same";
  if (a.type !== b.type || a.structure !== b.structure || (a.ribRatio ?? "") !== (b.ribRatio ?? "") || (a.lycra ?? "") !== (b.lycra ?? "")) return "differs";
  if (clash(a.sizeMm, b.sizeMm) || clash(a.lycraDenier, b.lycraDenier)) return "differs";
  if (a.fibres.length && b.fibres.length) {
    const names = (s: MaterialSpec) => s.fibres.map(f => f.fibre).sort().join("|");
    if (names(a) !== names(b)) return "differs";
    if (a.fibres.some(f => clash(f.pct, b.fibres.find(g => g.fibre === f.fibre)?.pct))) return "differs";
  }
  if (a.yarns.length && b.yarns.length) {
    const counts = (s: MaterialSpec) => s.yarns.map(y => `${y.count}|${y.system}|${y.ply ?? ""}`).sort().join(",");
    if (counts(a) !== counts(b)) return "differs";
    // Lines with the same count pair up; a position, spinning or style given on both and different separates them.
    const left = [...b.yarns];
    for (const y of a.yarns) {
      const i = left.findIndex(z => z.count === y.count && z.system === y.system && z.ply === y.ply
        && !clash(y.position, z.position) && !clash(y.spinning, z.spinning) && !clash(y.style, z.style));
      if (i < 0) return "differs";
      left.splice(i, 1);
    }
  }
  return "maybe";
}

/**
 * Once a material is in use, what is filled stays; blanks may be filled once. Returns why `next` is not allowed over `prev`,
 * or null when it only adds detail.
 */
export function lockViolation(prev: MaterialSpec, next: MaterialSpec): string | null {
  const locked = (what: string) => `This material is already in use, so its ${what} cannot change. Create a new material and make this one Inactive.`;
  if (prev.type !== next.type) return locked("type");
  if (prev.structure !== next.structure) return locked("structure");
  if ((prev.ribRatio ?? "") !== (next.ribRatio ?? "")) return locked("rib ratio");
  if (fibresUnknown(prev) && !fibresUnknown(next)) return "Goods already stand on this fabric, and they may not all be the same. Test each one: the fabric test moves it to the right fabric.";
  if ((prev.lycra ?? "") !== (next.lycra ?? "")) return locked("elastane");
  if (prev.sizeMm != null && prev.sizeMm !== next.sizeMm) return locked("size");
  if (prev.lycraDenier != null && prev.lycraDenier !== next.lycraDenier) return locked("Lycra denier");
  if (prev.fibres.length) {
    const names = (s: MaterialSpec) => s.fibres.map(f => f.fibre).sort().join("|");
    // A Lycra fabric whose shares were never given may name its Elastane when they are: without it the shares cannot be filled at all.
    const addsElastane = prev.lycra === true && prev.fibres.every(f => f.pct == null) && !prev.fibres.some(f => f.fibre === "Elastane")
      && next.fibres.every(f => f.pct != null) && names(next) === [...prev.fibres.map(f => f.fibre), "Elastane"].sort().join("|");
    if (names(prev) !== names(next) && !addsElastane) return locked("fibres");
    if (prev.fibres.some(f => f.pct != null && f.pct !== next.fibres.find(g => g.fibre === f.fibre)?.pct)) return locked("fibre percentages");
  }
  if (prev.yarns.length) {
    if (prev.yarns.length !== next.yarns.length) return locked("yarns");
    const left = [...next.yarns];
    // The most detailed lines claim their match first, so a blank line cannot take another line's partner.
    const filled = (y: Yarn) => [y.position, y.spinning, y.style].filter(Boolean).length;
    for (const y of [...prev.yarns].sort((a, b) => filled(b) - filled(a))) {
      const i = left.findIndex(z => z.count === y.count && z.system === y.system && z.ply === y.ply
        && (!y.position || y.position === z.position) && (!y.spinning || y.spinning === z.spinning) && (!y.style || y.style === z.style));
      if (i < 0) return locked("yarns");
      left.splice(i, 1);
    }
  }
  return null;
}

export const MAX_ALIASES = 100;

/** "Also known as": tidied, no repeats whatever the capitals. The cap is high so merged and completed records lose no old name. */
export function normaliseAliases(raw: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of Array.isArray(raw) ? raw : []) {
    const t = cleanText(v);
    if (!t || seen.has(lower(t))) continue;
    seen.add(lower(t));
    out.push(t);
  }
  return out.slice(0, MAX_ALIASES);
}
