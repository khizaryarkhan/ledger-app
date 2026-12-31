/** Dev database only: a job role is made once (also when two admins save at once), kept after a rename, and works beside a role with the same name. */
import { config } from "dotenv"; config({ path: ".env.local" });
let failed = 0;
const check = (what: string, ok: boolean) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
async function main() {
  const { db } = await import("../db"); const { orgRoles, organisations } = await import("../db/schema");
  const { and, eq, inArray, like } = await import("drizzle-orm"); const { resolveAccess } = await import("../lib/dyeing/job-access-server");
  const orgs = await db.select({ id: organisations.id, m: organisations.enabledModules }).from(organisations);
  const org = orgs.find(o => ["customer_stock", "manufacturing"].every(k => (o.m as string[]).includes(k))) ?? orgs[0];
  const before = await db.select({ id: orgRoles.id }).from(orgRoles).where(eq(orgRoles.orgId, org.id));
  try {
    const [own] = await db.insert(orgRoles).values({ orgId: org.id, name: "Buyer", baseRole: "company_user", modules: {}, peopleScope: "self" }).onConflictDoNothing().returning();
    const two = await Promise.all([resolveAccess(org.id, "job", ["lab"]), resolveAccess(org.id, "job", ["lab"])]) as any[];
    check("two at once give one role", !!two[0].roleId && two[0].roleId === two[1].roleId);
    await db.update(orgRoles).set({ name: "Laboratory (test)" }).where(eq(orgRoles.id, two[0].roleId));
    check("found again after a rename", ((await resolveAccess(org.id, "job", ["lab"])) as any).roleId === two[0].roleId);
    const buyer = await resolveAccess(org.id, "job", ["buyer"]) as any;
    const [b] = await db.select().from(orgRoles).where(eq(orgRoles.id, buyer.roleId));
    check("a hand-made role with the same name is left alone", !own || (b.id !== own.id && b.name === "Buyer (dye house)"));
    check("modules stay inside what the organisation has", Object.keys(b.modules).every(k => (org.m as string[]).includes(k)));
    await db.update(orgRoles).set({ modules: {} }).where(eq(orgRoles.id, buyer.roleId));
    const both = await Promise.all([resolveAccess(org.id, "job", ["lab", "buyer"]), resolveAccess(org.id, "job", ["lab", "buyer"])]) as any[];
    const [c] = await db.select().from(orgRoles).where(eq(orgRoles.id, both[0].roleId));
    check("two jobs give one role of their own", both[0].roleId === both[1].roleId && c.preset === "dyehouse:lab+buyer" && c.name === "Lab + Buyer");
    check("an area the admin closed for a job stays closed when combined", !("payables" in c.modules) && c.modules.manufacturing === "edit");
    const all = await resolveAccess(org.id, "job", ["store", "planner", "lab", "buyer", "kitchen", "machine", "dyemaster", "finishing", "quality", "dispatch", "accounts"]) as any;
    check("every job together fits", !!all.roleId);
    check("station is refused for the store", "error" in await resolveAccess(org.id, "station", ["store"]));
    check("admin needs no role row", ((await resolveAccess(org.id, "admin", [])) as any).role === "company_admin");
  } finally {
    const now = await db.select({ id: orgRoles.id }).from(orgRoles).where(eq(orgRoles.orgId, org.id));
    const mine = now.map(r => r.id).filter(id => !before.some(x => x.id === id));
    if (mine.length) await db.delete(orgRoles).where(inArray(orgRoles.id, mine));
    console.log(`cleaned up ${mine.length}`);
  }
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
