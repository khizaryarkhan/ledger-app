/**
 * Dev database only. After `_e2e_job_limits.ts keep <pw>`: adds an admin (admin@job-limits.test, same clean-up) to the test organisation.
 *   npx tsx scripts/_dyeing_test_admin.ts <pw>
 */
import { loadEnvConfig } from "@next/env"; loadEnvConfig(process.cwd(), true);
async function main() {
  const { db } = await import("../db"); const { organisations, userOrganisations, users } = await import("../db/schema");
  const { eq, like } = await import("drizzle-orm"); const bcrypt = (await import("bcryptjs")).default;
  if (!/ep-ancient-math/.test(process.env.DATABASE_URL ?? "")) throw new Error("Dev database only");
  if (!process.argv[2]) throw new Error("Give a password");
  const [org] = await db.select({ id: organisations.id }).from(organisations).where(like(organisations.name, "QA%"));
  const email = "admin@job-limits.test", [there] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (there) { console.log("already there"); process.exit(0); }
  const [u] = await db.insert(users).values({ name: "Test admin", email, passwordHash: await bcrypt.hash(process.argv[2], 10), role: "company_admin", orgId: org.id, status: "Active" } as any).returning({ id: users.id });
  await db.insert(userOrganisations).values({ userId: u.id, orgId: org.id, role: "company_admin" } as any);
  console.log("ready"); process.exit(0);
}
main().catch(e => { console.error(e); process.exit(1); });
