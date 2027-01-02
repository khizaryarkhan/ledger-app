/**
 * GET  /api/customer-stock/samples → { samples } what customers sent to be tested and matched, newest first
 * POST /api/customer-stock/samples → record one { partyId, receivedDate, hasFabric, shadeId | colour, statedFabric?, itemId?, … }
 * PATCH /api/customer-stock/samples { ids, rush?, neededBy? } → { changed } several open samples at once
 * A sample is never stock (lib/dyeing/samples.ts).
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { createSample, listSamples, planSamples } from "@/lib/dyeing/samples-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

/** Everyone in the organisation reads; who may receive goods may also record. */
async function gate(write: boolean) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", actor: null, name: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", actor: null, name: null };
  if (write && !canPostInventoryTxn(role)) return { error: bad("You don't have permission to work on samples", 403), orgId: "", actor: null, name: null };
  return { error: null, orgId: orgId!, actor: (session?.user as { id?: string } | undefined)?.id ?? null, name: session?.user?.name ?? null };
}

export async function GET() {
  const { error, orgId } = await gate(false);
  if (error) return error;
  return run("samples", async () => ({ samples: await listSamples(orgId) }));
}

export async function PATCH(req: Request) {
  const { error, orgId } = await gate(true);
  if (error) return error;
  const body = await readJson(req);
  return run("plan samples", () => planSamples(orgId, body));
}

export async function POST(req: Request) {
  const { error, orgId, actor } = await gate(true);
  if (error) return error;
  const body = await readJson(req);
  return run("record sample", () => createSample(orgId, body, actor));
}
