import { describe, expect, it } from "vitest";
import { genEmailRef } from "@/lib/email-ref";
import { extractEmailRef, headerValue } from "@/lib/email-reply-match";

describe("extractEmailRef", () => {
  it("finds the reference in a reply subject", () => {
    expect(extractEmailRef("Re: Open Invoices — Ref AR-261006-GOMK")).toBe("AR-261006-GOMK");
  });

  it("is case-insensitive and returns it upper-cased", () => {
    expect(extractEmailRef("RE: statement ar-261006-gomk please")).toBe("AR-261006-GOMK");
  });

  it("reads back every reference genEmailRef can make", () => {
    for (let i = 0; i < 200; i++) {
      const ref = genEmailRef();
      expect(extractEmailRef(`Re: Open Invoices — Ref ${ref}`)).toBe(ref);
    }
  });

  it("returns null when the subject carries none", () => {
    expect(extractEmailRef("Re: invoice 8449")).toBeNull();
    expect(extractEmailRef("")).toBeNull();
    expect(extractEmailRef(null)).toBeNull();
    expect(extractEmailRef("AR-12-AB")).toBeNull();
  });
});

describe("headerValue", () => {
  const headers = [
    { name: "In-Reply-To", value: " <abc@x.com> " },
    { name: "Subject", value: "hi" },
  ];

  it("reads a header regardless of case, trimmed", () => {
    expect(headerValue(headers, "in-reply-to")).toBe("<abc@x.com>");
  });

  it("returns null for a missing header or list", () => {
    expect(headerValue(headers, "references")).toBeNull();
    expect(headerValue(undefined, "in-reply-to")).toBeNull();
  });
});
