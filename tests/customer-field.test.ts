import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { jobRequestRefusal } from "@/lib/dyeing/job-duties";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
describe("adding a customer from a dye house form", () => {
  it("offers a new customer, colour, fabric or service at the foot of its list only, never as a second link", () => {
    for (const f of ["customer-field", "samples/sample-drawer", "samples/answer-drawer", "customer-orders/order-drawer", "customer-stock/receive-drawer", "customer-stock/rates-drawer", "customer-stock/service-drawer"]) {
      const s = read(`components/${f}.tsx`);
      expect(s, f).toContain("<option value={CREATE_NEW}>");
      expect(s, f).not.toMatch(/>\s*New (customer|colour|fabric|material|service|income account)[^<]*<\/button>/);
    }
  });
  it("is offered on every form that can start with a new customer", () => {
    for (const f of ["samples/sample-drawer", "customer-orders/order-drawer", "customer-stock/receive-drawer", "customer-stock/shades-drawer", "customer-stock/rates-drawer", "formulas/formula-drawer"])
      expect(read(`components/${f}.tsx`), f).toContain("<CustomerField");
  });
  it("opens the one real customer form", () => expect(read("components/customer-field.tsx")).toContain('<CreateNewDrawer kind="customer"'));
  it("may be done by the jobs that fill those forms, and nobody held to another job", () => {
    for (const j of ["store", "planner", "lab", "accounts"] as const) expect(jobRequestRefusal([j], "POST", "/api/parties/customers"), j).toBeNull();
    for (const j of ["kitchen", "machine", "dispatch", "buyer"] as const) expect(jobRequestRefusal([j], "POST", "/api/parties/customers"), j).toMatch(/add a customer/);
    for (const m of ["PATCH", "DELETE"]) expect(jobRequestRefusal(["planner"], m, "/api/parties/customers/x"), m).not.toBeNull();
  });
});
