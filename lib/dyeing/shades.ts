/**
 * Shade records (pure): one per exporter colour. No colour list, names or colour values ship with the app:
 * people type codes from their own book.
 */

export const DEPTHS = ["light", "medium", "dark"] as const;
export type Depth = (typeof DEPTHS)[number];
/** The plain colour, apart from the name a customer gives the shade: what a price list, a search and a report can group by. */
export const COLOURS = ["white", "black", "grey", "navy", "blue", "turquoise", "green", "yellow", "orange", "red", "pink", "purple", "brown", "beige"] as const;
export const SUFFIXES = ["TCX", "TPG", "TSX"] as const;
/** The standards a colour is called out in. Names only: no colour list or value is shipped. */
export const COLOUR_STANDARDS: { value: string; label: string }[] = [
  { value: "pantone", label: "Pantone" }, { value: "coloro", label: "Coloro" }, { value: "archroma", label: "Archroma" },
  { value: "scotdic", label: "SCOTDIC" }, { value: "csi", label: "CSI" }, { value: "ral", label: "RAL" }, { value: "ncs", label: "NCS" },
  { value: "buyer", label: "Buyer's standard" }, { value: "swatch", label: "Customer's swatch" }, { value: "lab_dip", label: "Approved lab dip" },
  { value: "other", label: "Other" },
];

/** One line saying what the colour is matched to, e.g. "Pantone 19-4024 TCX" or "Coloro 130-20-15". */
export function colourRef(s: { pantoneCode?: string | null; pantoneSuffix?: string | null; matchAgainst?: string | null; colorRef?: string | null }): string | null {
  const pantone = s.pantoneCode ? `Pantone ${s.pantoneCode}${s.pantoneSuffix ? ` ${s.pantoneSuffix}` : ""}` : null;
  const name = COLOUR_STANDARDS.find(m => m.value === s.matchAgainst)?.label;
  const other = name && s.matchAgainst !== "pantone" ? [name, s.colorRef].filter(Boolean).join(" ") : s.colorRef ?? null;
  // The same number typed as both the Pantone code and the reference is said once.
  const plain = (v: string | null) => (v ?? "").toLowerCase().replace(/pantone|\s/g, "");
  const again = !!s.pantoneCode && [plain(pantone), plain(s.pantoneCode)].includes(plain(other));
  return [pantone, again ? null : other].filter(Boolean).join(" · ") || (name ?? null);
}
export const SHADE_IMPORT_MAX = 500;

export type Shade = { name: string; colour: string | null; depth: string; pantoneCode: string | null; pantoneSuffix: string | null; matchAgainst: string | null; colorRef: string | null };

const clean = (v: unknown) => String(v ?? "").replace(/\s+/g, " ").trim();

/** Two names that differ only in capitals and spaces are one shade. */
export const shadeKey = (name: unknown) => clean(name).replace(/ /g, "").toLowerCase();

export function readShade(input: Record<string, unknown> | null | undefined): Shade {
  return {
    name: clean(input?.name),
    colour: clean(input?.colour).toLowerCase() || null,
    depth: clean(input?.depth).toLowerCase(),
    pantoneCode: clean(input?.pantoneCode) || null,
    pantoneSuffix: clean(input?.pantoneSuffix).toUpperCase() || null,
    matchAgainst: clean(input?.matchAgainst) || null,
    colorRef: clean(input?.colorRef) || null,
  };
}

export function shadeError(s: Shade): string | null {
  if (!s.name) return "Give the shade a name.";
  if (s.name.length > 80) return "Keep the shade name under 80 characters.";
  if (!DEPTHS.includes(s.depth as Depth)) return "Choose the depth: Light, Medium or Dark.";
  if (s.colour && !(COLOURS as readonly string[]).includes(s.colour)) return `Choose the colour from the list: ${COLOURS.join(", ")}.`;
  if (s.pantoneCode && !/^\d{2}-\d{4}$/.test(s.pantoneCode)) return "Write the Pantone code as NN-NNNN, for example 19-4024.";
  if (s.pantoneSuffix && !(SUFFIXES as readonly string[]).includes(s.pantoneSuffix)) return "The Pantone suffix is TCX, TPG or TSX.";
  if (s.pantoneSuffix && !s.pantoneCode) return "A Pantone suffix needs a code.";
  if (s.matchAgainst && !COLOUR_STANDARDS.some(m => m.value === s.matchAgainst)) return "Choose the colour standard from the list.";
  if (s.colorRef && s.colorRef.length > 64) return "Keep the reference number under 64 characters.";
  return null;
}

/** Edits between two words, a swapped pair counting as one. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

/** Names close enough to `name` to ask "did you mean?". The same name is not listed: it is refused. */
export function nearShades<T extends { name: string }>(name: string, all: readonly T[]): T[] {
  const key = shadeKey(name);
  if (key.length < 4) return [];
  const allowed = key.length >= 8 ? 2 : 1;
  return all.filter(s => {
    const other = shadeKey(s.name);
    // Numbered shades (Navy 1, Navy 2) are different colours, not typos.
    return other !== key && other.replace(/\D/g, "") === key.replace(/\D/g, "") && distance(key, other) <= allowed;
  });
}

const DEPTH_WORDS: Record<string, Depth> = { l: "light", light: "light", m: "medium", med: "medium", medium: "medium", d: "dark", dark: "dark" };

/** Rows pasted from a spreadsheet: name, depth, code, suffix, standard, reference, colour. A line that cannot be read is reported, never guessed. */
export function parseShadeList(text: string): { rows: { line: number; shade: Shade }[]; problems: { line: number; message: string }[] } {
  const rows: { line: number; shade: Shade }[] = [], problems: { line: number; message: string }[] = [];
  const seen = new Set<string>();
  const lines = String(text ?? "").split(/\r?\n/);
  let first = true;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    const cells = raw.split(raw.includes("\t") ? "\t" : raw.includes(";") ? ";" : ",").map(c => c.trim().replace(/^"(.*)"$/, "$1"));
    if (first) { first = false; if (/^(colou?r|name|shade)/i.test(cells[0] ?? "") && /depth/i.test(cells[1] ?? "")) continue; }
    const n = i + 1;
    if (rows.length >= SHADE_IMPORT_MAX) { problems.push({ line: n, message: `Only the first ${SHADE_IMPORT_MAX} rows are read at once. Split the list.` }); break; }
    const [name, depth, code, suffix, standard, reference, colour] = cells;
    const known = COLOUR_STANDARDS.find(m => [m.value, m.label.toLowerCase()].includes(String(standard ?? "").toLowerCase()));
    const shade = readShade({ name, colour, depth: DEPTH_WORDS[String(depth ?? "").toLowerCase()] ?? depth, pantoneCode: code, pantoneSuffix: suffix, matchAgainst: known?.value ?? standard, colorRef: reference });
    const why = shadeError(shade);
    if (why) { problems.push({ line: n, message: why }); continue; }
    const key = shadeKey(shade.name);
    if (seen.has(key)) { problems.push({ line: n, message: `"${shade.name}" is on the list twice.` }); continue; }
    seen.add(key);
    rows.push({ line: n, shade });
  }
  return { rows, problems };
}
