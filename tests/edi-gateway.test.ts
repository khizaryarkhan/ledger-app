import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  GATEWAY_TOKEN_PREFIX, gatewayNameError, gatewayTokenFrom, hashGatewayToken, newGatewayToken,
} from "@/lib/edi/gateway-auth";
import { partnerValues } from "@/lib/edi/partner";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

describe("gateway credentials", () => {
  it("makes a prefixed 256-bit secret and stores only its hash and last four", () => {
    const t = newGatewayToken();
    expect(t.token.startsWith(GATEWAY_TOKEN_PREFIX)).toBe(true);
    expect(t.token).toHaveLength(GATEWAY_TOKEN_PREFIX.length + 43);
    expect(t.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(t.hash).toBe(hashGatewayToken(t.token));
    expect(t.hash).not.toContain(t.token);
    expect(t.last4).toBe(t.token.slice(-4));
  });

  it("never repeats a secret", () => {
    const seen = new Set(Array.from({ length: 200 }, () => newGatewayToken().token));
    expect(seen.size).toBe(200);
  });

  it("reads a well-formed Bearer header and nothing else", () => {
    const { token } = newGatewayToken();
    expect(gatewayTokenFrom(`Bearer ${token}`)).toBe(token);
    expect(gatewayTokenFrom(`  Bearer ${token}  `)).toBe(token);
    expect(gatewayTokenFrom(null)).toBeNull();
    expect(gatewayTokenFrom("")).toBeNull();
    expect(gatewayTokenFrom(`Basic ${token}`)).toBeNull();
    expect(gatewayTokenFrom(token)).toBeNull();
    expect(gatewayTokenFrom(`Bearer ${token} extra`)).toBeNull();
    expect(gatewayTokenFrom(`Bearer ${token.slice(0, -1)}`)).toBeNull();
    expect(gatewayTokenFrom(`Bearer ${token}x`)).toBeNull();
    expect(gatewayTokenFrom(`Bearer sk_${token.slice(GATEWAY_TOKEN_PREFIX.length)}`)).toBeNull();
    expect(gatewayTokenFrom(`Bearer ${GATEWAY_TOKEN_PREFIX}${"!".repeat(43)}`)).toBeNull();
  });

  it("names a gateway in plain text only", () => {
    expect(gatewayNameError("Walmart AS2 box")).toBeNull();
    expect(gatewayNameError("")).not.toBeNull();
    expect(gatewayNameError("   ")).not.toBeNull();
    expect(gatewayNameError(undefined)).not.toBeNull();
    expect(gatewayNameError("x".repeat(81))).not.toBeNull();
    expect(gatewayNameError("bad\nname")).not.toBeNull();
  });
});

describe("partner transport", () => {
  const base = { senderQualifier: "ZZ", senderId: "PRIMEFOODS", receiverQualifier: "ZZ", receiverId: "TRADINGCO" };

  it("keeps manual delivery needing no gateway reference", () => {
    const r = partnerValues({ ...base, transport: "manual", gatewayRef: "ignored" });
    expect(r.ok).toBe(true);
    if (r.ok === true) { expect(r.value.transport).toBe("manual"); expect(r.value.gatewayRef).toBeNull(); }
  });

  it("accepts SFTP and AS2 only with a gateway reference", () => {
    for (const transport of ["sftp", "as2"]) {
      const ok = partnerValues({ ...base, transport, gatewayRef: "gw-trading.co_1" });
      expect(ok.ok).toBe(true);
      if (ok.ok === true) expect(ok.value.gatewayRef).toBe("gw-trading.co_1");
      expect(partnerValues({ ...base, transport }).ok).toBe(false);
      expect(partnerValues({ ...base, transport, gatewayRef: "   " }).ok).toBe(false);
    }
  });

  it("refuses a gateway reference that could escape a path or a config line", () => {
    for (const bad of ["../etc", "a b", "a/b", "a;b", "x".repeat(65), "naïve"]) {
      expect(partnerValues({ ...base, transport: "as2", gatewayRef: bad }).ok).toBe(false);
    }
  });

  it("refuses a transport we do not run", () => {
    expect(partnerValues({ ...base, transport: "ftp", gatewayRef: "x" }).ok).toBe(false);
  });
});

describe("gateway isolation (source guards)", () => {
  const publicRoutes = [
    "app/api/public/edi-gateway/inbound/route.ts",
    "app/api/public/edi-gateway/outbound/route.ts",
    "app/api/public/edi-gateway/outbound/[id]/route.ts",
    "app/api/public/edi-gateway/status/route.ts",
  ];

  it("every public gateway route authenticates first and uses the credential's organisation only", () => {
    for (const p of publicRoutes) {
      const src = strip(read(p));
      const auth = src.indexOf("authenticateGateway(req)");
      expect(auth, p).toBeGreaterThan(-1);
      const body = src.indexOf("await req.json");
      expect(body === -1 || body > auth, `${p} reads the body before authenticating`).toBe(true);
      expect(src, p).toContain("a.orgId");
      expect(src, p).not.toMatch(/\b(?:b|body)\b[^;\n]*\.orgId/);
    }
  });

  it("no gateway route lets Next cache its database calls (a cached claim or credential check is stale forever)", () => {
    // Found live: with the default fetch cache, an empty answer to ?limit=10 was replayed for ever while a never-used
    // limit worked, and a revoked credential could have kept authenticating.
    for (const p of publicRoutes) {
      const src = strip(read(p));
      expect(src, p).toContain('export const fetchCache = "force-no-store"');
      expect(src, p).toContain("export const revalidate = 0");
    }
  });

  it("the claim and the report are scoped to the organisation in every query", () => {
    const src = strip(read("lib/edi/gateway-server.ts"));
    expect(src).toContain("x.org_id = ${orgId}");
    expect(src).toContain("p.org_id = ${orgId}");
    expect(src).toContain("m.org_id = ${orgId}");
    expect(src).toContain("for update of x skip locked");
    expect(src).toMatch(/from\(ediMessages\)\.where\(and\(eq\(ediMessages\.id, id\), eq\(ediMessages\.orgId, orgId\)/);
    expect(src).toMatch(/\.where\(and\(eq\(ediGateways\.id, id\), eq\(ediGateways\.orgId, orgId\)/);
  });

  it("a failure may only release the claim it was made against, and a body is sized by what was read", () => {
    const src = strip(read("lib/edi/gateway-server.ts"));
    expect(src).toContain("eq(ediMessages.deliveryAttempts, attempt)");
    expect(src).toMatch(/claimedAt\} is not null/);
    expect(strip(read("app/api/public/edi-gateway/inbound/route.ts"))).toContain("Buffer.byteLength(raw");
    expect(src).toContain("edi-gateway-ip:");
  });

  it("a gateway can only report delivered on a file it was actually handed", () => {
    const src = strip(read("lib/edi/gateway-server.ts"));
    expect(src).toContain("if (!m.claimedAt)");
    expect(src).toContain("markMessageSent(orgId, id, null)");
  });

  it("the secret is never stored, audited or listed", () => {
    const schema = read("db/schema.ts");
    const at = schema.indexOf('pgTable("edi_gateways"');
    const table = schema.slice(at, at + 900);
    expect(table).toContain('"token_hash"');
    expect(table).not.toMatch(/varchar\("token"|text\("token"/);
    const src = strip(read("lib/edi/gateway-server.ts"));
    expect(src).not.toMatch(/meta:\s*\{[^}]*\btoken\b/);
    const list = src.slice(src.indexOf("export async function listGateways"), src.indexOf("export async function createGateway"));
    expect(list).not.toContain("tokenHash: ediGateways.tokenHash");
  });

  it("is reachable without a login cookie, and refused to AI connections", () => {
    expect(read("middleware.ts")).toContain('path.startsWith("/api/public/")');
    expect(read("lib/mcp/policy.ts")).toContain('"/api/public"');
    expect(read("lib/mcp/policy.ts")).toMatch(/\/api\/edi/);
  });
});
