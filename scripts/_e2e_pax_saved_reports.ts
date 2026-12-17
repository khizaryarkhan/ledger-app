// Dev-branch check of the pax_saved_reports table: one name per owner (case-insensitive), two owners may share a
// name, and the rows are removed afterwards. Run: npx tsx scripts/_e2e_pax_saved_reports.ts
import { config } from "dotenv";
import { and, eq, like } from "drizzle-orm";
config({ path: ".env.local" });

async function main() {
  const { db } = await import("@/db");
  const { paxSavedReports, userOrganisations } = await import("@/db/schema");
  const members = await db.select({ orgId: userOrganisations.orgId, userId: userOrganisations.userId }).from(userOrganisations).limit(50);
  const a = members[0];
  const b = members.find((m) => m.userId !== a.userId && m.orgId === a.orgId) ?? members.find((m) => m.userId !== a.userId)!;
  const def = { v: 1, body: { dataset: "bank" }, dates: "rolling" };
  const TITLE = "E2E-saved-report";
  const checks: [string, boolean][] = [];
  const insert = (orgId: string, userId: string, title: string) => db.insert(paxSavedReports).values({ orgId, ownerUserId: userId, title, definition: def as never }).returning({ id: paxSavedReports.id });
  try {
    await insert(a.orgId!, a.userId!, TITLE);
    checks.push(["first save works", true]);
    let dup = false; try { await insert(a.orgId!, a.userId!, TITLE.toUpperCase()); } catch { dup = true; }
    checks.push(["same name in other case, same owner: refused by the database", dup]);
    await insert(b.orgId!, b.userId!, TITLE);
    checks.push(["another owner may use the same name", true]);
    const mine = await db.select({ id: paxSavedReports.id }).from(paxSavedReports).where(and(eq(paxSavedReports.orgId, a.orgId!), eq(paxSavedReports.ownerUserId, a.userId!), like(paxSavedReports.title, "E2E-%")));
    checks.push(["a query scoped to one owner sees only that owner's row", mine.length === 1]);
  } finally {
    await db.delete(paxSavedReports).where(like(paxSavedReports.title, "E2E-%"));
    const left = await db.select({ id: paxSavedReports.id }).from(paxSavedReports).where(like(paxSavedReports.title, "E2E-%"));
    checks.push(["cleaned up", left.length === 0]);
  }
  for (const [n, okk] of checks) console.log(okk ? "PASS" : "FAIL", n);
  process.exit(checks.every(([, o]) => o) ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
