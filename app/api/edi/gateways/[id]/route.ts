/**
 * DELETE /api/edi/gateways/[id] → revoke a gateway credential. The gateway using it is refused from its next call.
 * Admin-only. Revoked credentials stay listed for the record.
 */
import { ok, requireOrg } from "@/lib/api";
import { revokeGateway } from "@/lib/edi/gateway-server";
import { ediGuard, ediFail } from "../../_shared";

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const g = await ediGuard(await requireOrg(), "admin");
  if (g.error) return g.error;
  try { return ok(await revokeGateway(g.orgId!, params.id, g.actorId)); } catch (e) { return ediFail(e); }
}
