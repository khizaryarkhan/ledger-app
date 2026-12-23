/**
 * GET  /api/customer-stock/testing-reports?dyeLotId=  → what a new report starts from, and the lot's reports
 * GET  /api/customer-stock/testing-reports?id=        → one saved report
 * GET  /api/customer-stock/testing-reports?history=1  → finished GSM and width achieved on passed reports
 * POST /api/customer-stock/testing-reports            → save a report (the next revision if the lot has one)
 */

import { requireOrg, bad, canPostInventoryTxn } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { isAdminRole, readJson, run } from "@/lib/formulas/route-helpers";
import { createReport, draftFor, gsmHistory, reportById } from "@/lib/dyeing/testing-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

async function gate() {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return { error, orgId: "", role: "", actor: null };
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return { error: modErr, orgId: "", role: "", actor: null };
  return { error: null, orgId: orgId!, role: role as string, actor: ((session?.user as any)?.id ?? null) as string | null };
}

export async function GET(req: Request) {
  const { error, orgId } = await gate();
  if (error) return error;
  const q = new URL(req.url).searchParams;
  if (q.get("history")) return run("gsm history", () => gsmHistory(orgId));
  if (q.get("id")) return run("testing report", () => reportById(orgId, q.get("id")!));
  return run("testing reports", () => draftFor(orgId, String(q.get("dyeLotId") ?? "")));
}

export async function POST(req: Request) {
  const { error, orgId, role, actor } = await gate();
  if (error) return error;
  if (!canPostInventoryTxn(role)) return bad("You don't have permission to record a testing report", 403);
  const body = await readJson(req);
  return run("save testing report", () => createReport(orgId, body, isAdminRole(role), actor));
}
