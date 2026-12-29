/** POST /api/customer-stock/samples/[id]/tests { testDate, fibres[], gsm?, width?, …, itemId } → what the lab found, and the fabric it is */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { testSample } from "@/lib/dyeing/samples-server";

/** Everyone in the organisation reads; who may receive goods may also record. */
async function gate(write: boolean) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", actor: null, name: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", actor: null, name: null };
  if (write && !canPostInventoryTxn(role)) return { error: bad("You don't have permission to work on samples", 403), orgId: "", actor: null, name: null };
  return { error: null, orgId: orgId!, actor: (session?.user as { id?: string } | undefined)?.id ?? null, name: session?.user?.name ?? null };
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId, actor } = await gate(true);
  if (error) return error;
  const body = await readJson(req);
  return run("test sample", () => testSample(orgId, params.id, body, actor));
}
