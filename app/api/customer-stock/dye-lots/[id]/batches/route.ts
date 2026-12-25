/**
 * GET   → what helps plan: the last formula used for this colour, and how full each machine's next days are (?today&tz)
 * POST  → plan machine batches from what the dye lot holds { batches: [{ workCentreId, plannedStart?, liquorRatio?, formulaId?, shares[] }] }
 * PATCH → change a planned batch's liquor ratio { batchId, liquorRatio }
 * Planning moves no stock. Start, finish and cancel are the machine batch routes.
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { planningHints } from "@/lib/dyeing/planning-hints";
import { dyeLotDetail, planDyeBatches, setBatchRatio } from "@/lib/dyeing/dye-lot-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

type Ctx = { params: { id: string } };

async function gate() {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", userId: null };
  for (const m of ["customer_stock", "manufacturing"] as const) {
    const { error: modErr } = await requireModule(orgId!, m);
    if (modErr) return { error: modErr, orgId: "", userId: null };
  }
  if (!canPostInventoryTxn(role)) return { error: bad("You don't have permission to plan batches", 403), orgId: "", userId: null };
  return { error: null, orgId: orgId!, userId: ((session?.user as any)?.id ?? null) as string | null };
}

export async function GET(req: Request, { params }: Ctx) {
  const { error, orgId } = await gate();
  if (error) return error;
  const q = new URL(req.url).searchParams;
  return run("planning help", () => planningHints(orgId, params.id, q.get("today"), q.get("tz")));
}

export async function POST(req: Request, { params }: Ctx) {
  const { error, orgId, userId } = await gate();
  if (error) return error;
  const body = await readJson(req);
  return run("plan batches", () => planDyeBatches(orgId, params.id, body, userId));
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { error, orgId } = await gate();
  if (error) return error;
  const body = await readJson(req);
  return run("liquor ratio", async () => {
    const lot = await dyeLotDetail(orgId, params.id);
    const batch = lot.batches.find(b => b.id === body?.batchId);
    return setBatchRatio(orgId, batch?.id ?? "", body?.liquorRatio);
  });
}
