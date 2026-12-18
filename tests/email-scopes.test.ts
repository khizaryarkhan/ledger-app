import { afterEach, describe, expect, it } from "vitest";
import {
  GMAIL_READ_SCOPE,
  GMAIL_VERIFIED_SCOPES,
  gmailScopeParam,
  hasReadAccess,
  microsoftScopeParam,
} from "@/lib/email-scopes";

const ORIGINAL = process.env.GMAIL_READ_SCOPE_ENABLED;
afterEach(() => {
  if (ORIGINAL === undefined) delete process.env.GMAIL_READ_SCOPE_ENABLED;
  else process.env.GMAIL_READ_SCOPE_ENABLED = ORIGINAL;
});

describe("Gmail scopes", () => {
  it("never asks production for the unverified read scope by default", () => {
    delete process.env.GMAIL_READ_SCOPE_ENABLED;
    expect(gmailScopeParam()).not.toContain(GMAIL_READ_SCOPE);
    expect(gmailScopeParam().split(" ")).toEqual([...GMAIL_VERIFIED_SCOPES]);
  });

  it("adds the read scope only when the flag is exactly 1", () => {
    process.env.GMAIL_READ_SCOPE_ENABLED = "true";
    expect(gmailScopeParam()).not.toContain(GMAIL_READ_SCOPE);
    process.env.GMAIL_READ_SCOPE_ENABLED = "1";
    expect(gmailScopeParam()).toContain(GMAIL_READ_SCOPE);
  });

  it("keeps the send scope in both modes", () => {
    delete process.env.GMAIL_READ_SCOPE_ENABLED;
    expect(gmailScopeParam()).toContain("gmail.send");
    process.env.GMAIL_READ_SCOPE_ENABLED = "1";
    expect(gmailScopeParam()).toContain("gmail.send");
  });
});

describe("read access detection", () => {
  it("treats a send-only grant as unable to read", () => {
    expect(hasReadAccess("gmail", "https://www.googleapis.com/auth/gmail.send")).toBe(false);
    expect(hasReadAccess("microsoft", "Mail.Send User.Read")).toBe(false);
    expect(hasReadAccess("gmail", null)).toBe(false);
  });

  it("recognises a read grant", () => {
    expect(hasReadAccess("gmail", `${GMAIL_READ_SCOPE} https://www.googleapis.com/auth/gmail.send`)).toBe(true);
    expect(hasReadAccess("microsoft", "https://graph.microsoft.com/Mail.ReadWrite")).toBe(true);
  });
});

describe("Microsoft scopes", () => {
  it("asks for read and send", () => {
    expect(microsoftScopeParam()).toContain("Mail.ReadWrite");
    expect(microsoftScopeParam()).toContain("Mail.Send");
  });
});
