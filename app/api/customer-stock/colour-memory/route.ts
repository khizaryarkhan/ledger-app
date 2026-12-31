/**
 * GET /api/customer-stock/colour-memory?sampleId=…  → colours dyed before that are worth starting this sample from
 * GET /api/customer-stock/colour-memory?fabric=&standard=&number=&colour=&depth=&L=&a=&b=&viewing=  → the same, for a colour typed or read
 */

import { requireOrg } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { isAdminRole, run } from "@/lib/formulas/route-helpers";
import { memoryForSample, searchMemory } from "@/lib/dyeing/colour-memory-server";

export const fetchCache = "force-no-store";
export const revalidate = 0;

export async function GET(req: Request) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  const { error: modErr } = await requireModule(orgId!, "customer_stock");
  if (modErr) return modErr;
  const q = new URL(req.url).searchParams, sampleId = q.get("sampleId"), admin = isAdminRole(role);
  return run("colour memory", () => (sampleId ? memoryForSample(orgId!, sampleId, admin) : searchMemory(orgId!, {
    fabric: q.get("fabric"), standard: q.get("standard"), number: q.get("number"), colour: q.get("colour"), depth: q.get("depth"), L: q.get("L"), a: q.get("a"), b: q.get("b"), viewing: q.get("viewing"),
  }, admin)));
}
