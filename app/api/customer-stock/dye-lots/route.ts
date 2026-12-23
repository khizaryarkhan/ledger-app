/**
 * GET  /api/customer-stock/dye-lots                    → { lots, waiting, shades }
 * GET  /api/customer-stock/dye-lots?suggest=<process>  → { next } the next lot number in that process's style
 * POST /api/customer-stock/dye-lots                    → create { dyeLotNo, processes?, expectedDate?, labDip?, shadeId?, lines[] }
 */

import { db } from "@/db";
import { asc, eq } from "drizzle-orm";
import { shades } from "@/db/schema";
import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { createDyeLot, listDyeLots, suggestLotNo, waitingLines } from "@/lib/dyeing/dye-lot-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const suggest = new URL(req.url).searchParams.get("suggest");
  if (suggest !== null) return run("dye lot number", async () => ({ next: await suggestLotNo(orgId!, suggest || null) }));
  return run("dye lots", async () => ({
    lots: await listDyeLots(orgId!),
    waiting: await waitingLines(orgId!),
    shades: await db.select({ id: shades.id, partyId: shades.partyId, name: shades.name }).from(shades).where(eq(shades.orgId, orgId!)).orderBy(asc(shades.name)),
  }));
}

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to make a dye lot", 403);
  const body = await readJson(req);
  return run("create dye lot", () => createDyeLot(orgId!, body, (session?.user as any)?.id ?? null));
}
