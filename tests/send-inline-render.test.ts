import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SendInline } from "@/components/send-invoices/send-panel";

(globalThis as any).React = React;

const noop = () => {};
const group = (key: string, label: string, emails: string[], n = 1) => ({
  key, label, emails, warnings: [] as string[],
  rows: Array.from({ length: n }, (_, i) => ({ inv: { id: `${key}${i}`, invoiceNumber: `${i + 1}` } })),
});
const state = (over: Record<string, any> = {}) => ({
  sendable: [group("a", "Acme", ["ap@acme.test"], 2)], noEmail: [], candidates: [], mergedDomains: new Set(), setMergedDomains: noop,
  multiGroup: false, willSplit: false, tos: {}, setTos: noop, cc: "", setCc: noop, ccRep: false, toggleCcRep: noop,
  repInfo: { names: [], missing: [] }, subject: "Open Invoices — Ref {ref}", setSubject: noop,
  attachStatement: true, setAttachStatement: noop, attachPdf: true, setAttachPdf: noop, includePortal: true, setIncludePortal: noop,
  ...over,
}) as any;
const html = (s: any) => renderToStaticMarkup(React.createElement(SendInline, { s }));

describe("the Customer Inbox composer offers the same send options as the drawer", () => {
  it("shows To, CC, Subject and what to include", () => {
    const out = html(state());
    expect(out).toContain("ap@acme.test");
    for (const word of ["To", "CC", "Subject", "Statement", "Invoice PDFs", "Portal link", "CC the rep"]) expect(out).toContain(word);
  });

  it("keeps the {ref} placeholder in the subject, never a literal reference", () => {
    expect(html(state())).toContain("Ref {ref}");
  });

  it("says when it will go as several emails, one per recipient, each with its own To", () => {
    const s = state({
      sendable: [group("a", "Acme North", ["n@acme.test"]), group("b", "Acme South", ["s@other.test"])],
      multiGroup: true, willSplit: true,
    });
    const out = html(s);
    expect(out).toContain("2 separate emails");
    expect(out).toContain("n@acme.test");
    expect(out).toContain("s@other.test");
  });

  it("collapses a long recipient list behind a Show all control", () => {
    const many = ["a", "b", "c", "d", "e"].map(k => group(k, `Cust ${k}`, [`${k}@x.test`]));
    const out = html(state({ sendable: many, multiGroup: true, willSplit: true }));
    expect(out).toContain("Show all 5 recipients");
    expect(out).not.toContain("e@x.test");
  });

  it("warns when a rep has no email to copy", () => {
    const out = html(state({ ccRep: true, repInfo: { names: ["Niamh"], missing: ["Niamh"] } }));
    expect(out).toContain("No email address on file for Niamh");
  });
});
