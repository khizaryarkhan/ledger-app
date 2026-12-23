/**
 * GET  /api/customer-stock/rework → rework returns with their lines
 * POST /api/customer-stock/rework → record goods an exporter sent back (lib/dyeing/rework.ts; no ledger entry, no cost)
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { listReturns, receiveReturn } from "@/lib/dyeing/rework-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET() {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  return run("rework returns", async () => ({ returns: await listReturns(orgId!) }));
}

export async function POST(req: Request) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to receive stock", 403);
  const body = await readJson(req);
  return run("rework return", () => receiveReturn(orgId!, body, (session?.user as any)?.id ?? null));
}
