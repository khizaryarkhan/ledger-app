/**
 * The "floor" login (a shared tablet that only works the Floor station) must reach the station's own
 * actions and nothing else. requireOrg() refuses it unless a handler passes allowFloor, so this list IS
 * what a floor login can do. Adding a route here is a decision, not a side effect.
 */

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { FLOOR_HOME, isFloorPage } from "@/lib/floor";

const ROOT = join(__dirname, "..");
const API = join(ROOT, "app", "api");

function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...routeFiles(p));
    else if (/^route\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

const rel = (p: string) => relative(API, p).split(sep).join("/");
const src = (p: string) => readFileSync(p, "utf8");

/** Route file -> the HTTP methods a floor login may call. */
const ALLOWED: Record<string, string[]> = {
  "production/batches/route.ts": ["GET"],
  "production/batches/[id]/route.ts": ["PATCH"],
  // The checks shown when the station presses Start, and recording the clean-down. No money in either.
  "production/batches/[id]/preflight/route.ts": ["GET", "POST"],
  // Working the batch at the station: shade, top-ups, drain and route steps. No costs are sent.
  "production/batches/[id]/finishing/route.ts": ["GET", "POST"],
  "production/batches/[id]/complete/route.ts": ["POST"],
  "production/batches/[id]/checks/route.ts": ["POST"],
  "production/batches/[id]/ingredients/route.ts": ["GET", "PUT"],
  "production/batches/[id]/weigh-out/route.ts": ["GET"],
  "production/loss-tolerances/route.ts": ["GET"],
  "production/downtime/route.ts": ["POST"],
};

/** The methods of a route file whose handler opts floor logins in. */
function floorMethods(code: string): string[] {
  return code.split(/(?=export async function )/)
    .filter((block) => /allowFloor: true/.test(block))
    .map((block) => block.match(/^export async function (\w+)/)?.[1] ?? "?");
}

describe("floor login boundary", () => {
  it("requireOrg refuses the floor role unless the handler opts in", () => {
    const api = src(join(ROOT, "lib", "api.ts"));
    expect(api).toMatch(/role === FLOOR_ROLE && \(!opts\.allowFloor \|\| \(session\.user as any\)\.via === "mcp"\)/);
    // Group reports do not go through requireOrg().
    expect(api.slice(api.indexOf("export async function requireGroupScope"))).toMatch(/u\?\.role === FLOOR_ROLE/);
  });

  it("only the station's own actions opt in", () => {
    const actual = Object.fromEntries(
      routeFiles(API).map((f) => [rel(f), floorMethods(src(f))] as const).filter(([, m]) => m.length),
    );
    expect(actual).toEqual(ALLOWED);
  });

  it("a floor login can start a batch but not cancel it, and is told no costs", () => {
    expect(src(join(API, "production/batches/[id]/route.ts"))).toMatch(/role === FLOOR_ROLE && to !== "Running"/);
    expect(src(join(API, "production/batches/[id]/complete/route.ts"))).toMatch(/serviceCost: null/);
    expect(src(join(API, "production/batches/[id]/ingredients/route.ts"))).toMatch(/cost: null, docNumber: null/);
  });

  it("the browser is kept to the station and its print sheet", () => {
    expect(isFloorPage(FLOOR_HOME)).toBe(true);
    expect(isFloorPage("/print/weigh-out/abc")).toBe(true);
    for (const p of ["/dashboard", "/supply-chain/loads", "/floorx", "/print/invoice/abc"]) expect(isFloorPage(p), p).toBe(false);
  });
});
