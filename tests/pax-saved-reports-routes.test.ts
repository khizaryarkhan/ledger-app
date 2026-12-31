// Saved reports (Stage 2): the routes. Source guards for the invariants that must hold on every path,
// and the refresh route run against fakes: identity comes from the session only, a stored definition is
// re-validated every time, and another person's report is simply not found.

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const read = (p: string) => readFileSync(p, "utf8");
const LIST = "app/api/pax-console/reports/route.ts";
const ONE = "app/api/pax-console/reports/[id]/route.ts";
const RUN = "app/api/pax-console/reports/[id]/run/route.ts";

describe("source guards", () => {
  it("every query on the table is scoped by organisation AND owner", () => {
    for (const f of [LIST, ONE, RUN]) {
      const src = read(f);
      const wheres = src.match(/\.where\([\s\S]*?\)\s*(?:\.|;|\n)/g) ?? [];
      expect(wheres.length, f).toBeGreaterThan(0);
      for (const w of wheres) {
        expect(w, `${f}: ${w.slice(0, 80)}`).toContain("paxSavedReports.orgId");
        expect(w, `${f}: ${w.slice(0, 80)}`).toContain("paxSavedReports.ownerUserId");
      }
    }
  });
  it("identity for a run comes from requireOrg, never from the stored report or the request", () => {
    const src = read(RUN);
    expect(src).toContain("runAnalyzeQuery({ orgId: orgId!, role, repId, custom: await memberRole(orgId!, userId) }");
    expect(src).not.toMatch(/row\.(orgId|ownerUserId)\s*[,}]/);
  });
  it("refresh is a GET (a view-only role is refused every POST) and a stored definition is parsed again", () => {
    const src = read(RUN);
    expect(src).toMatch(/export async function GET/);
    expect(src).not.toMatch(/export async function POST/);
    expect(src).toContain("parseStoredDefinition(row.definition)");
  });
  it("writes refuse an AI connection and a cross-origin request; the table stores no figures", () => {
    for (const f of [LIST, ONE]) {
      const src = read(f);
      expect(src, f).toContain("isAiCall(session)");
      expect(src, f).toContain("sameOrigin(req)");
    }
    expect(read("db/schema.ts").match(/pgTable\("pax_saved_reports"[\s\S]*?\}\)\);/)?.[0] ?? "").not.toMatch(/result|figures|rows/i);
  });
  it("audit events carry ids, dataset and counts only", () => {
    const src = read(RUN) + read(LIST) + read(ONE);
    const metas = src.match(/eventType: "pax_report_\w+"[^\n]*/g) ?? [];
    expect(metas.length).toBe(4);
    // Keys of what is logged (the part after `meta:`): ids, dataset, date mode and counts. Never the name, the lookup or any figure.
    for (const m of metas) expect(m.split("meta:")[1] ?? "").not.toMatch(/\b(title|definition|result|body|totals|filters)\s*:/);
  });
  it("the console path is still closed to AI connections", () => {
    expect(read("lib/mcp/policy.ts")).toContain("/api/pax-console");
  });
});

const mocks = vi.hoisted(() => ({
  requireOrg: vi.fn(),
  rows: [] as any[],
  runAnalyzeQuery: vi.fn(),
  runReport: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  requireOrg: mocks.requireOrg,
  ok: (d: unknown) => ({ status: 200, json: async () => d }),
  bad: (m: string, status = 400) => ({ status, json: async () => ({ error: m }) }),
}));
vi.mock("@/lib/audit", () => ({ logEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => ({ ok: true })) }));
vi.mock("@/lib/format", () => ({ localToday: () => "2026-12-17" }));
vi.mock("@/lib/pax/analyze-run", () => ({ runAnalyzeQuery: mocks.runAnalyzeQuery }));
vi.mock("@/lib/pax/dyeing/run-server", () => ({ runReport: mocks.runReport }));
vi.mock("@/lib/roles-server", () => ({ memberRole: vi.fn(async () => null) }));
vi.mock("@/lib/ledger", () => ({ LedgerValidationError: class LedgerValidationError extends Error {} }));
vi.mock("@/db/schema", () => ({ paxSavedReports: { id: "id", orgId: "orgId", ownerUserId: "ownerUserId", lastRunAt: "lastRunAt" } }));
vi.mock("drizzle-orm", () => ({ and: (...a: unknown[]) => a, eq: (c: string, v: unknown) => ({ c, v }) }));
vi.mock("@/db", () => ({
  db: {
    select: () => ({ from: () => ({ where: (w: { c: string; v: unknown }[]) => ({ limit: async () => mocks.rows.filter((r) => w.every((x) => r[x.c] === x.v)) }) }) }),
    update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
  },
}));

