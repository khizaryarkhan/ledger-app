/** The records behind a prepared change (database half of changes.ts). READ-ONLY: it says what the change would be, and writes nothing. */

import { db } from "@/db";
import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { apItems, apSuppliers, dyeLots, itemSupplierSkus, organisations, processBatches, workCentres } from "@/db/schema";
import { dyeLotDetail } from "@/lib/dyeing/dye-lot-server";
import { jobRequestRefusal, refusal } from "@/lib/dyeing/job-duties";
import { lateForecast } from "@/lib/dyeing/late-server";
import { planningHints } from "@/lib/dyeing/planning-hints";
import { requiresLabDip } from "@/lib/dyeing/preflight";
import { dyeSettings, shadeByBatch } from "@/lib/dyeing/preflight-server";
import { scheduleFacts } from "@/lib/dyeing/schedule-server";
import { REPORT_CHECK } from "@/lib/dyeing/testing";
import { orderOptions } from "@/lib/inventory/order-options";
import { reorderSuggestions } from "@/lib/inventory/reorder-server";
import { hasModule, MODULES } from "@/lib/modules";
import { canWriteShared, roleAllows } from "@/lib/roles";
import { CHANGES, moveBatch, orderChemicals, pick, planBatches, recordCheck, saveJob, type ChangeKind, type ChangeRequest, type Outcome, type WorldBatch, type WorldMachine, type WorldOrder } from "@/lib/pax/dyeing/changes";
import type { Caller } from "@/lib/pax/dyeing/run-server";

const num = (v: unknown) => Number(v ?? 0), orNull = (v: unknown) => (v == null ? null : Number(v));

/** Why this person may not make this change, in the screen's own words, said before a card is shown. The route decides again at Apply. */
export function changeRefusal(kind: ChangeKind, who: Omit<Caller, "orgId">, enabledModules: unknown): string | null {
  const c = CHANGES[kind], admin = who.role === "company_admin" || who.role === "super_admin", custom = who.role === "super_admin" ? null : who.custom;
  if (!admin && who.role !== "company_user") return `Your login may not ${c.what}.`;
  for (const m of ["customer_stock", "manufacturing"] as const) if (!hasModule(enabledModules, m)) return `${MODULES[m].label} is not enabled for this organisation.`;
  const mayWrite = c.admin ? canWriteShared(custom) : (kind === "plan_batches" || roleAllows(custom, "manufacturing", "POST")) && (!["plan_batches", "save_job"].includes(kind) || roleAllows(custom, "customer_stock", "POST"));   // both for a rescue, as Dates at Risk asks
  if (!mayWrite) return `Your role (${custom!.name}) may look but not ${c.what}.`;
  if (c.admin) return admin ? null : who.job ? refusal(who.job, c.duty) : `Only an administrator or a buyer may ${c.what}.`;
  const route = { move_batch: "/api/production/schedule", save_job: "/api/production/late", plan_batches: "/api/customer-stock/dye-lots/x/batches", record_check: "/api/production/batches/x/checks", order_chemicals: "" }[kind];
  return jobRequestRefusal(who.job, "POST", route);
}

async function machinesOf(orgId: string, tz: number): Promise<WorldMachine[]> {
  const [wcs, { stops }] = await Promise.all([db.select().from(workCentres).where(eq(workCentres.orgId, orgId)).orderBy(asc(workCentres.name)), scheduleFacts(orgId, tz)]), now = Date.now(), down = new Set(stops.filter(s => s.open && s.start <= now).map(s => s.workCentreId));
  return wcs.map(w => ({ id: w.id, name: w.name, active: w.status === "Active", dyes: !w.steps?.length || w.steps.includes("dye"), uom: w.loadUom, maxLoad: orNull(w.maxLoad), minLoad: orNull(w.minLoad), depths: w.shadeDepths, down: down.has(w.id) }));
}
async function batchesOf(orgId: string, statuses: string[]): Promise<WorldBatch[]> {
  const rows = await db.select({ b: processBatches, lot: dyeLots.dyeLotNo }).from(processBatches).leftJoin(dyeLots, eq(dyeLots.id, processBatches.dyeLotId)).where(and(eq(processBatches.orgId, orgId), inArray(processBatches.status, statuses))), depths = await shadeByBatch(orgId, rows.filter(r => r.b.status === "Planned").map(r => r.b.id));
  return rows.map(({ b, lot }) => ({ id: b.id, no: b.batchNo ?? "Batch", lot, status: b.status, day: b.plannedStart, machineId: b.workCentreId, qty: num(b.plannedQty), depth: depths.get(b.id)?.depth ?? null }));
}

