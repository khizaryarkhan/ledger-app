/**
 * Colour memory (pure): given a colour that is wanted, which colours this dye house has already dyed are worth starting from, and why.
 *
 * It ranks and says its reason; it never picks a formula. Two people should be able to read why a colour is in the list, so there is no
 * score: each match is one of the kinds below, and within a kind the nearest reading comes first.
 */

import { cmcDiff, diffWords, type Lab } from "@/lib/dyeing/colour-reading";
import type { Fibre } from "@/lib/dyeing/material-spec";
import { depthFits, isNumbered } from "@/lib/dyeing/shades";

export type ColourNumber = { standard: string; code: string };
type Asked = { partyId: string | null; shadeId: string | null; itemId: string | null; fibres: Fibre[] | null; colour: string | null; depth: string | null; number: ColourNumber | null; lab: Lab | null; viewing: string | null };
export type Wanted = Asked;
export type Remembered = Asked & { key: string; shadeId: string; itemId: string; formulaId: string; on: string; /** The customer withdrew it, or it never came out right: worth knowing, not worth leading with. */ doubtful?: boolean };

export type FabricFit = "same" | "alike" | "other" | "unknown";
export type MatchKind = "done" | "reading" | "number" | "shade" | "family" | "guide";
export type ColourMatch<E extends Remembered = Remembered> = { entry: E; kind: MatchKind; fabric: FabricFit; de: number | null; words: string | null; otherSetup: boolean };

/** CMC 2:1. At 1 a textile match is commonly accepted; the two wider steps are ours, for "adjust it" and "still a head start". */
export const VERY_CLOSE = 1, CLOSE = 2, HEAD_START = 5;
/** Blends whose fibres differ by no more than this many points take dye much the same. */
const BLEND_POINTS = 10;

/** Elastane is left out: it is hardly dyed, so cotton with 5% elastane is dyed as cotton. */
const dyed = (fibres: Fibre[] | null) => (fibres ?? []).filter(f => !/^(elastane|spandex|lycra)$/i.test(f.fibre.trim()));

export function fabricFit(a: Pick<Asked, "itemId" | "fibres">, b: Pick<Asked, "itemId" | "fibres">): FabricFit {
  if (a.itemId && a.itemId === b.itemId) return "same";
  const x = dyed(a.fibres), y = dyed(b.fibres);
  if (!x.length || !y.length) return "unknown";
  const shares = (l: Fibre[]) => { const total = l.reduce((s, f) => s + (f.pct ?? 0), 0); return new Map(l.map(f => [f.fibre.trim().toLowerCase(), f.pct == null || !total ? null : (f.pct / total) * 100])); };
  const p = shares(x), q = shares(y);
  if (p.size !== q.size || [...p.keys()].some(k => !q.has(k))) return "other";
  if (p.size === 1) return "alike";
  // The same fibres in unknown shares may be a very different blend.
  if ([...p.values(), ...q.values()].some(v => v === null)) return "unknown";
  return [...p].every(([k, v]) => Math.abs(v! - q.get(k)!) <= BLEND_POINTS) ? "alike" : "other";
}

const plain = (s: string) => s.toLowerCase().replace(/[\s-]/g, "");
/** A Pantone or RAL number means one colour to everybody. A buyer's own number, or one written on a swatch, only means it within that customer. */
export function sameNumber(a: Asked, b: Asked): boolean {
  if (!a.number || !b.number || a.number.standard !== b.number.standard || !plain(a.number.code) || plain(a.number.code) !== plain(b.number.code)) return false;
  return isNumbered(a.number.standard) || (!!a.partyId && a.partyId === b.partyId);
}

/** Known by its name or number, but it reads as clearly another colour: the name is to be doubted, not trusted. */
export const readsOtherwise = (m: Pick<ColourMatch, "kind" | "de">) => ["done", "number", "shade"].includes(m.kind) && m.de != null && m.de > HEAD_START;

const DOUBTFUL = 8;   // past every other place, so nothing that worked stands below it
const rank = (m: ColourMatch) => (m.entry.doubtful ? DOUBTFUL : 0) + place(m);
const place = (m: ColourMatch) => {
  if (m.kind === "guide") return 20;   // it cannot be started from, so it never stands above one that can
  if (readsOtherwise(m)) return 5;
  if (m.kind === "done") return 0;
  if (m.kind === "reading") return m.de! <= VERY_CLOSE ? 1 : m.de! <= CLOSE ? 2 : 4;
  if (m.kind === "number") return 3;
  return m.kind === "shade" ? 3.5 : 6;
};

function matchOne<E extends Remembered>(w: Wanted, e: E): ColourMatch<E> | null {
  const fabric = fabricFit(w, e), usable = fabric !== "other";
  const diff = w.lab && e.lab ? cmcDiff(w.lab, e.lab) : null, de = diff ? Math.round(diff.de * 100) / 100 : null;
  const of = (kind: MatchKind): ColourMatch<E> => ({
    entry: e, kind, fabric, de, words: diff ? diffWords(diff) : null,
    otherSetup: !!diff && !!w.viewing && !!e.viewing && w.viewing.toLowerCase() !== e.viewing.toLowerCase(),
  });
  const shade = !!w.shadeId && w.shadeId === e.shadeId, number = sameNumber(w, e);
  if (shade && fabric === "same") return of("done");
  if (usable && de !== null && de <= HEAD_START) return of("reading");
  if (usable && number) return of("number");
  if (usable && shade) return of("shade");
  if (shade || number) return of("guide");
  // Words only, so only when nothing was measured: a reading that says "far apart" is believed over two people both calling it navy.
  if (usable && de === null && !!w.colour && w.colour === e.colour && (depthFits(w.depth, e.depth) || depthFits(e.depth, w.depth))) return of("family");
  return null;
}

export function matchColours<E extends Remembered>(wanted: Wanted, memory: E[], limit = 8): ColourMatch<E>[] {
  const fit: Record<FabricFit, number> = { same: 0, alike: 1, unknown: 2, other: 3 };
  const seen = new Set<string>();
  return memory.map(e => matchOne(wanted, e)).filter((m): m is ColourMatch<E> => !!m)
    .sort((a, b) => rank(a) - rank(b) || (a.de ?? 99) - (b.de ?? 99) || fit[a.fabric] - fit[b.fabric] || b.entry.on.localeCompare(a.entry.on))
    // One shade and formula used on a body and its rib is one thing to start from: the nearer fabric speaks for it.
    .filter(m => { const k = `${m.entry.shadeId}|${m.entry.formulaId}`; return seen.has(k) ? false : !!seen.add(k); })
    .slice(0, limit);
}

/** The reason a colour is in the list, in the words of the lab. */
export function whyMatched(m: Pick<ColourMatch, "kind" | "de">): string {
  if (readsOtherwise(m)) return m.kind === "number" ? "Same colour number, but it reads differently: check the swatch" : "The same colour, but it reads differently: check the swatch";
  switch (m.kind) {
    case "done": return "You did this before: same colour, same fabric";
    case "reading": return m.de! <= VERY_CLOSE ? "Reads as the same colour" : m.de! <= CLOSE ? "Reads very near" : "Reads near enough to start from";
    case "number": return "Same colour number";
    case "shade": return "The same colour on another fabric";
    case "family": return "Same basic colour and depth. Nothing was measured";
    case "guide": return "A guide only: this was a different fibre";
  }
}
export const FABRIC_NOTE: Record<FabricFit, string | null> = { same: "Same fabric", alike: "Same fibres", other: "Different fibres: the dyes may not suit", unknown: "Compare the fabric yourself: its fibres are not on record" };
