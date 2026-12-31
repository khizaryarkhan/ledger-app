/** GET /api/customer-window/[token]/paper?kind=report|delivery&id= → one of this customer's own papers, as printed */
import { NextResponse } from "next/server";
import { rateLimit, clientIp } from "@/lib/rate-limit";
import { windowByToken, windowPaper } from "@/lib/dyeing/customer-window-server";

export const runtime = "nodejs";
export const fetchCache = "force-no-store";
export const revalidate = 0;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(req: Request, { params }: { params: { token: string } }) {
  if (!(await rateLimit(`customer-window-get:${clientIp(req)}`, 60, 60)).ok) return json({ error: "Too many requests. Wait a minute." }, 429);
  const key = await windowByToken(params.token), q = new URL(req.url).searchParams;
  if (key && !(await rateLimit(`customer-window-get-window:${key.id}`, 60, 60)).ok) return json({ error: "Too many requests. Wait a minute." }, 429);
  try {
    const paper = key && await windowPaper(key, q.get("kind") ?? "", q.get("id") ?? "");
    return paper ? json(paper) : json({ error: "This paper is not available." }, 404);
  } catch (e) { console.error("[customer-window] paper failed:", e); return json({ error: "Could not load this paper." }, 500); }
}
