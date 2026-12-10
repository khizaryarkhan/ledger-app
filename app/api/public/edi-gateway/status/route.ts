/**
 * POST /api/public/edi-gateway/status { diskFreePct, certDaysLeft, backupAgeHours } → the courier's report on its own host.
 *
 * Authenticated exactly like the other gateway routes (the credential names the organisation). The numbers are untrusted:
 * parseGatewayStatus refuses anything that is not a plain bounded number. The app judges them (lib/edi/gateway-health.ts);
 * the courier only measures. A gateway that is DOWN cannot report, which is why silence is judged by the app from the last
 * time the courier called, not from here.
 */
import { NextResponse } from "next/server";
import { authenticateGateway } from "@/lib/edi/gateway-server";
import { recordGatewayStatus } from "@/lib/edi/gateway-watch-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const MAX_BODY_BYTES = 2_000;
const NO_STORE = { "Cache-Control": "no-store" };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function POST(req: Request) {
  const a = await authenticateGateway(req);
  if (a.ok === false) return reply({ error: a.error }, a.status);
  const raw = await req.text().catch(() => "");
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return reply({ error: "Status report too large." }, 413);
  let b: unknown = null;
  try { b = JSON.parse(raw); } catch { b = null; }
  const ok = await recordGatewayStatus(a.gatewayId, a.orgId, b);
  return ok ? reply({ ok: true }) : reply({ error: "Send { diskFreePct: 0..100, certDaysLeft: number|null, backupAgeHours: number|null }." }, 400);
}
