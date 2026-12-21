/**
 * Dev-database check of right first time. Builds six finished first-time loads that cover every rule, plus their re-runs and checks, and proves the
 * REAL report (loadReports -> rftReport) against hand-worked numbers: a clean load is right; a re-run makes a miss; a failed check makes a miss even
 * when a later pass cleared it; a load only on hold is pending and counted neither way; a cancelled re-run does not count; a load run again twice is
 * ONE miss under its first re-run's cause; a load finished outside the period is left out; another organisation sees none of it; and reading writes
 * nothing. Creates its own data and removes it. Dev endpoint only.
 *
 *   npx tsx scripts/_e2e_rft.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const at = (offsetDays: number) => new Date(Date.now() + offsetDays * 86400000);

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { and, eq, inArray, sql } = await import("drizzle-orm");
  const R = await import("../lib/dyeing/reports-server");

  const ps = await db.select().from(S.parties).where(eq(S.parties.partyType, "customer")).limit(1);
  if (!ps.length) { console.log("Need a customer on dev; nothing to check."); return; }
  const orgId = ps[0].orgId, partyId = ps[0].id;
  const tag = Date.now().toString(36);
  const made: { batches: string[]; wcs: string[] } = { batches: [], wcs: [] };
  const counts = async () => {
    const r = (await db.execute(sql`select (select count(*) from process_batches where org_id = ${orgId})::int b, (select count(*) from load_checks where org_id = ${orgId})::int c, (select count(*) from journal_entries where org_id = ${orgId})::int j`)) as any;
    const x = (r.rows ?? r)[0]; return `${x.b}/${x.c}/${x.j}`;
  };
  const from = day(-1), to = day(1);

  try {
    const base = (await R.loadReports(orgId, from, to)).rft!;
    const baseCause = (c: string) => base.causes.find(x => x.cause === c)?.loads ?? 0;

    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `E2E-RFT-${tag}`, labourRate: "0", overheadRate: "0", loadUom: "kg", maxLoad: "500" } as any).returning();
    made.wcs.push(wc.id);
    const mk = async (o: Record<string, unknown>) => {
      const [b] = await db.insert(S.processBatches).values({
        orgId, workCentreId: wc.id, plannedQty: "100", status: "Done", ownerPartyId: partyId, actualInQty: "105", actualOutQty: "100", endedAt: at(0), ...o,
      } as any).returning();
      made.batches.push(b.id); return b;
    };
    const chk = (batchId: string, result: string, name: string, when: number) =>
      db.insert(S.loadChecks).values({ orgId, batchId, name, result, checkedAt: at(when) } as any);

    const A = await mk({});                                                                   // clean                       -> right
    const Bb = await mk({});                                                                  // run again (uneven)          -> miss: uneven
    await mk({ rerunOfId: Bb.id, rerunReason: "uneven", status: "Done" });
    const C = await mk({});                                                                   // failed then passed          -> miss: check_failed
    await chk(C.id, "Fail", "Appearance", -0.2); await chk(C.id, "Pass", "Appearance", -0.1);
    const D = await mk({});                                                                   // only on hold                -> pending
    await chk(D.id, "Hold", "Appearance", -0.1);
    const E = await mk({});                                                                   // re-run cancelled            -> right
    await mk({ rerunOfId: E.id, rerunReason: "uneven", status: "Cancelled" });
    const F = await mk({});                                                                   // run again twice             -> ONE miss: recipe_error
    await mk({ rerunOfId: F.id, rerunReason: "recipe_error", status: "Planned", createdAt: at(-0.5) });
    await mk({ rerunOfId: F.id, rerunReason: "uneven", status: "Done", createdAt: at(-0.1) });
    await mk({ endedAt: at(-40), rerunOfId: null });                                          // outside the period         -> left out
    void A;

    const before = await counts();
    const rft = (await R.loadReports(orgId, from, to)).rft!;
    const after = await counts();
    const o = rft.overall, bo = base.overall;

    check("six first-time loads in the period (re-runs and the old load are not first-time loads here)", o.firstTime - bo.firstTime === 6, `+${o.firstTime - bo.firstTime}`);
    check("five were judged, one is pending", o.judged - bo.judged === 5 && o.pending - bo.pending === 1, `+${o.judged - bo.judged} judged, +${o.pending - bo.pending} pending`);
    check("two right (clean, and the one whose re-run was cancelled)", o.right - bo.right === 2, `+${o.right - bo.right}`);
    check("three misses (re-run, failed-then-passed, run again twice counted once)", o.misses - bo.misses === 3, `+${o.misses - bo.misses}`);
    check("cause: uneven +1, failed a check +1, recipe error +1 (the FIRST re-run's reason)", rft.causes.find(c => c.cause === "uneven")!.loads - baseCause("uneven") === 1
      && rft.causes.find(c => c.cause === "check_failed")!.loads - baseCause("check_failed") === 1
      && rft.causes.find(c => c.cause === "recipe_error")!.loads - baseCause("recipe_error") === 1);
    const m = rft.machines.find(r => r.label === `E2E-RFT-${tag}`)!;
    check("on this machine alone: 6 first-time, 5 judged, 2 right, 3 misses, 40 %", !!m && m.firstTime === 6 && m.judged === 5 && m.right === 2 && m.misses === 3 && m.rftPct === 40, JSON.stringify(m));
    const cust = rft.customers.find(r => r.key === partyId);
    check("the customer is listed", !!cust);
    const kg = o.perUnit.find(u => u.uom === "kg")!, bkg = bo.perUnit.find(u => u.uom === "kg");
    check("by quantity: +500 kg judged, +200 kg right", kg.judgedQty - (bkg?.judgedQty ?? 0) === 500 && kg.rightQty - (bkg?.rightQty ?? 0) === 200);
    check("the month shows in the trend", rft.trend.length >= 1);

    const other = (await R.loadReports("00000000-0000-0000-0000-000000000000", from, to)).rft!;
    check("another organisation sees none of it", other.overall.firstTime === 0 && other.machines.length === 0);
    check("reading wrote nothing (loads / checks / journal entries unchanged)", before === after, `${before} -> ${after}`);
  } finally {
    if (made.batches.length) {
      await db.update(S.processBatches).set({ rerunOfId: null } as any).where(inArray(S.processBatches.id, made.batches)).catch(() => {});
      await db.delete(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), inArray(S.processBatches.id, made.batches))).catch(e => console.error("cleanup batches", e));
    }
    if (made.wcs.length) await db.delete(S.workCentres).where(inArray(S.workCentres.id, made.wcs)).catch(e => console.error("cleanup wc", e));
  }
  console.log(failed ? `\n${failed} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
