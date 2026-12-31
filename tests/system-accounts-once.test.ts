import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Two requests from a new company's first screen once created every standard account twice (seen on the dev database, 2026-12-31).
describe("standard accounts are created once", () => {
  const src = readFileSync(join(process.cwd(), "lib/accounting/system-accounts.ts"), "utf8");
  const body = src.slice(src.indexOf("export async function ensureSystemAccounts"));
  it("locks per organisation, in the same transaction as the insert, and checks inside the insert", () => {
    const batch = body.slice(body.indexOf("db.batch("));
    expect(batch.indexOf("pg_advisory_xact_lock")).toBeGreaterThan(0);
    expect(batch.indexOf("where not exists")).toBeGreaterThan(batch.indexOf("insert into accounts"));
    expect(body).not.toContain("db.insert(accounts)");
  });
});
