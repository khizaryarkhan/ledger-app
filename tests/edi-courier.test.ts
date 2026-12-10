import { describe, expect, it } from "vitest";
import { fileTooBig, inboundOutcome, parseConfig, safeFileName, safeSegment } from "../gateway/courier/lib.mjs";

const tenant = (over: Record<string, unknown> = {}) => ({
  name: "acme",
  baseUrl: "https://app.example.com/some/path",
  tokenEnv: "ACME_TOKEN",
  partners: { walmart: { transport: "as2", as2Id: "WALMART", ownAs2Id: "ACME" } },
  ...over,
});

describe("courier path safety", () => {
  it("accepts plain names and refuses traversal", () => {
    expect(safeSegment("walmart-1")).toBe("walmart-1");
    expect(safeSegment("..")).toBeNull();
    expect(safeSegment("a/b")).toBeNull();
    expect(safeSegment("")).toBeNull();
    expect(safeSegment("x".repeat(65))).toBeNull();
  });

  it("reduces a file name to a plain name", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("C:\\x\\..\\evil name.x12")).toBe("evil_name.x12");
    expect(safeFileName("...hidden")).toBe("_hidden");
    expect(safeFileName("")).toBe("file.x12");
  });
});

describe("courier config", () => {
  it("accepts a valid config and keeps only the origin of the base URL", () => {
    const cfg = parseConfig({ tenants: [tenant()] });
    expect(cfg.tenants[0].baseUrl).toBe("https://app.example.com");
    expect(cfg.pollSeconds).toBe(30);
  });

  it("refuses http, duplicate tenants, bad env names and bad partners", () => {
    expect(() => parseConfig({ tenants: [tenant({ baseUrl: "http://app.example.com" })] })).toThrow(/https/);
    expect(() => parseConfig({ tenants: [tenant(), tenant()] })).toThrow(/twice/);
    expect(() => parseConfig({ tenants: [tenant({ tokenEnv: "lower" })] })).toThrow(/tokenEnv/);
    expect(() => parseConfig({ tenants: [tenant({ partners: { "../x": { transport: "as2" } } })] })).toThrow(/not allowed/);
    expect(() => parseConfig({ tenants: [tenant({ partners: { p: { transport: "ftp" } } })] })).toThrow(/transport/);
    expect(() => parseConfig({ tenants: [tenant({ partners: { p: { transport: "sftp", host: "h", username: "u", remoteDir: "/in" } } })] })).toThrow(/privateKeyPath/);
  });

  it("AS2 partners need both IDs as plain names, and a partner ID is unique across every tenant", () => {
    expect(() => parseConfig({ tenants: [tenant({ partners: { p: { transport: "as2" } } })] })).toThrow(/as2Id/);
    expect(() => parseConfig({ tenants: [tenant({ partners: { p: { transport: "as2", as2Id: "../X", ownAs2Id: "ME" } } })] })).toThrow(/as2Id/);
    const dup = { transport: "as2", as2Id: "SHARED", ownAs2Id: "ME" };
    expect(() => parseConfig({ tenants: [tenant({ partners: { a: dup, b: dup } })] })).toThrow(/two partners/);
    expect(() => parseConfig({ tenants: [tenant({ partners: { a: dup } }), tenant({ name: "other", tokenEnv: "OTHER_TOKEN", partners: { a: dup } })] })).toThrow(/two partners/);
  });

  it("defaults the OpenAS2 data folder", () => {
    expect(parseConfig({ tenants: [tenant()] }).as2Dir).toBe("/openas2-data");
  });

  it("clamps the poll interval", () => {
    expect(parseConfig({ tenants: [tenant()], pollSeconds: 1 }).pollSeconds).toBe(5);
    expect(parseConfig({ tenants: [tenant()], pollSeconds: 99999 }).pollSeconds).toBe(600);
  });
});

describe("inbound outcome", () => {
  it("only a definite refusal is final", () => {
    expect(inboundOutcome(200)).toBe("done");
    expect(inboundOutcome(400)).toBe("rejected");
    expect(inboundOutcome(422)).toBe("rejected");
    for (const s of [401, 403, 429, 500, 503]) expect(inboundOutcome(s)).toBe("retry");
  });

  it("caps file size at 2 MB", () => {
    expect(fileTooBig(2 * 1024 * 1024)).toBe(false);
    expect(fileTooBig(2 * 1024 * 1024 + 1)).toBe(true);
  });
});
