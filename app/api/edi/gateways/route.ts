/**
 * GET  /api/edi/gateways          → the organisation's gateway credentials (name, last four, last used, revoked); never the secret
 * POST /api/edi/gateways { name } → a new credential. The secret is returned HERE, ONCE, and is not stored.
 * Admin-only. The gateway uses it on /api/public/edi-gateway/*. Rules: lib/edi/gateway-server.ts.
 */
import { NextResponse } from "next/server";
import { ok, requireOrg } from "@/lib/api";
import { createGateway, listGateways } from "@/lib/edi/gateway-server";
import { ediGuard, ediFail } from "../_shared";

export async function GET() {
  const g = await ediGuard(await requireOrg(), "admin");
  if (g.error) return g.error;
  return ok(await listGateways(g.orgId!));
}

export async function POST(req: Request) {
  const g = await ediGuard(await requireOrg(), "admin");
  if (g.error) return g.error;
  const b = await req.json().catch(() => ({}));
  try {
    const created = await createGateway(g.orgId!, b?.name, g.actorId);
    return NextResponse.json(created, { headers: { "Cache-Control": "no-store" } });
  } catch (e) { return ediFail(e); }
}
