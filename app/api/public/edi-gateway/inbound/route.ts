/**
 * POST /api/public/edi-gateway/inbound { fileName, content } → a file a partner sent, handed over by the organisation's gateway.
 *
 * Public in the middleware sense (no login cookie: a gateway has none) but NOT open: every call must carry the
 * organisation's gateway credential (Authorization: Bearer egw_…), and the organisation is whatever that credential
 * belongs to. Reading, partner matching, duplicate handling and storage are receiveEdiFile's, exactly as for an upload
 * by a person. Rules: lib/edi/gateway-server.ts.
 */
import { NextResponse } from "next/server";
import { authenticateGateway, receiveFromGateway } from "@/lib/edi/gateway-server";
import { ediErrorOf } from "@/lib/edi/edi-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const MAX_BODY_BYTES = 2_500_000; // a 2 MB file (receiveEdiFile's own limit) plus the JSON around it
const NO_STORE = { "Cache-Control": "no-store" };
const reply = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

export async function POST(req: Request) {
  const a = await authenticateGateway(req);
  if (a.ok === false) return reply({ error: a.error }, a.status);
  // Content-Length is only the sender's claim (a chunked request has none), so the size is checked on what was read.
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return reply({ error: "The file is larger than 2 MB." }, 413);
  const raw = await req.text().catch(() => "");
  if (Buffer.byteLength(raw, "utf8") > MAX_BODY_BYTES) return reply({ error: "The file is larger than 2 MB." }, 413);
  let b: unknown = null;
  try { b = JSON.parse(raw); } catch { b = null; }
  if (!b || typeof b !== "object") return reply({ error: "Send JSON: { fileName, content }." }, 400);
  try {
    return reply(await receiveFromGateway(a.orgId, (b as any).content, (b as any).fileName));
  } catch (e) {
    const x = ediErrorOf(e);
    if (x) return reply({ error: x.message }, x.status);
    throw e;
  }
}
