import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * The admin portal is dark inside an app shell that defaults to Light. It once
 * kept its own copy of the dark tokens; --card-bg was added to globals.css later,
 * the copy missed it, and every admin card rendered white under near-white text.
 */
const read = (p: string) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");
const css = read("app/globals.css");
const layout = read("app/(app)/admin/layout.tsx");

const tokensOf = (selector: RegExp) =>
  new Set([...css.matchAll(selector)].flatMap((m) => [...m[1].matchAll(/(--[\w-]+):/g)].map((t) => t[1])));

describe("admin portal theme", () => {
  it("opts into the dark theme on its own wrapper", () => {
    expect(layout).toMatch(/<div data-theme="dark" className="pa-admin /);
  });

  it("restores every token the light theme changes", () => {
    const light = tokensOf(/^\[data-theme="light"\] \{([\s\S]*?)^\}/gm);
    const dark = tokensOf(/^:root,\n\[data-theme="dark"\] \{([\s\S]*?)^\}/gm);
    expect(light.has("--card-bg")).toBe(true);
    expect([...light].filter((t) => !dark.has(t))).toEqual([]);
  });

  it("keeps no private copy of the text palette", () => {
    expect(layout).not.toMatch(/--st-\d+:|--c-white:/);
  });
});
