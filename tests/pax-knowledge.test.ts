// The knowledge base names real routes. A recipe that points at a route which does not
// exist (or that the proposal rules refuse) sends the model hunting, which is exactly the
// failure the recipes exist to prevent, so each one is checked against the generated manifest.

import { describe, expect, it } from "vitest";
import { API_ROUTES } from "@/lib/mcp/route-manifest";
import { CHANGE_RECIPES, RECIPES } from "@/lib/pax/knowledge";
import { checkProposal } from "@/lib/pax/policy";
import { buildSystemPrompt } from "@/lib/pax/prompt";

// Placeholders as the recipes write them, mapped onto each route's own [param] segments.
const toPattern = (p: string) => new RegExp(`^${p.replace(/\[[^\]]+\]/g, "[^/]+")}$`);
const MANIFEST = API_ROUTES.map((r) => ({ ...r, re: toPattern(r.path) }));

function routesIn(text: string): { method: string | null; path: string }[] {
  const out: { method: string | null; path: string }[] = [];
  for (const m of text.matchAll(/(?:\b(GET|POST|PUT|PATCH)\s+)?(\/api\/[A-Za-z0-9/_{}.-]+)/g)) {
    const path = m[2].replace(/[/.,;:)]+$/, "").replace(/\{[^}]+\}/g, "x");
    out.push({ method: m[1] ?? null, path });
  }
  return out;
}

describe("PAX Console knowledge base", () => {
  const all = [...RECIPES, ...CHANGE_RECIPES].flatMap(routesIn);

  it("names only routes that exist, with a method they accept", () => {
    expect(all.length).toBeGreaterThan(15);
    for (const r of all) {
      // A static route (/api/invoices/batch-update) wins over a dynamic one (/api/invoices/[id]), as in Next.
      const hits = MANIFEST.filter((m) => m.re.test(r.path)).sort((a, b) => (a.path.match(/\[/g)?.length ?? 0) - (b.path.match(/\[/g)?.length ?? 0));
      expect(hits.length, r.path).toBeGreaterThan(0);
      if (r.method) expect(hits[0].methods, `${r.method} ${r.path}`).toContain(r.method);
    }
  });

  it("every change recipe is one the proposal rules accept", () => {
    const writes = CHANGE_RECIPES.flatMap(routesIn).filter((r) => r.method && r.method !== "GET");
    expect(writes.length).toBeGreaterThan(8);
    for (const r of writes) {
      // "/reject" in the approvals line is a suffix of the approve route, written short.
      const res = checkProposal({ method: r.method, path: r.path, body: {}, summary: "Test." });
      expect(res.ok, `${r.method} ${r.path}: ${res.ok === false ? res.reason : ""}`).toBe(true);
    }
  });

  it("change recipes reach the prompt only when the conversation may propose changes", () => {
    const base = { userName: "U", role: "company_admin", orgName: "O", homeCurrency: "USD", enabledModules: [], fiscalYearStartMonth: 1, today: "2026-12-15" };
    expect(buildSystemPrompt({ ...base, canWrite: false })).not.toContain("/api/invoices/bulk-send");
    expect(buildSystemPrompt({ ...base, canWrite: true, canEmail: true })).toContain("/api/invoices/bulk-send");
    // Email switched off: the recipe is replaced by the answer to give, not left beside a line saying it is off.
    const off = buildSystemPrompt({ ...base, canWrite: true, canEmail: false });
    expect(off).not.toContain("/api/invoices/bulk-send");
    expect(off).toMatch(/sending email is switched off here/);
  });

  it("tells a model in a QuickBooks organisation not to post native documents", () => {
    const base = { userName: "U", role: "company_admin", orgName: "O", homeCurrency: "USD", enabledModules: [], fiscalYearStartMonth: 1, today: "2026-12-15", canWrite: true };
    expect(buildSystemPrompt({ ...base, booksIn: "quickbooks", hasQbo: true, canQboWrite: true })).toMatch(/books are kept in QuickBooks Online[^]*Never create invoices/);
    expect(buildSystemPrompt({ ...base, booksIn: "native" })).not.toMatch(/organisation.s books are kept in/);
  });
});
