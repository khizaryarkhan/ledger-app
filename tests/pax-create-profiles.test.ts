import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { createAskLines, mergeEdits, profileFor } from "@/lib/pax/create-profiles";
import { buildSystemPrompt } from "@/lib/pax/prompt";

// Each profile's fields must be ones its route already reads, or an edit on the card would
// be silently dropped (the worst kind of "saved").
const ROUTE_SOURCES: [string, string[]][] = [
  ["/api/parties/customers", ["app/api/parties/[type]/route.ts", "lib/party-customer-fields.ts"]],
  ["/api/parties/suppliers", ["app/api/parties/[type]/route.ts"]],
  ["/api/inventory/items", ["app/api/inventory/items/route.ts"]],
  ["/api/projects", ["app/api/projects/route.ts"]],
  ["/api/documents/Invoice", ["lib/accounting/documents.ts"]],
  ["/api/documents/Payment", ["lib/accounting/documents.ts"]],
];

describe("create profiles", () => {
  it.each(ROUTE_SOURCES)("every field on %s is read by its route", (path, files) => {
    const src = files.map((f) => readFileSync(f, "utf8")).join("\n");
    const profile = profileFor("POST", path)!;
    expect(profile).not.toBeNull();
    for (const f of profile.fields) expect(src, `${path} ${f.key}`).toMatch(new RegExp(`\\b${f.key}\\b`));
  });

  it("only a POST to a known create has a profile", () => {
    expect(profileFor("PATCH", "/api/parties/customers")).toBeNull();
    expect(profileFor("POST", "/api/parties/customers/abc")).toBeNull();
    expect(profileFor("POST", "/api/qbo/api")).toBeNull();
    expect(profileFor("POST", "/api/invoices/bulk-send")).toBeNull();
    expect(profileFor("POST", "/api/documents/Manual")).toBeNull();
  });

  it("merges only the profile's fields, and nothing else", () => {
    const body = { name: "Star Health", currency: "USD" };
    const ok = mergeEdits("POST", "/api/parties/customers", body, { country: "Pakistan", email: "a@b.co", paymentTerms: "30", currency: "" });
    expect(ok).toEqual({ ok: true, body: { name: "Star Health", country: "Pakistan", email: "a@b.co", paymentTerms: 30 }, changed: ["country", "email", "paymentTerms", "currency"] });
    expect(mergeEdits("POST", "/api/parties/customers", body, { status: "Inactive" }).ok).toBe(false);
    expect(mergeEdits("POST", "/api/parties/customers", body, { orgId: "x" }).ok).toBe(false);
    expect(mergeEdits("POST", "/api/parties/customers", body, { name: "" }).ok).toBe(false);
    expect(mergeEdits("POST", "/api/parties/customers", body, { email: "not an email" }).ok).toBe(false);
    expect(mergeEdits("POST", "/api/parties/customers", body, { paymentTerms: "-3" }).ok).toBe(false);
    expect(mergeEdits("POST", "/api/inventory/items", { name: "Bolt" }, { productType: "Spaceship" }).ok).toBe(false);
    expect(mergeEdits("POST", "/api/documents/Invoice", { date: "2026-12-16" }, { dueDate: "16/01/2027" }).ok).toBe(false);
  });

  it("refuses edits where there is no profile, and passes an untouched card through", () => {
    expect(mergeEdits("POST", "/api/qbo/api", { path: "customer" }, { name: "x" }).ok).toBe(false);
    const body = { amount: 5 };
    expect(mergeEdits("POST", "/api/invoices/x/promises", body, undefined)).toEqual({ ok: true, body, changed: [] });
    expect(mergeEdits("POST", "/api/invoices/x/promises", body, {})).toEqual({ ok: true, body, changed: [] });
  });

  it("the prompt asks for details before a create, only when the conversation may propose", () => {
    const base = { userName: null, role: "company_user", orgName: "O", homeCurrency: "EUR", enabledModules: ["receivables"], fiscalYearStartMonth: null, today: "2026-12-16", routes: [] };
    const w = buildSystemPrompt({ ...base, canWrite: true });
    expect(w).toMatch(/Before you propose a NEW record/);
    for (const line of createAskLines()) expect(w).toContain(line);
    expect(createAskLines().join(" ")).toMatch(/customer: .*email.*country/);
    expect(buildSystemPrompt(base)).not.toMatch(/Before you propose a NEW record/);
    expect(w).toMatch(/Never show them routes/);
  });
});

describe("the change recipes name the card's fields", () => {
  it("every create-profile field for parties, items and projects is in a recipe", async () => {
    const { CHANGE_RECIPES } = await import("@/lib/pax/knowledge");
    const text = CHANGE_RECIPES.join("\n");
    for (const path of ["/api/parties/customers", "/api/parties/suppliers", "/api/inventory/items", "/api/projects"]) {
      for (const f of profileFor("POST", path)!.fields) expect(text, `${path} ${f.key}`).toMatch(new RegExp(`\\b${f.key}\\b`));
    }
  });
});
