import { readFileSync } from "fs";
import path from "path";
import { describe, expect, it, vi } from "vitest";
import { canPropose, checkProposal, checkQboProposal, DEFAULT_POLICY, normalisePolicy, policyRefusal, providerRefusal, QBO_API_PATH, recheckStored } from "@/lib/pax/policy";
import { paxToolDefs, runPaxTool } from "@/lib/pax/tools";
import { proposalReach, toUiBlocks } from "@/lib/pax/ui-shape";
import type { McpContext } from "@/lib/mcp/server";

const okResult = { ok: true as const, status: 200, contentType: "application/json", text: '{"QueryResponse":{}}', truncated: false };

function ctx() {
  const callApi = vi.fn(async () => okResult);
  const callQbo = vi.fn(async () => okResult);
  const c: McpContext = {
    scopes: ["mcp:read"], connectionId: "pax:t", confirmSecret: "s", callApi, callQbo,
    aiSwitches: async () => ({ writes: false, deletes: false }), whoami: async () => ({}), audit: async () => {},
  };
  return { c, callApi, callQbo };
}

describe("organisation rules", () => {
  it("allows everything by default", () => {
    expect(providerRefusal(DEFAULT_POLICY, "openai", false)).toBeNull();
    expect(providerRefusal(DEFAULT_POLICY, "ollama", true)).toBeNull();
  });

  it("refuses a provider outside the allowlist and a custom endpoint when those are off", () => {
    const p = normalisePolicy({ allowedProviders: ["anthropic"], allowCustomEndpoints: false });
    expect(providerRefusal(p, "openai", false)).toMatch(/not allowed/);
    expect(providerRefusal(p, "anthropic", false)).toBeNull();
    expect(providerRefusal(normalisePolicy({ allowedProviders: ["x"], allowCustomEndpoints: false }), "x", true)).toMatch(/custom endpoints/);
  });

  it("offers changes only when the admin, the AI write switch AND a trusted model all agree", () => {
    const on = normalisePolicy({ writesEnabled: true });
    expect(canPropose({ policy: on, aiWritesEnabled: true, tier: "full" })).toBe(true);
    expect(canPropose({ policy: on, aiWritesEnabled: false, tier: "full" })).toBe(false);
    expect(canPropose({ policy: on, aiWritesEnabled: true, tier: "read" })).toBe(false);
    // On by default: an organisation that never opened Admin controls may propose (Apply still required).
    expect(canPropose({ policy: DEFAULT_POLICY, aiWritesEnabled: true, tier: "full" })).toBe(true);
    expect(canPropose({ policy: normalisePolicy({ writesEnabled: false }), aiWritesEnabled: true, tier: "full" })).toBe(false);
  });
});

