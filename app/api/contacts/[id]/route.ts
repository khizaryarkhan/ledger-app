import { db } from "@/db";
import { contacts } from "@/db/schema";
import { requireOrg, ok, bad } from "@/lib/api";
import { eq, and } from "drizzle-orm";

const EDITABLE = ["name", "title", "email", "phone", "type", "isPrimary", "isEscalation", "receivesAuto", "status"] as const;

export async function PATCH(req: Request, { params }: { params: { id: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("A JSON object is required");
  // Only a contact's own details may change. The body used to be written as-is, so a request could
  // set orgId (moving the contact to another organisation), customerId or the timestamps.
  const patch: Record<string, unknown> = {};
  for (const k of EDITABLE) if (k in body) patch[k] = body[k];
  if (Object.keys(patch).length === 0) return bad("Nothing to update");
  const [updated] = await db.update(contacts).set(patch).where(and(eq(contacts.id, params.id), eq(contacts.orgId, orgId!))).returning();
  if (!updated) return bad("Not found", 404);
  return ok(updated);
}

export async function DELETE(_req: Request, { params }: { params: { id: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  await db.delete(contacts).where(and(eq(contacts.id, params.id), eq(contacts.orgId, orgId!)));
  return ok({ ok: true });
}
