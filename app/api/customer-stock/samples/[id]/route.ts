/**
 * GET   /api/customer-stock/samples/[id] → the sample with every fabric test
 * PUT   /api/customer-stock/samples/[id] → change an open sample
 * PATCH /api/customer-stock/samples/[id] { status: Open | Closed | Cancelled, reason? }
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { sampleDetail, setSampleStatus, updateSample } from "@/lib/dyeing/samples-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

type Ctx = { params: { id: string } };

/** Everyone in the organisation reads; who may receive goods may also record. */
async function gate(write: boolean) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", actor: null, name: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", actor: null, name: null };
  if (write && !canPostInventoryTxn(role)) return { error: bad("You don't have permission to work on samples", 403), orgId: "", actor: null, name: null };
  return { error: null, orgId: orgId!, actor: (session?.user as { id?: string } | undefined)?.id ?? null, name: session?.user?.name ?? null };
}

export async function GET(_req: Request, { params }: Ctx) {
  const { error, orgId } = await gate(false);
  if (error) return error;
  return run("sample", () => sampleDetail(orgId, params.id));
}

export async function PUT(req: Request, { params }: Ctx) {
  const { error, orgId, actor } = await gate(true);
  if (error) return error;
  const body = await readJson(req);
  return run("change sample", () => updateSample(orgId, params.id, body, actor));
}

export async function PATCH(req: Request, { params }: Ctx) {
  const { error, orgId } = await gate(true);
  if (error) return error;
  const body = await readJson(req);
  return run("sample status", () => setSampleStatus(orgId, params.id, body?.status, body?.reason));
}