describe("a proposed change", () => {
  const good = { method: "POST", path: "/api/invoices/abc/promises", body: { promiseDate: "2026-12-01" }, summary: "Record a promise to pay on 2026-12-01." };

  it("passes the same route rules as an AI connection with write access", () => {
    const r = checkProposal(good);
    expect(r.ok).toBe(true);
  });

  it("refuses deletes, reads, other methods and a missing or oversized summary", () => {
    expect(checkProposal({ ...good, method: "DELETE" })).toMatchObject({ ok: false });
    expect(checkProposal({ ...good, method: "GET" })).toMatchObject({ ok: false });
    expect(checkProposal({ ...good, summary: "" })).toMatchObject({ ok: false });
    expect(checkProposal({ ...good, summary: "x".repeat(301) })).toMatchObject({ ok: false });
  });

  it("refuses routes an AI may never reach", () => {
    for (const path of ["/api/admin/customers", "/api/billing/portal", "/api/pax-console/policy", "/api/batch/upload/commit", "/api/org/users", "/api/auth/x", "/api/resources/abc/personal-details"]) {
      expect(checkProposal({ ...good, path }), path).toMatchObject({ ok: false });
    }
  });

  it("refuses routes that delete or undo through a POST (the reviewed hole: /api/invoices/bulk-delete)", () => {
    for (const path of ["/api/invoices/bulk-delete", "/api/customers/bulk-delete", "/api/projects/bulk-delete", "/api/invoices/abc/void", "/api/accounting/purge", "/api/x/merge"]) {
      expect(checkProposal({ ...good, path }), path).toMatchObject({ ok: false });
    }
    // Words that merely contain those letters are not caught.
    expect(checkProposal({ ...good, path: "/api/invoices/abc/promises" }).ok).toBe(true);
  });

  it("accepts any ordinary change the user could make in the app, as an app change", () => {
    const cases: [string, string][] = [
      ["PATCH", "/api/payables/suppliers/abc"], ["POST", "/api/payables/bills/abc/approve"], ["POST", "/api/documents/Invoice"],
      ["POST", "/api/documents/Payment"], ["POST", "/api/projects"], ["PATCH", "/api/tasks/t1"], ["POST", "/api/tasks"],
      ["PATCH", "/api/invoices/abc"], ["POST", "/api/trade-documents/purchase-orders"], ["POST", "/api/approvals/a1/approve"],
    ];
    for (const [method, path] of cases) {
      const r = checkProposal({ method, path, body: { x: 1 }, summary: "Do it." });
      expect(r.ok, path).toBe(true);
      expect(r.ok && r.proposal, path).toMatchObject({ kind: "app", sends: false });
    }
  });

  it("marks a send as email and a Data Studio job as a QuickBooks change", () => {
    for (const path of ["/api/email/send", "/api/invoices/bulk-send", "/api/trade-documents/purchase-orders/send"]) {
      const r = checkProposal({ ...good, path });
      expect(r.ok && r.proposal, path).toMatchObject({ kind: "email", sends: true });
    }
    const job = checkProposal({ ...good, path: "/api/batch/bulk-edit", body: { entity: "invoice", ids: ["1"] } });
    expect(job.ok && job.proposal).toMatchObject({ kind: "qbo" });
    expect(checkProposal({ ...good, path: "/api/batch/bulk-edit", body: { entity: "employee" } }).ok).toBe(false);
  });

  it("respects workflow: settings, users, roles, approval thresholds, posting groups and period close are refused", () => {
    for (const [method, path] of [
      ["PATCH", "/api/org/settings"], ["PUT", "/api/settings/approval-thresholds"], ["POST", "/api/period-close"],
      ["PATCH", "/api/accounting/posting-groups/g1"], ["POST", "/api/accounting/posting-groups/provision"], ["PATCH", "/api/resources/payroll-settings"],
      ["PUT", "/api/numbering"], ["POST", "/api/regions"], ["PATCH", "/api/countries"], ["POST", "/api/qbo/sync"], ["POST", "/api/sync"],
      ["POST", "/api/email-templates"], ["PATCH", "/api/trade-documents/stages"], ["POST", "/api/resources/abc/login"], ["POST", "/api/accounts/seed"],
      ["POST", "/api/chat"], ["POST", "/api/documents/attachments/blob-token"],
    ]) {
      expect(checkProposal({ method, path, body: {}, summary: "Change it." }), path).toMatchObject({ ok: false });
    }
  });

  it("refuses a QuickBooks change sent through api_write: it must go through qbo_api", () => {
    expect(checkProposal({ ...good, path: QBO_API_PATH }).ok).toBe(false);
  });

  it("caps one proposal at 100 records", () => {
    const bulk = (n: number) => checkProposal({ method: "POST", path: "/api/invoices/batch-update", body: { ids: Array.from({ length: n }, (_, i) => `i${i}`), collectionStage: "Reminder" }, summary: "Move them." });
    expect(bulk(100).ok).toBe(true);
    expect(bulk(101).ok).toBe(false);
  });

  it("re-checks a STORED request, so a rule tightened after the proposal still applies", () => {
    expect(recheckStored({ method: "POST", path: "/api/invoices/abc/promises", query: null, body: {}, summary: "ok" })).toMatchObject({ ok: true });
    expect(recheckStored({ method: "DELETE", path: "/api/invoices/abc", query: null, body: null, summary: "ok" })).toMatchObject({ ok: false });
    expect(recheckStored({ method: "POST", path: QBO_API_PATH, query: null, body: { method: "POST", path: "invoice", body: {} }, summary: "ok" })).toMatchObject({ ok: true, proposal: { kind: "qbo" } });
    expect(recheckStored({ method: "POST", path: QBO_API_PATH, query: null, body: { method: "POST", path: "invoice", query: { operation: "void" }, body: {} }, summary: "ok" })).toMatchObject({ ok: false });
  });
});