const ID = "11111111-1111-4111-8111-111111111111";
const good = { v: 1, body: { dataset: "receivables", groupBy: "customer" }, dates: "rolling" };
const session = (id: string) => ({ error: null, orgId: "org-1", role: "rep", repId: "rep-9", session: { user: { id } } });
const get = async (q = "?today=2026-12-17", id = ID) => {
  const { GET } = await import("@/app/api/pax-console/reports/[id]/run/route");
  return GET({ nextUrl: new URL(`http://x/${q}`) } as any, { params: { id } });
};

describe("refresh", () => {
  beforeEach(() => {
    mocks.requireOrg.mockReset(); mocks.runAnalyzeQuery.mockReset();
    mocks.rows = [{ id: ID, orgId: "org-1", ownerUserId: "u1", title: "T", definition: good }];
    mocks.runAnalyzeQuery.mockResolvedValue({ ok: true, data: { totals: [], groups: [] } });
  });
  it("runs under the viewer's own org, role and rep, with today's date", async () => {
    mocks.requireOrg.mockResolvedValue(session("u1"));
    const r = await get();
    expect(r.status).toBe(200);
    expect(mocks.runAnalyzeQuery).toHaveBeenCalledWith({ orgId: "org-1", role: "rep", repId: "rep-9", custom: null }, { dataset: "receivables", groupBy: "customer", asOf: "2026-12-17" });
  });
  it("another person's report, or another organisation's, is not found and runs nothing", async () => {
    mocks.requireOrg.mockResolvedValue(session("someone-else"));
    expect((await get()).status).toBe(404);
    mocks.requireOrg.mockResolvedValue({ ...session("u1"), orgId: "org-2" });
    expect((await get()).status).toBe(404);
    expect(mocks.runAnalyzeQuery).not.toHaveBeenCalled();
  });
  it("a stored definition that no longer fits the live schema is refused whole", async () => {
    mocks.requireOrg.mockResolvedValue(session("u1"));
    mocks.rows[0].definition = { v: 1, body: { dataset: "receivables", evil: 1 }, dates: "fixed" };
    expect((await get()).status).toBe(422);
    expect(mocks.runAnalyzeQuery).not.toHaveBeenCalled();
  });
  it("a refusal from the lookup itself (a collector on payables) is passed through, not swallowed", async () => {
    mocks.requireOrg.mockResolvedValue(session("u1"));
    mocks.rows[0].definition = { v: 1, body: { dataset: "payables" }, dates: "rolling" };
    mocks.runAnalyzeQuery.mockResolvedValue({ ok: false, error: { status: 403, json: async () => ({ error: "not available to collectors" }) } });
    expect((await get()).status).toBe(403);
  });
  it("a bad id or a far-off 'today' is handled: not found, and the server's own date instead", async () => {
    mocks.requireOrg.mockResolvedValue(session("u1"));
    expect((await get("?today=2026-12-17", "not-a-uuid")).status).toBe(404);
    await get("?today=1999-01-01");
    expect(mocks.runAnalyzeQuery).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ asOf: "2026-12-17" }));
  });
  it("a dye house report runs as the viewer too: their job, never anything stored, and a refusal is told", async () => {
    const report = { dataset: "redyes", groupBy: ["shade"], from: "2026-12-01", to: "2026-12-17" };
    mocks.requireOrg.mockResolvedValue({ ...session("u1"), job: ["quality"] });
    mocks.rows[0].definition = { v: 2, report, dates: "fixed" };
    mocks.runReport.mockResolvedValue({ dataset: "redyes", rows: [] });
    expect((await get()).status).toBe(200);
    expect(mocks.runReport).toHaveBeenCalledWith({ orgId: "org-1", role: "rep", job: ["quality"], custom: null }, report, "2026-12-17", 0);
    const { LedgerValidationError } = await import("@/lib/ledger");
    mocks.runReport.mockRejectedValue(new LedgerValidationError("Your job does not cover this."));
    const no = await get();
    expect([no.status, (await no.json()).error]).toEqual([403, "Your job does not cover this."]);
    mocks.rows[0].definition = { v: 2, report: { ...report, orgId: "org-2" }, dates: "fixed" };
    expect((await get()).status).toBe(422);
  });
  it("the sign-in failure from requireOrg is returned untouched", async () => {
    const denied = { status: 401, json: async () => ({}) };
    mocks.requireOrg.mockResolvedValue({ error: denied });
    expect(await get()).toBe(denied);
  });
});
