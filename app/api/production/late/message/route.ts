/** PUT { hour, timeZone } → send me the morning message; DELETE → stop. Always the signed-in person's own, to their own address. */

import { requireOrg, bad } from "@/lib/api";
import { requireModule } from "@/lib/modules-server";
import { readJson, run } from "@/lib/formulas/route-helpers";
import { setMyMessage, stopMyMessage } from "@/lib/dyeing/late-server";

async function gate() {
  const got = await requireOrg();
  if (got.error) return { error: got.error, orgId: "", userId: "" };
  for (const key of ["manufacturing", "customer_stock"] as const) { const { error } = await requireModule(got.orgId!, key); if (error) return { error, orgId: "", userId: "" }; }
  const userId = (got.session?.user as { id?: string } | undefined)?.id;
  if (!userId || got.role === "rep") return { error: bad("This message is not part of your work.", 403), orgId: "", userId: "" };
  return { error: null, orgId: got.orgId!, userId };
}
export async function PUT(req: Request) {
  const { error, orgId, userId } = await gate();
  if (error) return error;
  const body = await readJson(req);
  return run("morning message", async () => ({ message: await setMyMessage(orgId, userId, body) }));
}
export async function DELETE() {
  const { error, orgId, userId } = await gate();
  if (error) return error;
  return run("stop morning message", async () => ({ message: await stopMyMessage(orgId, userId) }));
}
