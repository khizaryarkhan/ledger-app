import { describe, expect, it } from "vitest";
import { describeRequest, describeResult, labelFor, lookupLabel, titleFor } from "@/lib/pax/plain-request";
import { noteLabel, toolLabel } from "@/lib/pax/ui-shape";

describe("plain words for a proposed change", () => {
  it("names the action and the thing", () => {
    expect(titleFor("POST", "/api/parties/customers")).toBe("Create a customer");
    expect(titleFor("POST", "/api/invoices/3f2a1b4c-1111-4222-8333-444455556666/promises")).toBe("Add a promise to pay to an invoice");
    expect(titleFor("PATCH", "/api/invoices/3f2a1b4c-1111-4222-8333-444455556666")).toBe("Update an invoice");
    expect(titleFor("POST", "/api/documents/Payment")).toBe("Create a payment received");
    expect(titleFor("POST", "/api/payables/bills/3f2a1b4c-1111-4222-8333-444455556666/approve")).toBe("Approve a bill");
  });

  it("shows the fields in words, and an id as a linked record, never a bare uuid", () => {
    const p = describeRequest({ method: "POST", path: "/api/parties/customers", body: { name: "AM Merchandising Pvt Ltd", currency: "USD", status: "Active", countryId: "b68e2d96-5eed-47b7-bed9-302e53cbd7a7" } });
    expect(p.title).toBe("Create a customer");
    expect(p.fields).toEqual([
      { label: "Name", value: "AM Merchandising Pvt Ltd" },
      { label: "Currency", value: "USD" },
      { label: "Status", value: "Active" },
      { label: "Country", value: "linked record (…d7a7)" },
    ]);
  });

  it("turns lines into a table", () => {
    const p = describeRequest({ method: "POST", path: "/api/documents/Invoice", body: { lines: [{ description: "Design", qty: 2, rate: 50 }, { description: "Print", qty: 1, rate: 10 }] } });
    expect(p.tables[0]).toEqual({ label: "Lines", columns: ["Description", "Qty", "Rate"], rows: [["Design", "2", "50"], ["Print", "1", "10"]], more: 0 });
  });

  it("reads a QuickBooks change from the request inside it, without QuickBooks' bookkeeping fields", () => {
    const p = describeRequest({ method: "POST", path: "/api/qbo/api", body: { method: "POST", path: "customer", body: { DisplayName: "Zenith Corporation", PrimaryEmailAddr: { Address: "a@zenith.example" } } } });
    expect(p.title).toBe("Create a customer in QuickBooks");
    expect(p.fields).toEqual([{ label: "Display name", value: "Zenith Corporation" }, { label: "Primary email addr", value: "Address: a@zenith.example" }]);
    const u = describeRequest({ method: "POST", path: "/api/qbo/api", body: { method: "POST", path: "customer", body: { Id: "5", SyncToken: "2", sparse: true, DisplayName: "Zen" } } });
    expect(u.title).toBe("Update a customer in QuickBooks");
    expect(u.fields.map((f) => f.label)).not.toContain("Sync token");
  });

  it("says what happened in words, not as HTTP", () => {
    expect(describeResult("applied", 'HTTP 200 {"id":"b68e","name":"AM Merchandising Pvt Ltd","currency":"USD"}')).toBe("AM Merchandising Pvt Ltd");
    expect(describeResult("failed", 'HTTP 400 {"error":"A customer with that name already exists"}')).toBe("A customer with that name already exists");
    expect(describeResult("applied", 'HTTP 200 {"Customer":{"DisplayName":"Zenith"}}')).toBe("Zenith");
  });
});

describe("chips a person sees vs notes the model reads", () => {
  it("chips never show an API path", () => {
    expect(lookupLabel("/api/customers")).toBe("Looked up customers");
    expect(toolLabel("api_get", JSON.stringify({ path: "/api/parties/customers" }))).toBe("Looked up customers");
    expect(toolLabel("api_write", JSON.stringify({ method: "POST", path: "/api/parties/customers" }))).toBe("Prepared: Create a customer");
    for (const label of [toolLabel("api_get", '{"path":"/api/invoices"}'), toolLabel("list_api_routes", "{}"), toolLabel("qbo_api", '{"method":"GET","path":"query"}'), toolLabel("bible", '{"action":"search","query":"payment"}')]) {
      expect(label).not.toMatch(/\/api\/|^bible$/);
    }
  });
  it("the model's notes keep the route, so it knows where it looked", () => {
    expect(noteLabel("api_get", '{"path":"/api/invoices"}')).toBe("Read /api/invoices");
  });
  it("labels are humanised keys", () => {
    expect(labelFor("paymentTerms")).toBe("Payment terms");
    expect(labelFor("customerId")).toBe("Customer");
  });
});

describe("the card", () => {
  it("leads with plain words and keeps the exact request behind Technical details", () => {
    const src = require("fs").readFileSync("components/pax-action-card.tsx", "utf8");
    expect(src).toMatch(/describeRequest\(action(, action\.names)?\)/);
    expect(src).toMatch(/<details[\s\S]*Technical details[\s\S]*action\.method[\s\S]*<\/details>/);
    expect(src).toMatch(/describeResult\(status, result\)/);
  });
});
