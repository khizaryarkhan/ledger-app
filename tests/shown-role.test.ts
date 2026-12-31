import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { shownRole } from "@/lib/roles";

describe("the role a screen goes by", () => {
  it("is the one held in this organisation now, not the one from signing in", () => {
    expect(shownRole("company_user", "company_admin")).toBe("company_admin");
    expect(shownRole("company_admin", "company_user")).toBe("company_user");
    expect(shownRole("company_user", undefined)).toBe("company_user");
    expect(shownRole("super_admin", "company_admin")).toBe("super_admin");
  });
  it("is read through useRole by every screen of the app", () => {
    // Platform checks only: they are about the account itself, not about a role in one organisation.
    const ALLOWED = ["components/use-role.ts", "components/subscription-gate.tsx"];
    const files = (d: string): string[] => readdirSync(d).flatMap(f => { const p = join(d, f); return statSync(p).isDirectory() ? (f === "admin" ? [] : files(p)) : /\.tsx?$/.test(f) ? [p] : []; });
    const root = process.cwd(), bad = [...files(join(root, "components")), ...files(join(root, "app", "(app)"))]
      .filter(p => /useSession/.test(readFileSync(p, "utf8")) && /session\?\.user as [^)]*\)\??\.role/.test(readFileSync(p, "utf8")))
      .map(p => p.slice(root.length + 1).replace(/\\/g, "/")).filter(p => !ALLOWED.includes(p));
    expect(bad).toEqual([]);
  });
});
