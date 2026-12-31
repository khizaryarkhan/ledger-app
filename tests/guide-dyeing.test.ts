import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GUIDE_ICON_NAMES } from "@/components/guide";
import { DYEING_GUIDE } from "@/lib/guide-dyeing";

const ROOT = join(__dirname, ".."), text = JSON.stringify(DYEING_GUIDE);
const files = (dir: string): string[] => readdirSync(dir).flatMap(n => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : []; });

describe("dyehouse guide", () => {
  it("has the eleven tasks, each with an icon that exists", () => {
    expect(DYEING_GUIDE.sections).toHaveLength(11);
    for (const s of DYEING_GUIDE.sections) expect(GUIDE_ICON_NAMES).toContain(s.icon);
  });
  it("every link opens a real screen", () => {
    const links = [...text.matchAll(/href=\\"([^"\\?]+)/g)].map(m => m[1]);
    expect(links.length).toBeGreaterThan(10);
    for (const l of links) expect(existsSync(join(ROOT, "app", "(app)", l, "page.tsx")), l).toBe(true);
  });
  it("names buttons that are really on screen", () => {
    const code = [...files(join(ROOT, "components")), join(ROOT, "lib/dyeing/job-flow.ts")].map(f => readFileSync(f, "utf8")).join("\n");
    for (const b of ["Receive a sample", "Test the fabric", "Not known yet", "Record a lab dip", "Read the swatch", "Start from this", "Customer window", "Saves it", "Move it", "Change places", "Send me this every morning", "Copy the link", "Weighing sheet", "Record the answer", "Colour reading", "New order", "Receive goods", "Does it look like the approved fabric?", "Make the dye lot", "Plan batches", "Drain the bath", "Record return", "Who caused it", "Plan batch", "Loss tolerance", "Raise a claim", "Deliver to the customer", "New delivery", "Prices", "Also good for"]) {
      expect(text, b).toContain(b); expect(code, b).toContain(b);
    }
  });
});