/** What Reorder suggests, as the order form would fill it: the preferred supplier's own SKU, at the level it quotes in, in whole packs. */
async function ordersOf(orgId: string): Promise<WorldOrder[]> {
  const { groups } = await reorderSuggestions([orgId]), ids = groups.flatMap(g => g.rows.map(r => r.id));
  if (!ids.length) return [];
  const [[org], links, items, suppliers] = await Promise.all([
    db.select({ currency: organisations.currency }).from(organisations).where(eq(organisations.id, orgId)).limit(1), db.select().from(itemSupplierSkus).where(and(eq(itemSupplierSkus.orgId, orgId), inArray(itemSupplierSkus.itemId, ids))).orderBy(asc(itemSupplierSkus.createdAt)),
    db.select().from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, ids))), db.select({ id: apSuppliers.id, currency: apSuppliers.currency }).from(apSuppliers).where(eq(apSuppliers.orgId, orgId)),
  ]);
  const home = org?.currency || null, item = new Map(items.map(i => [i.id, i])), money = new Map(suppliers.map(s => [s.id, s.currency?.trim() || null]));
  return groups.map((g): WorldOrder => {
    const own = g.supplierId ? money.get(g.supplierId) ?? null : null;
    return {
      supplierId: g.supplierId, supplier: g.supplierName, refused: own && home && own !== home ? `${g.supplierName} is paid in ${own}, and the exchange rate has to be entered on the order` : null,
      lines: g.rows.filter(r => r.suggestedQty > 0).map(r => {
        const it = item.get(r.id)!, mine = links.filter(l => l.itemId === r.id && l.supplierId === g.supplierId), link = mine.find(l => l.isPreferred) ?? mine[0], opts = orderOptions(it.baseUom ?? null, link ? [link] : [], g.supplierId ?? "");
        const level = link?.priceBasis === "inner" || link?.priceBasis === "outer" ? link.priceBasis : "supplier", o = opts.find(x => x.packLevel === level) ?? opts[0], price = o.unitPrice == null ? null : Math.round(o.unitPrice * 1e6) / 1e6, per = o.unitsPerOrderUnit || 1;
        const qty = per > 1 ? Math.ceil(r.suggestedQty / per - 1e-9) : Math.round((r.suggestedQty / per) * 1e6) / 1e6, amount = price == null ? 0 : Math.round(qty * price * 100) / 100;
        return { itemId: r.id, item: r.name, text: `${qty} ${o.orderUom || "units"} ${r.name}`, line: !link || !amount ? null : {
          itemId: r.id, accountId: null, description: r.name, qty, rate: price, amount, taxRateId: it.purchaseTaxRateId || it.taxRateId || null, orderUom: o.orderUom || null, packLevel: o.packLevel, unitsPerOrderUnit: per, supplierSkuId: link.id, priceLevel: o.packLevel, priceUom: o.orderUom || null, unitsPerPriceUnit: per, priceInput: price,
        } };
      }),
    };
  });
}

export async function prepareChange(who: Caller, r: ChangeRequest, today: string, tz: number): Promise<Outcome> {
  const [org] = await db.select({ modules: organisations.enabledModules }).from(organisations).where(eq(organisations.id, who.orgId)).limit(1), refused = changeRefusal(r.change, who, org?.modules);
  if (refused) return { ok: false, error: refused };
  switch (r.change) {
    case "move_batch": { const [batches, machines] = await Promise.all([batchesOf(who.orgId, ["Planned", "Running"]), machinesOf(who.orgId, tz)]); return moveBatch(r, { batches, machines, today }); }
    case "save_job": return saveJob(r, { jobs: (await lateForecast(who.orgId, today, tz)).jobs, today, tz });
    case "record_check": return recordCheck(r, { batches: await batchesOf(who.orgId, ["Running", "Done"]), reportCheck: REPORT_CHECK });
    case "order_chemicals": return orderChemicals(r, { orders: await ordersOf(who.orgId), today });
    case "plan_batches": {
      const lots = await db.select({ id: dyeLots.id, no: dyeLots.dyeLotNo }).from(dyeLots).where(eq(dyeLots.orgId, who.orgId)), got = pick(lots, r.dyeLot, l => l.no, "dye lots");
      if (got.ok === false) return { ok: false, error: got.error };
      const [d, hints, machines, settings] = await Promise.all([dyeLotDetail(who.orgId, got.row.id), planningHints(who.orgId, got.row.id, today, tz), machinesOf(who.orgId, tz), dyeSettings(who.orgId)]);
      return planBatches(r, { machines, today, lot: {
        id: d.id, no: d.dyeLotNo, due: d.expectedDate, days: hints.days, formula: hints.formulaId ? { id: hints.formulaId, from: hints.formulaFrom ?? "the one on file" } : null, labDipPending: d.labDip === "pending" && !d.isSample && requiresLabDip(d.processes, settings.labDipProcesses),
        lines: d.lines.map(l => ({ key: l.lotId, label: l.label, kg: l.unbatchedKg, rolls: l.unbatchedRolls, weights: l.unbatchedWeights })),
      } });
    }
  }
}
