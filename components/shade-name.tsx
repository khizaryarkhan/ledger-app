/**
 * A shade shown with a dot of its colour and depth, so a list can be read by eye. The dot is the plain colour (navy, dark), never the
 * shade itself: no screen can stand in for a swatch, and the title says so.
 */
import { COLOURS } from "@/lib/dyeing/shades";

/** Extra dark has no tone of its own here: it is the dark one, a shade deeper. */
type Tones = [light: string, medium: string, dark: string];
const deeper = (hex: string) => `#${[1, 3, 5].map(i => Math.round(parseInt(hex.slice(i, i + 2), 16) * 0.6).toString(16).padStart(2, "0")).join("")}`;
const TONES: Record<(typeof COLOURS)[number], Tones> = {
  white: ["#ffffff", "#f6f5f0", "#e9e7df"], black: ["#4a4a4d", "#2b2b2e", "#111113"], grey: ["#c9ccd1", "#8d9299", "#555a61"],
  navy: ["#4d6391", "#2b3f6b", "#16233f"], blue: ["#9cc3ee", "#3f7fd0", "#1d4a94"], turquoise: ["#96dcd9", "#2fa9ab", "#136c73"],
  green: ["#a5d3a4", "#4b9a56", "#1f5a34"], yellow: ["#f8e89a", "#edc631", "#b98c10"], orange: ["#f8c092", "#ec8433", "#b0520f"],
  red: ["#ee9a94", "#cf3a3a", "#871d24"], pink: ["#f7c9d9", "#e57fa7", "#b23c70"], purple: ["#cbb4e4", "#8a5fbf", "#4d2f7d"],
  brown: ["#bf9b7c", "#875b3c", "#4c2f1d"], beige: ["#efe4d1", "#d6c2a0", "#a98f67"],
};
const AT: Record<string, 0 | 1 | 2> = { light: 0, medium: 1, dark: 2 };

export function shadeTone(colour: string | null | undefined, depth: string | null | undefined): string | null {
  const tones = colour ? TONES[colour as keyof typeof TONES] : undefined;
  return tones ? depth === "extra dark" ? deeper(tones[2]) : tones[AT[depth ?? "medium"] ?? 1] : null;
}

export function ShadeDot({ colour, depth, size = 12 }: { colour?: string | null; depth?: string | null; size?: number }) {
  const tone = shadeTone(colour, depth);
  return (
    <span aria-hidden title={tone ? `${depth ?? ""} ${colour}. The basic colour, not the exact one.`.trim() : "No basic colour set"}
      className={`inline-block shrink-0 rounded-full border ${tone ? "border-stone-600" : "border-dashed border-stone-500"}`}
      style={{ width: size, height: size, backgroundColor: tone ?? "transparent" }} />
  );
}

export function ShadeName({ name, colour, depth, size }: { name: string; colour?: string | null; depth?: string | null; size?: number }) {
  return <span className="inline-flex max-w-full items-center gap-1.5"><ShadeDot colour={colour} depth={depth} size={size} /><span className="min-w-0 break-words">{name}</span></span>;
}
