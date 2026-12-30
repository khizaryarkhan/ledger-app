/**
 * PATCH /api/admin/organisations/[id]/modules
 *
 * Assign which product modules an org has access to — see lib/modules.ts.
 * Platform-admin only: this is an onboarding/sales decision (which vertical
 * an org has bought into), not a self-service org setting.
 *
 * Send ONE of: `product` ("standard" | "dyeing", which sets the modules and the Dyehouse edition together, lib/org-product.ts)
 * or `enabledModules` (the whole list). On the Dyeing Suite, a list that drops a module the suite needs is refused.
 */

import { NextResponse } from "next/server";
import { db } from "@/db";
import { organisations } from "@/db/schema";
import { eq } from "drizzle-orm";
import { requirePlatformAdmin, logBillingEvent } from "@/lib/billing";
import { MODULE_KEYS, type ModuleKey } from "@/lib/modules";
import { ORG_PRODUCTS, isOrgProduct, moduleChangeProblem, productOf, productSettings } from "@/lib/org-product";

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { error, userId } = await requirePlatformAdmin();
  if (error) return error;

  const body = await req.json().catch(() => ({}));
  const enabledModules = body?.enabledModules;
  const product = body?.product;
  if ((product === undefined) === (enabledModules === undefined)) {
    return NextResponse.json({ error: "Send either product or enabledModules" }, { status: 400 });
  }
  if (product !== undefined && !isOrgProduct(product)) {
    return NextResponse.json({ error: `product must be one of: ${ORG_PRODUCTS.join(", ")}` }, { status: 400 });
  }
  if (enabledModules !== undefined && (!Array.isArray(enabledModules) || enabledModules.some((k) => !(MODULE_KEYS as readonly string[]).includes(k)))) {
    return NextResponse.json({ error: `enabledModules must be an array of: ${MODULE_KEYS.join(", ")}` }, { status: 400 });
  }

  const [org] = await db
    .select({ id: organisations.id, enabledModules: organisations.enabledModules, dyehouseEdition: organisations.dyehouseEdition })
    .from(organisations).where(eq(organisations.id, params.id)).limit(1);
  if (!org) return NextResponse.json({ error: "Organisation not found" }, { status: 404 });

  const current = productOf(org.dyehouseEdition, org.enabledModules);
  if (enabledModules !== undefined) {
    const problem = moduleChangeProblem(current, org.enabledModules, enabledModules);
    if (problem) return NextResponse.json({ error: problem }, { status: 409 });
  }
  const next = product !== undefined
    ? productSettings(product, org.enabledModules)
    : { enabledModules: enabledModules as ModuleKey[], dyehouseEdition: current === "dyeing" };

  await db.update(organisations).set(next).where(eq(organisations.id, params.id));

  await logBillingEvent({
    organizationId: params.id,
    actorUserId:    userId,
    action:         "organisation_modules_updated",
    metadata:       { product: product ?? current, before: org.enabledModules, ...next },
  }).catch(() => {});

  return NextResponse.json({ ok: true, ...next });
}