describe("a proposed QuickBooks change", () => {
  const q = (req: Record<string, unknown>) => checkQboProposal({ summary: "Create it in QuickBooks.", body: req });

  it("accepts a create, an update and a send, and says when it emails", () => {
    expect(q({ method: "POST", path: "invoice", body: { CustomerRef: { value: "1" }, Line: [] } })).toMatchObject({ ok: true, proposal: { kind: "qbo", sends: false, path: QBO_API_PATH } });
    expect(q({ method: "POST", path: "customer", body: { Id: "5", SyncToken: "2", sparse: true, PrimaryEmailAddr: { Address: "a@b.c" } } }).ok).toBe(true);
    expect(q({ method: "POST", path: "invoice/12/send", query: { sendTo: "a@b.c" } })).toMatchObject({ ok: true, proposal: { sends: true } });
  });

  it("refuses deletes and voids, money movement, uploads, employees and plain reads", () => {
    expect(q({ method: "POST", path: "invoice", query: { operation: "delete" }, body: { Id: "1", SyncToken: "0" } }).ok).toBe(false);
    expect(q({ method: "POST", path: "invoice", query: { operation: "void" }, body: { Id: "1", SyncToken: "0" } }).ok).toBe(false);
    expect(q({ method: "POST", path: "payments/charges", body: { amount: "10.00" } }).ok).toBe(false);
    expect(q({ method: "POST", path: "upload", body: { fileName: "a.pdf", contentType: "application/pdf", base64: "AA==", attachable: {} } }).ok).toBe(false);
    expect(q({ method: "POST", path: "employee", body: { GivenName: "A" } }).ok).toBe(false);
    expect(q({ method: "GET", path: "invoice/1" }).ok).toBe(false);
  });

  it("drops a caller's idempotency key: the apply step sets its own", () => {
    const r = q({ method: "POST", path: "invoice", body: {}, idempotencyKey: "mine" });
    expect(r.ok && (r.proposal.body as Record<string, unknown>).idempotencyKey).toBeUndefined();
  });
});

describe("the organisation's switches for a proposal", () => {
  const on = normalisePolicy({ writesEnabled: true });
  it("defaults email and QuickBooks to on under the master switch, including for an older row", () => {
    expect(on.emailEnabled).toBe(true);
    expect(on.qboWritesEnabled).toBe(true);
  });
  it("refuses email when switched off, and QuickBooks when switched off or the user is not an admin", () => {
    expect(policyRefusal({ kind: "app", sends: false }, { policy: on, isQboAdmin: false })).toBeNull();
    expect(policyRefusal({ kind: "email", sends: true }, { policy: { ...on, emailEnabled: false }, isQboAdmin: true })).toMatch(/email/);
    expect(policyRefusal({ kind: "qbo", sends: false }, { policy: on, isQboAdmin: false })).toMatch(/admins/);
    expect(policyRefusal({ kind: "qbo", sends: false }, { policy: { ...on, qboWritesEnabled: false }, isQboAdmin: true })).toMatch(/QuickBooks/);
    // A QuickBooks send needs both switches.
    expect(policyRefusal({ kind: "qbo", sends: true }, { policy: { ...on, emailEnabled: false }, isQboAdmin: true })).toMatch(/email/);
  });
});

describe("the card says what a change reaches", () => {
  it("flags QuickBooks and email from the stored request", () => {
    expect(proposalReach({ path: "/api/tasks", body: {} })).toEqual({ quickbooks: false, email: false });
    expect(proposalReach({ path: "/api/invoices/bulk-send", body: {} })).toEqual({ quickbooks: false, email: true });
    expect(proposalReach({ path: QBO_API_PATH, body: { path: "invoice" } })).toEqual({ quickbooks: true, email: false });
    expect(proposalReach({ path: QBO_API_PATH, body: { path: "invoice/9/send" } })).toEqual({ quickbooks: true, email: true });
  });
});

