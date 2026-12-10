/**
 * POST /api/public/edi-gateway/outbound/[id] { delivered: boolean, detail?: string } → how a claimed file went.
 *
 * delivered: true marks it sent (as a person's "Mark sent" does); false releases the claim with the reason kept, so the
 * next poll offers it again until its attempts run out. Only a file of the credential's own organisation that was
 * actually handed out can be reported on. Rules: lib/edi/gateway-server.ts.
 */
import { NextResponse } from "next/server";
import { authenticateGateway, reportDelivery } from "@/lib/edi/gateway-server";
import { ediErrorOf } from "@/lib/edi/edi-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const NO_STORE = { "Cache-Control": "no-store" };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function POST(req: Request, { params }: { params: { id: string } }) {
  const a = await authenticateGateway(req);
  if (a.ok === false) return reply({ error: a.error }, a.status);
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== "object") return reply({ error: "Send JSON: { delivered, detail? }." }, 400);
  try {
    return reply(await reportDelivery(a.orgId, params.id, b as any));
  } catch (e) {
    const x = ediErrorOf(e);
    if (x) return reply({ error: x.message }, x.status);
    throw e;
  }
}
