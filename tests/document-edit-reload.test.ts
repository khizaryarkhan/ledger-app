import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Reopening a posted document and saving it re-posts it from what the form
 * loaded. Anything the save SENDS but the loader does not READ BACK silently
 * changes the document on an unrelated edit: an inclusive-pricing invoice came
 * back exclusive (tax added on top), and a line taxed through a native tax code
 * came back with no tax at all. This pins that the loader restores them.
 */
const src = readFileSync(join(__dirname, "..", "components", "new-document-form.tsx"), "utf8");
const loader = src.slice(src.indexOf("Reopening must restore HOW amounts were entered"));

describe("editing a saved document restores everything the save sends", () => {
  it("restores the inclusive / exclusive pricing mode", () => {
    expect(loader).toMatch(/setPricing\(p\.pricing === "inclusive"/);
  });

  it("restores each line's native tax code and sales SKU", () => {
    expect(loader).toMatch(/taxCodeId:\s*l\.taxCodeId/);
    expect(loader).toMatch(/skuId:\s*l\.skuId/);
  });

  it("the save still sends the same fields (so the pair stays in step)", () => {
    expect(src).toMatch(/payload\.pricing = pricing/);
    expect(src).toMatch(/taxCodeId: l\.taxCodeId \|\| null/);
    expect(src).toMatch(/skuId: l\.skuId \|\| null/);
  });
});

describe("editing keeps ledger dimensions and PO links", () => {
  it("restores the PO line a bill line was staged from", () => {
    expect(loader).toMatch(/poLineId:\s*l\.poLineId/);
  });
  it("the edit path re-inserts project and cost centre on journal lines", () => {
    const docs = readFileSync(join(__dirname, "..", "lib", "accounting", "documents.ts"), "utf8");
    const edit = docs.slice(docs.indexOf("await db.insert(journalLines).values(built.map"));
    expect(edit.slice(0, 900)).toMatch(/projectId:\s*l\.projectId/);
    expect(edit.slice(0, 900)).toMatch(/costCentreId:\s*l\.costCentreId/);
  });
});

describe("receipt-matched bills and trade documents keep what the form shows", () => {
  it("the receipt-bill save sends the received date and control class/location and uploads attachments", () => {
    const i = src.indexOf("receiptIds: stagedReceipts.map");
    const block = src.slice(i, i + 1200);
    expect(block).toMatch(/receivedDate/);
    expect(block).toMatch(/controlClassId/);
    expect(block).toMatch(/finish\(\{ docNumber: d\.docNumber, txnNo: d\.txnNo \}, d\.id\)/);
  });
  it("trade documents are not offered native tax codes or inclusive pricing", () => {
    expect(src).toMatch(/cfg\.tax && !cfg\.trade \? fetch\("\/api\/accounting\/tax-codes"\)/);
    expect(src).toMatch(/right=\{cfg\.tax && !cfg\.trade && \(/);
  });
  it("a failed Payables bridge is reported, not swallowed", () => {
    const docs = readFileSync(join(__dirname, "..", "lib", "accounting", "documents.ts"), "utf8");
    expect(docs).not.toMatch(/bridgeNativeBill\([^\n]*\.catch\(e => console\.error/);
  });
});

describe("an invoice made from shipments keeps its cost-already-booked flag on edit", () => {
  it("is read back on reload and sent on save, so COGS and stock are not booked twice", () => {
    expect(loader).toMatch(/costedAtShipment:\s*l\.costedAtShipment/);
    expect(src).toMatch(/costedAtShipment:\s*l\.costedAtShipment \? true : undefined \}\)\)/);
  });
});
