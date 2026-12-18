import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { microsoftInternetHeaders } from "@/lib/microsoft";

describe("Microsoft Graph custom headers", () => {
  it("only ever sends headers whose name starts with x-", () => {
    const headers = microsoftInternetHeaders({
      messageId: "<abc.def@primeaccountax.com>",
      inReplyTo: "<prev.id@example.com>",
    });
    expect(headers.length).toBe(2);
    for (const h of headers) expect(h.name.toLowerCase().startsWith("x-")).toBe(true);
  });

  it("never names the standard threading headers Graph rejects", () => {
    const names = microsoftInternetHeaders({ messageId: "<a@b>", inReplyTo: "<c@d>" }).map((h) => h.name.toLowerCase());
    for (const banned of ["message-id", "in-reply-to", "references"]) expect(names).not.toContain(banned);
  });

  it("sends no headers when there is nothing to carry", () => {
    expect(microsoftInternetHeaders({})).toEqual([]);
  });

  it("sendMicrosoft builds its headers through the helper, not by hand", () => {
    const src = readFileSync("lib/microsoft.ts", "utf8");
    expect(src).toContain("microsoftInternetHeaders(opts)");
    expect(src).not.toMatch(/name:\s*"Message-ID"/);
  });
});
