/**
 * The same two curves under each light a buyer may use (pure). Two cloths dyed with different dyes can match in daylight and differ under shop
 * light (metamerism), which a buyer finds in the store. Said as a warning: the swatch under the lamp decides.
 */
import { LIGHT_WEIGHTS, type OtherLight } from "@/lib/dyeing/light-tables";
import { cmcDiff, diffWords, labFrom, labOf, type Lab } from "@/lib/dyeing/colour-reading";

export type LightKey = "D65" | OtherLight;
/** What is worked out, in the order it is shown. UV is not here: a curve cannot say how cloth glows under it. */
export const COMPARED: { key: LightKey; label: string }[] = [
  { key: "D65", label: "Daylight (D65)" }, { key: "TL84", label: "Shop light (TL84)" }, { key: "CWF", label: "Cool white shop light (CWF)" }, { key: "A", label: "Home bulb (A)" },
];
export type LightDiff = { key: LightKey; de: number; words: string };
/** Used when the buyer gave no tolerance: the usual limit in the trade. */
export const USUAL_LIMIT = 1;

export function labUnder(r: readonly number[], light: LightKey): Lab {
  if (light === "D65") return labOf(r as number[]);
  const w = LIGHT_WEIGHTS[light], of = (at: (i: number) => number) => w.map(row => row.reduce((s, v, i) => s + v * at(i), 0));
  return labFrom(of(i => r[i] / 100), of(() => 1));
}

/** How far the lab dip is from its standard under every light, or nothing when a curve is missing. */
export function underLights(standard: readonly number[] | undefined, dip: readonly number[] | undefined): LightDiff[] {
  if (!standard?.length || standard.length !== dip?.length) return [];
  return COMPARED.map(({ key }) => {
    const d = cmcDiff(labUnder(standard, key), labUnder(dip, key));
    return { key, de: Math.round(d.de * 100) / 100, words: diffWords(d) };
  });
}

/** The lights where a dip that is right in daylight goes wrong. None when daylight itself is over the limit: that is said on its own. */
export function changesUnder(lights: LightDiff[], tolerance: number | null | undefined): LightDiff[] {
  const limit = tolerance ?? USUAL_LIMIT, day = lights.find(l => l.key === "D65");
  return day && day.de <= limit ? lights.filter(l => l.de > limit) : [];
}
export const lightLabel = (key: LightKey) => COMPARED.find(l => l.key === key)!.label;