describe("tools in a conversation", () => {
  it("offers api_write and qbo_api only when the server says so", () => {
    const names = (env = {}) => paxToolDefs(env).map((t) => t.function.name);
    expect(names()).not.toContain("api_write");
    expect(names()).not.toContain("qbo_api");
    expect(names({ canPropose: true })).not.toContain("api_write"); // no propose callback, nothing to offer
    expect(names({ canPropose: true, propose: async () => ({ ok: true, text: "" }) })).toContain("api_write");
    expect(names({ canQbo: true })).toContain("qbo_api");
  });

  it("refuses a tool the conversation was not offered, even if a model invents it", async () => {
    const { c, callApi, callQbo } = ctx();
    for (const name of ["api_write", "qbo_api"]) {
      const r = await runPaxTool(c, name, '{"method":"POST","path":"/api/x","summary":"s"}');
      expect(r.ok, name).toBe(false);
    }
    expect(callApi).not.toHaveBeenCalled();
    expect(callQbo).not.toHaveBeenCalled();
  });

  it("api_write only PROPOSES: it never calls the app", async () => {
    const { c, callApi, callQbo } = ctx();
    const propose = vi.fn(async () => ({ ok: true, text: "Proposed." }));
    const args = JSON.stringify({ method: "POST", path: "/api/invoices/abc/promises", body: { promiseDate: "2026-12-01" }, summary: "Record a promise." });
    const r = await runPaxTool(c, "api_write", args, { canPropose: true, propose });
    expect(r.ok).toBe(true);
    expect(propose).toHaveBeenCalledTimes(1);
    expect(callApi).not.toHaveBeenCalled();
    expect(callQbo).not.toHaveBeenCalled();
  });

  it("an invalid proposal is refused before anything is stored", async () => {
    const { c } = ctx();
    const propose = vi.fn(async () => ({ ok: true, text: "" }));
    const r = await runPaxTool(c, "api_write", JSON.stringify({ method: "DELETE", path: "/api/invoices/abc", summary: "Delete it" }), { canPropose: true, propose });
    expect(r.ok).toBe(false);
    expect(propose).not.toHaveBeenCalled();
  });

  it("qbo_api refuses employee records and redacts personal identifiers in what it returns", async () => {
    const { c, callQbo } = ctx();
    const env = { canQbo: true };
    const emp = await runPaxTool(c, "qbo_api", JSON.stringify({ method: "GET", path: "query", query: { query: "select * from Employee" } }), env);
    expect(emp.ok).toBe(false);
    expect(callQbo).not.toHaveBeenCalled();
    callQbo.mockResolvedValueOnce({ ...okResult, text: '{"Vendor":{"DisplayName":"Acme","TaxIdentifier":"123-45-6789","SSN":"999-99-9999"}}' });
    const r = await runPaxTool(c, "qbo_api", JSON.stringify({ method: "GET", path: "vendor/1" }), env);
    expect(r.text).toContain("Acme");
    expect(r.text).not.toContain("123-45-6789");
    expect(r.text).not.toContain("999-99-9999");
  });

  it("qbo_api reads; without the write grant it refuses every other method", async () => {
    const { c, callQbo } = ctx();
    const env = { canQbo: true };
    const read = await runPaxTool(c, "qbo_api", JSON.stringify({ method: "GET", path: "query", query: { query: "select * from Payment" } }), env);
    expect(read.ok).toBe(true);
    expect(callQbo).toHaveBeenCalledTimes(1);
    for (const method of ["POST", "DELETE"]) {
      const r = await runPaxTool(c, "qbo_api", JSON.stringify({ method, path: "invoice", body: { Id: "1" } }), env);
      expect(r.ok, method).toBe(false);
    }
    expect(callQbo).toHaveBeenCalledTimes(1);
  });

  it("with the write grant, a qbo_api POST is PROPOSED, never sent to QuickBooks", async () => {
    const { c, callQbo, callApi } = ctx();
    const propose = vi.fn(async () => ({ ok: true, text: "Proposed." }));
    const env = { canQbo: true, canQboWrite: true, propose };
    const r = await runPaxTool(c, "qbo_api", JSON.stringify({ method: "POST", path: "invoice", body: { CustomerRef: { value: "1" } }, summary: "Create an invoice." }), env);
    expect(r.ok).toBe(true);
    expect(propose).toHaveBeenCalledWith(expect.objectContaining({ path: QBO_API_PATH, kind: "qbo", body: { method: "POST", path: "invoice", body: { CustomerRef: { value: "1" } } } }));
    expect(callQbo).not.toHaveBeenCalled();
    expect(callApi).not.toHaveBeenCalled();
    const del = await runPaxTool(c, "qbo_api", JSON.stringify({ method: "POST", path: "invoice", query: { operation: "delete" }, body: { Id: "1" }, summary: "Delete." }), env);
    expect(del.ok).toBe(false);
    expect(propose).toHaveBeenCalledTimes(1);
  });

  it("the organisation's switches refuse a proposal before it is stored", async () => {
    const { c } = ctx();
    const propose = vi.fn(async () => ({ ok: true, text: "" }));
    const r = await runPaxTool(c, "api_write", JSON.stringify({ method: "POST", path: "/api/email/send", body: { to: "a@b.c" }, summary: "Email them." }),
      { canPropose: true, propose, refusal: (p) => (p.sends ? "email is off" : null) });
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/email is off/);
    expect(propose).not.toHaveBeenCalled();
  });
});

