/**
 * READ-ONLY look at production: what the gateway last reported, and what the watchdog rules say about it right now.
 * It sends no alert and writes nothing.   npx tsx scripts/_gateway_watchdog_check.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.production.vercel", quiet: true });
if (!process.env.DATABASE_URL_UNPOOLED) throw new Error("DATABASE_URL_UNPOOLED missing");
process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

async function main() {
  if (!process.env.DATABASE_URL!.includes("ep-royal-rice-abr9rxnv")) throw new Error("Not the production endpoint");
  const { neon } = await import("@neondatabase/serverless");
  const sql = neon(process.env.DATABASE_URL!);
  const { assessGateway, parseGatewayStatus } = await import("../lib/edi/gateway-health");
  const rows = await sql`select id, name, last_used_at, status, status_at, revoked_at from edi_gateways order by created_at`;
  const now = new Date();
  for (const r of rows as any[]) {
    const problems = assessGateway({
      lastUsedAt: r.last_used_at ? new Date(r.last_used_at + "Z") : null,
      status: parseGatewayStatus(r.status), statusAt: r.status_at ? new Date(r.status_at + "Z") : null, stuckFiles: 0,
    }, now);
    console.log(JSON.stringify({ name: r.name, revoked: !!r.revoked_at, lastUsedAt: r.last_used_at, status: r.status, statusAt: r.status_at, problems: problems.map((p) => p.code) }));
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
