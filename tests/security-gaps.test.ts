/**
 * Pre-go-live access fixes (2026-12-20). Each guard was written against the
 * route as it stood BEFORE the fix, so it fails on the old code:
 *  - integrations / mailbox / templates changed by any member
 *  - bulk invoice routes acting outside a collector's own book
 *  - deleting a user removing them from every organisation
 *  - a cancelled organisation still changing data through the API
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { subscriptionIsBlocked, isBlockExemptPath } from "@/lib/subscription-block";
import { isOrgAdminRole } from "@/lib/api";

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");

/** The text of one exported handler, so a guard cannot be satisfied by a different handler. */
function handler(file: string, method: string): string {
  const s = read(file);
  const start = s.search(new RegExp(`export async function ${method}\\b`));
  expect(start, `${file} has no ${method}`).toBeGreaterThanOrEqual(0);
  const next = s.slice(start + 10).search(/export async function /);
  return next < 0 ? s.slice(start) : s.slice(start, start + 10 + next);
}

describe("admin-only integration, mailbox and template changes", () => {
  const adminHandlers: Array<[string, string]> = [
    ["app/api/qbo/route.ts", "GET"],
    ["app/api/qbo/disconnect/route.ts", "POST"],
    ["app/api/qbo/sync/route.ts", "POST"],
    ["app/api/qbo/backfill-paid-at/route.ts", "POST"],
    ["app/api/xero/route.ts", "GET"],
    ["app/api/xero/disconnect/route.ts", "POST"],
    ["app/api/xero/sync/route.ts", "POST"],
    ["app/api/sage/connect/route.ts", "POST"],
    ["app/api/sage/disconnect/route.ts", "POST"],
    ["app/api/email-templates/route.ts", "POST"],
    ["app/api/email-templates/[id]/route.ts", "PATCH"],
    ["app/api/email-templates/[id]/route.ts", "DELETE"],
  ];
  it.each(adminHandlers)("%s %s requires an admin", (file, method) => {
    expect(handler(file, method)).toContain("requireOrgAdmin(");
  });

  it.each([["app/api/gmail/route.ts"], ["app/api/microsoft/route.ts"]])(
    "%s lets anyone read the status but only an admin start a connection", (file) => {
      const g = handler(file, "GET");
      expect(g).toContain("isOrgAdminRole(role)");
      // the admin check comes AFTER the status branch, so status stays open to every member
      expect(g.indexOf('"status") === "1"')).toBeLessThan(g.indexOf("isOrgAdminRole(role)"));
    });

  it("knows which roles are admins", () => {
    expect(isOrgAdminRole("company_admin")).toBe(true);
    expect(isOrgAdminRole("super_admin")).toBe(true);
    for (const r of ["rep", "company_user", "employee", "platform_admin", "", null, undefined]) {
      expect(isOrgAdminRole(r as any)).toBe(false);
    }
  });
});

describe("bulk invoice routes stay inside the caller's book", () => {
  it.each([
    ["app/api/invoices/bulk-send/route.ts"],
    ["app/api/invoices/batch-update/route.ts"],
    ["app/api/board/notify-owners/route.ts"],
  ])("%s filters client-supplied ids by rep scope", (file) => {
    const s = read(file);
    expect(s).toContain("invoiceIdsInScope(");
  });

  it("notify-owners and bulk-send never query by the raw request ids any more", () => {
    expect(read("app/api/board/notify-owners/route.ts")).not.toMatch(/inArray\(invoices\.id, body\.invoiceIds\)/);
    expect(read("app/api/invoices/bulk-send/route.ts")).not.toMatch(/buildSendGroups\(orgId!, data\.invoiceIds/);
  });
});

describe("deleting a user is scoped to one organisation", () => {
  const del = handler("app/api/org/users/route.ts", "DELETE");
  it("never deletes every membership of the user", () => {
    // the old line: db.delete(userOrganisations).where(eq(userOrganisations.userId, userId));
    expect(del).not.toMatch(/delete\(userOrganisations\)\s*\.where\(eq\(userOrganisations\.userId, userId\)\)/);
    expect(del).toContain("eq(userOrganisations.orgId, orgId!)");
  });
  it("only deletes the account when this was their last organisation", () => {
    expect(del).toMatch(/otherOrgIds\.length === 0/);
  });
  it("trusts the organisation-validated role, not the JWT", () => {
    expect(del).toContain("isOrgAdminRole(role)");
    expect(del).not.toContain("requireAdmin(session");
  });
});

describe("a cancelled organisation cannot change data through the API", () => {
  const sub = (over: Partial<{ status: string | null; source: string | null; manualExpiresAt: Date | null }>) =>
    ({ status: "active", source: "stripe", manualExpiresAt: null, ...over });
  const now = new Date("2026-12-20T12:00:00Z");

  it("blocks cancelled and never-paid subscriptions", () => {
    for (const status of ["canceled", "cancelled", "incomplete", "incomplete_expired"]) {
      expect(subscriptionIsBlocked(sub({ status }), now), status).toBe(true);
    }
  });
  it("does not block active, trialing or past_due (dunning grace)", () => {
    for (const status of ["active", "trialing", "past_due"]) {
      expect(subscriptionIsBlocked(sub({ status }), now), status).toBe(false);
    }
  });
  it("blocks an expired manual grant, not an unlimited or future one", () => {
    expect(subscriptionIsBlocked(sub({ source: "manual", manualExpiresAt: new Date("2026-12-01T00:00:00Z") }), now)).toBe(true);
    expect(subscriptionIsBlocked(sub({ source: "manual", manualExpiresAt: new Date("2027-01-01T00:00:00Z") }), now)).toBe(false);
    expect(subscriptionIsBlocked(sub({ source: "manual", manualExpiresAt: null }), now)).toBe(false);
  });
  it("does not block an organisation with no subscription row (setup / trial)", () => {
    expect(subscriptionIsBlocked(null, now)).toBe(false);
  });
  it("leaves billing and sign-out reachable so the organisation can pay", () => {
    expect(isBlockExemptPath("/api/billing/checkout")).toBe(true);
    expect(isBlockExemptPath("/api/auth/signout")).toBe(true);
    expect(isBlockExemptPath("/api/invoices/bulk-send")).toBe(false);
    expect(isBlockExemptPath(null)).toBe(false);
  });
  it("is enforced by requireOrg, on changes only, and exempts platform admins", () => {
    const api = read("lib/api.ts");
    expect(api).toContain("isOrgBlocked(orgId)");
    expect(api).toMatch(/isWriteMethod\(blockMethod\)/);
    expect(api).toMatch(/userRow\.role !== "super_admin" && userRow\.role !== "platform_admin"/);
  });
});