describe("who may run a stored proposal", () => {
  const read = (p: string) => readFileSync(path.join(process.cwd(), p), "utf8");

  it("only the user-click route executes a pending action; nothing the model can reach does", () => {
    // The model's side: tools, the chat route and the agent loop must never run a stored action.
    for (const f of ["lib/pax/tools.ts", "lib/pax/agent.ts", "app/api/pax-console/chat/route.ts"]) {
      expect(read(f), f).not.toMatch(/callInternalApi/);
    }
    // The chat route only INSERTS a proposal; it never reads one back to run it.
    expect(read("app/api/pax-console/chat/route.ts")).not.toMatch(/status:\s*"running"|status:\s*"applied"/);
    // The click route is the one that runs it, and it claims atomically and re-checks first.
    const act = read("app/api/pax-console/actions/[id]/route.ts");
    expect(act).toMatch(/callInternalApi/);
    expect(act).toMatch(/recheckStored/);
    expect(act).toMatch(/policyRefusal/);
    // A QuickBooks change is idempotent on the proposal's id, so a retried apply cannot create twice.
    expect(act).toMatch(/idempotencyKey: row\.id/);
    expect(act).toMatch(/isAiCall\(session\)/);
    expect(act).toMatch(/status: "running"/);
  });
});

describe("conversation blocks with proposals", () => {
  const action = { id: "a1", method: "POST", path: "/api/x", query: null, body: null, summary: "Do it", status: "pending", result: null };

  it("places a card after the answer of the turn it was made in and before the next question", () => {
    const rows = [
      { message: { role: "user", content: "q1" }, createdAt: "2026-11-05T10:00:00.000Z" },
      { message: { role: "assistant", content: "a1" }, createdAt: "2026-11-05T10:00:00.003Z" },
      { message: { role: "user", content: "q2" }, createdAt: "2026-11-05T10:05:00.000Z" },
    ];
    const blocks = toUiBlocks(rows, [{ ...action, createdAt: "2026-11-05T10:00:04.000Z" }]);
    expect(blocks.map((b) => b.kind)).toEqual(["user", "assistant", "action", "user"]);
  });

  it("keeps a card that is newer than every message", () => {
    const blocks = toUiBlocks([{ message: { role: "user", content: "q" }, createdAt: "2026-11-05T10:00:00.000Z" }], [{ ...action, createdAt: "2026-11-05T11:00:00.000Z" }]);
    expect(blocks.at(-1)?.kind).toBe("action");
  });
});

describe("whoami note", () => {
  it("tells a proposing conversation it may propose, and a read-only one that it may not", async () => {
    const { whoamiNote } = await import("@/lib/pax/tools");
    expect(whoamiNote({ canPropose: true, propose: async () => ({ ok: true, text: "" }) } as any)).toMatch(/CAN propose/);
    expect(whoamiNote({ canPropose: true, propose: async () => ({ ok: true, text: "" }) } as any)).toMatch(/not tell the user you are read-only/);
    expect(whoamiNote({} as any)).toMatch(/read-only/);
    expect(whoamiNote({} as any)).not.toMatch(/CAN propose/);
  });
  it("is appended to whoami's result", () => {
    const src = require("fs").readFileSync("lib/pax/tools.ts", "utf8");
    expect(src).toMatch(/if \(name === "whoami"\) text \+= `\\n\\n\$\{whoamiNote\(env\)\}`/);
  });
});

describe("readOnlyReason (the Read only label)", () => {
  it("names the first condition that fails, and agrees with canPropose", async () => {
    const { readOnlyReason, canPropose, normalisePolicy } = await import("@/lib/pax/policy");
    const on = normalisePolicy({ writesEnabled: true });
    const off = normalisePolicy({ writesEnabled: false });
    const cases = [
      [{ policy: off, aiWritesEnabled: true, tier: "full" }, "org_switch"],
      [{ policy: on, aiWritesEnabled: false, tier: "full" }, "ai_writes_off"],
      [{ policy: on, aiWritesEnabled: true, tier: "read" }, "model"],
      [{ policy: on, aiWritesEnabled: true, tier: "full" }, null],
    ] as const;
    for (const [a, want] of cases) {
      expect(readOnlyReason(a as any)).toBe(want);
      expect(canPropose(a as any)).toBe(want === null);
    }
  });
  it("the label reads the server's decision, not the organisation switch alone", () => {
    const src = require("fs").readFileSync("components/pax-console.tsx", "utf8");
    expect(src).toMatch(/mayChange = info\?\.access\?\.mayPropose === true/);
    expect(src).not.toMatch(/mayChange = info\?\.policy\.writesEnabled/);
  });
});
