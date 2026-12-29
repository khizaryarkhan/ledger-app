/**
 * POST  /api/customer-stock/samples/[id]/dips { grams, ratio?, lines[], startId?, swatchPlace?, note?, sentDate?, newRound? } → record a lab dip
 * PATCH /api/customer-stock/samples/[id]/dips { sentDate } → everything dyed and not sent goes to the customer
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { addDip, sendDips } from "@/lib/dyeing/lab-dips-server";

type Ctx = { params: { id: string } };

/** Everyone in the organisation reads; who may receive goods may also record. */
async function gate(level: "read" | "write") {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", actor: null, name: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", actor: null, name: null };
  if (level !== "read" && !canPostInventoryTxn(role)) return { error: bad("You don't have permission to work on samples", 403), orgId: "", actor: null, name: null };
  return { error: null, orgId: orgId!, actor: (session?.user as { id?: string } | undefined)?.id ?? null, name: session?.user?.name ?? null };
}

export async function POST(req: Request, { params }: Ctx) {
  const { error, orgId, actor } = await gate("write");
  if (error) return error;
  const body = await readJson(req);
  return run("lab dip", () => addDip(orgId, params.id, body, actor));
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { error, orgId } = await gate("write");
  if (error) return error;
  const body = await readJson(req);
  return run("send lab dips", () => sendDips(orgId, params.id, body?.sentDate));
}
