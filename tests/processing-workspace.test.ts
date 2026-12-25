import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { API_OWNERS, PAGE_OWNERS, findRule } from "@/lib/modules";

// Processing is a workspace (menu) for businesses that work on goods their customers own. It moves NO URL: every screen keeps its address, so
// no bookmark or link breaks. These guards pin the three things that make it safe: who sees it, which menu each screen belongs to, and that
// the customer-only screens are gated by the module, not merely hidden.

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const sidebar = read("components/sidebar.tsx");
const hook = read("components/use-workspaces.ts");
const between = (text: string, from: string, to: string) => text.slice(text.indexOf(from), text.indexOf(to));

const supplyChain = between(sidebar, "const supplyChainSections", "const processingSections");
const processing = between(sidebar, "const processingSections", "const paxSections");
const hrefs = (block: string) => [...block.matchAll(/href:\s*"([^"]+)"/g)].map(m => m[1]);

const CUSTOMER_ONLY = [
  "/supply-chain/customer-stock", "/supply-chain/customer-deliveries", "/supply-chain/rework-returns", "/supply-chain/loss-claims",
  "/supply-chain/customer-statement", "/supply-chain/margin", "/supply-chain/customer-materials",
  // Machine batches, formulas and batch reports exist only for processing work, so Supply Chain no longer lists them.
  "/supply-chain/loads", "/supply-chain/formulas", "/supply-chain/load-reports",
  "/supply-chain/schedule", "/supply-chain/dyehouse", "/supply-chain/jobs", "/supply-chain/my-work", "/supply-chain/station",
];
const SHARED = ["/supply-chain/work-centres"];
// Links that belong to other workspaces' URL space and are named in the existing shared-screen rule, not pages under their own folder here.
const BORROWED = ["/accounting/reports/stock-status", "/accounting/trade/purchase-orders"];

describe("Processing menu", () => {
  it("lists every customer-only screen, and Supply Chain no longer does", () => {
    for (const h of CUSTOMER_ONLY) {
      expect(hrefs(processing), h).toContain(h);
      expect(hrefs(supplyChain), h).not.toContain(h);
    }
  });

  it("shares only work centres with Supply Chain (BOM operations and manufacturing orders cost labour from it)", () => {
    for (const h of SHARED) {
      expect(hrefs(processing), h).toContain(h);
      expect(hrefs(supplyChain), h).toContain(h);
    }
  });

  it("orders the menu the way a job moves: receive, plan, dye, deliver", () => {
    const steps = ["/supply-chain/customer-stock", "/supply-chain/dye-lots", "/supply-chain/schedule", "/supply-chain/station", "/supply-chain/loads", "/supply-chain/customer-deliveries"];
    const order = hrefs(processing).filter(h => steps.includes(h));
    expect(order).toEqual(steps);
  });

  it("links customers, invoices, suppliers and bills, and keeps this menu on them and on their documents", () => {
    for (const h of ["/customers", "/invoices", "/payables/suppliers", "/payables/bills"]) {
      expect(hrefs(processing), h).toContain(h);
      expect(between(hook, "const isSharedEntity", "const pathDepartment"), h).toContain(`"${h}"`);
    }
    expect(between(hook, "const isBorrowedByProcessing", "const pathDepartment")).toContain('pathname.startsWith("/accounting/new/")');
  });

  it("lists all four purchase screens together, and offers the board as a list only", () => {
    const purchases = between(processing, 'label: "Purchases"', 'label: "Dyes and chemicals"');
    expect(hrefs(purchases)).toEqual(["/payables/suppliers", "/accounting/trade/purchase-orders", "/supply-chain/receiving", "/payables/bills"]);
    expect(hrefs(processing)).toContain("/board");
    expect(hook).toContain('pathname === "/board"');
    expect(read("app/(app)/board/page.tsx")).toMatch(/\{!listOnly && \(/);
  });

  it("has the dye and chemical stock screens, and keeps this menu on them", () => {
    const stock = between(processing, 'label: "Dyes and chemicals"', 'label: "Reports"');
    expect(hrefs(stock)).toEqual(["/accounting/products", "/accounting/reports/stock-status", "/supply-chain/reorder", "/supply-chain/adjustments", "/accounting/reports/lot-traceability"]);
    for (const h of ["/supply-chain/reorder", "/supply-chain/adjustments"]) {
      expect(between(hook, "const isBorrowedByProcessing", "const pathDepartment"), h).toContain(h);
    }
  });

  it("never names a group Other, More or Misc", () => {
    expect(processing).not.toMatch(/label:\s*"(Other|Others|More|Misc)"/);
  });

  it("every link points at a page that exists (no URL was moved or invented)", () => {
    for (const h of hrefs(processing).filter(x => !BORROWED.includes(x))) {
      expect(existsSync(join(process.cwd(), `app/(app)${h}/page.tsx`)), h).toBe(true);
    }
  });

  it("borrowed links are named in the shared-screen rule, so reaching them never snaps the menu elsewhere", () => {
    const sharedBlock = between(hook, "const isSharedEntity", "const pathDepartment");
    expect(sharedBlock).toContain("/accounting/trade/purchase-orders");
    expect(sharedBlock).toContain("/accounting/reports");
    expect(sharedBlock).toContain("/supply-chain/receiving");
  });
});

describe("Processing workspace visibility", () => {
  it("is offered only to an organisation with the customer-owned-stock module", () => {
    expect(hook).toMatch(/on\("customer_stock"\) \? \[\{ key: "processing"/);
    expect(hook).toMatch(/processing: on\("customer_stock"\)/);
  });

  it("claims the customer-only URLs, and checks them before Supply Chain", () => {
    const claimed = between(hook, "const isProcessing =", "const isProcessingShared");
    for (const h of CUSTOMER_ONLY) expect(claimed, h).toContain(h);
    expect(hook.indexOf(": isProcessing ?")).toBeGreaterThan(-1);
    expect(hook.indexOf(": isProcessing ?")).toBeLessThan(hook.indexOf(": isSupplyChain ?"));
  });

  it("keeps the workspace the user came from on a shared screen, defaulting to Supply Chain as before", () => {
    const shared = between(hook, "const isProcessingShared =", "const isChrome");
    for (const h of SHARED) expect(shared, h).toContain(h);
    expect(hook).toMatch(/isProcessingShared \? \(lastDept === "processing" && deptVisible\.processing \? "processing" : "supplychain"\)/);
  });
});

describe("Customer-only screens are gated by the module, not just hidden", () => {
  it("page and API owners are the customer-owned-stock module", () => {
    for (const h of CUSTOMER_ONLY.filter(x => !["/supply-chain/loads", "/supply-chain/formulas", "/supply-chain/load-reports", "/supply-chain/schedule", "/supply-chain/station"].includes(x))) {
      expect(findRule(PAGE_OWNERS, h)?.owner, h).toBe("customer_stock");
    }
    expect(findRule(API_OWNERS, "/api/production/margin")?.owner).toBe("customer_stock");
    expect(findRule(API_OWNERS, "/api/customer-stock/statement")?.owner).toBe("customer_stock");
  });

  it("the margin rule is listed above the broader production rule (first match wins)", () => {
    const i = API_OWNERS.findIndex(r => r.path === "/api/production/margin");
    const j = API_OWNERS.findIndex(r => r.path === "/api/production");
    expect(i).toBeGreaterThan(-1);
    expect(i).toBeLessThan(j);
  });

  it("the shared screens stay with Manufacturing", () => {
    for (const h of SHARED) expect(findRule(PAGE_OWNERS, h)?.owner, h).toBe("manufacturing");
  });
});
