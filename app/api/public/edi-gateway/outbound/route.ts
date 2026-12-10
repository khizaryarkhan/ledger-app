/**
 * GET /api/public/edi-gateway/outbound?limit=10 → CLAIM the files that are ready to deliver, for partners set to SFTP or AS2.
 *
 * Claiming is one atomic statement, so two gateways polling at once never receive the same file. Each file is then
 * reported on with POST /api/public/edi-gateway/outbound/[id]. Authentication and isolation: lib/edi/gateway-server.ts.
 */
import { NextResponse } from "next/server";
import { authenticateGateway, claimOutbound } from "@/lib/edi/gateway-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Next 14 caches the database's own fetch() calls made inside a GET handler: without these two lines an early empty
// claim answer is replayed forever and a revoked credential keeps authenticating. The polled batch routes do the same.
export const fetchCache = "force-no-store";
export const revalidate = 0;

const NO_STORE = { "Cache-Control": "no-store" };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function GET(req: Request) {
  const a = await authenticateGateway(req);
  if (a.ok === false) return reply({ error: a.error }, a.status);
  const limit = Number(new URL(req.url).searchParams.get("limit") ?? 10);
  return reply({ files: await claimOutbound(a.orgId, Number.isFinite(limit) ? limit : 10) });
}
