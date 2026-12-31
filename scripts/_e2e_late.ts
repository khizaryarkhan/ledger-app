/**
 * Dev-database check of Dates at Risk: a small dye house whose plan will be late, the rescue it offers really made, and the morning message.
 *   npx tsx scripts/_e2e_late.ts | keep | clean
 */
import { loadEnvConfig } from "@next/env"; loadEnvConfig(process.cwd(), true);
let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => "", (e: any) => String(e?.message ?? e));
const NAME = "E2E Late";

async function main() {
  if (!/ep-ancient-math/.test(process.env.DATABASE_URL ?? "")) throw new Error("Dev database only");
  const { db } = await import("../db"), S = await import("../db/schema"), { and, eq, inArray, like, ne } = await import("drizzle-orm");
  const F = await import("../lib/dyeing/late-server"), H = await import("../lib/dyeing/shades-server"), O = await import("../lib/dyeing/orders-server"), R = await import("../lib/dyeing/receiving-server"), D = await import("../lib/dyeing/dye-lot-server"), C = await import("../lib/dyeing/schedule-server");
  const { addDay } = await import("../lib/dyeing/schedule"), { SUITE_MODULES } = await import("../lib/org-product");
  const [org] = await db.select().from(S.organisations).where(like(S.organisations.name, "QA%")), orgId = org.id, mode = process.argv[2];
  const [other] = await db.select({ id: S.organisations.id }).from(S.organisations).where(ne(S.organisations.id, orgId)).limit(1);
  const [setWas] = await db.select().from(S.receivingSettings).where(eq(S.receivingSettings.orgId, orgId));

  async function clean() {
    const people = (await db.select({ id: S.parties.id }).from(S.parties).where(and(eq(S.parties.orgId, orgId), like(S.parties.name, `${NAME}%`)))).map(p => p.id);
    if (people.length) {
      const lots = (await db.select({ id: S.inventoryLots.id }).from(S.inventoryLots).where(inArray(S.inventoryLots.ownerPartyId, people))).map(l => l.id);
      await db.delete(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), inArray(S.processBatches.ownerPartyId, people)));
      await db.delete(S.dyeLots).where(inArray(S.dyeLots.partyId, people));
      if (lots.length) { await db.delete(S.dyeLotLines).where(inArray(S.dyeLotLines.lotId, lots)); await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.lotId, lots)); await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.id, lots)); }
      await db.delete(S.dyeOrders).where(inArray(S.dyeOrders.partyId, people));
      await db.delete(S.clientReceipts).where(inArray(S.clientReceipts.partyId, people));
      await db.delete(S.shades).where(inArray(S.shades.partyId, people));
      await db.delete(S.parties).where(inArray(S.parties.id, people));
    }
    await db.delete(S.productionDowntime).where(and(eq(S.productionDowntime.orgId, orgId), like(S.productionDowntime.notes, `${NAME}%`)));
    await db.delete(S.workCentres).where(and(eq(S.workCentres.orgId, orgId), like(S.workCentres.name, `${NAME}%`)));
    await db.delete(S.apItems).where(and(eq(S.apItems.orgId, orgId), like(S.apItems.name, `${NAME}%`)));
    await db.delete(S.users).where(like(S.users.email, "%@late.test"));
  }
  await clean();
  if (mode === "clean") { console.log("clean"); process.exit(0); }
  await db.update(S.organisations).set({ enabledModules: [...SUITE_MODULES] }).where(eq(S.organisations.id, orgId));
  try {
    const now = new Date(), today = now.toISOString().slice(0, 10), day = (n: number) => addDay(today, n);
    const [party] = await db.insert(S.parties).values({ orgId, partyType: "customer", name: `${NAME} Knits` } as any).returning({ id: S.parties.id }), p = party.id;
    const [item] = await db.insert(S.apItems).values({ orgId, source: "native", name: `${NAME} Jersey`, customerMaterial: true, productType: "RawMaterial", baseUom: "kg", status: "Active" } as any).returning({ id: S.apItems.id });
    const wc = async (n: string, more: object = {}) => (await db.insert(S.workCentres).values({ orgId, name: `${NAME} ${n}`, loadUom: "kg", maxLoad: "500", cycleHours: "8", hoursPerDay: "8", steps: ["dye"], ...more } as any).returning({ id: S.workCentres.id }))[0].id;
    const one = await wc("Winch 1"), two = await wc("Winch 2"), small = await wc("Sampler", { maxLoad: "50" });
    const stamp = String(Date.now()).slice(-7); let n = 0;
    const lot = async (shadeName: string, due: string, kg = 300) => {
      const shadeId = (await H.createShade(orgId, { partyId: p, name: shadeName, colour: "navy", depth: "dark", confirmSimilar: true }, null)).shade!.id, k = ++n;
      const got = await R.receiveGatePass(orgId, { partyId: p, receivedDate: day(-3), gatePassNo: `L${stamp}-${k}`, gatePassDate: day(-3), lines: [{ itemId: item.id, shadeId, method: "total", rollsGate: 10, weightGate: kg, rollsReceived: 10, weightReceived: kg, diffReason: "", processes: ["Reactive"], expectedDate: due }] } as any, null);
      return { lotId: (got.lots[0] as any).id ?? (got.lots[0] as any).lotId, shadeId, kg, due, k };
    };
    const dyeLot = async (l: Awaited<ReturnType<typeof lot>>) => (await D.createDyeLot(orgId, { dyeLotNo: `EL${stamp}-${l.k}`, expectedDate: l.due, lines: [{ lotId: l.lotId, rolls: 10, kg: l.kg }] } as any, null)).id;
    const plan = async (id: string, l: Awaited<ReturnType<typeof lot>>, workCentreId: string, plannedStart: string | null) => (await D.planDyeBatches(orgId, id, { batches: [{ workCentreId, plannedStart, shares: [{ lotId: l.lotId, kg: l.kg, rolls: 10 }] }] } as any, null)).batches[0].id;
    const read = async () => await F.lateForecast(orgId, today, 0);
    await F.saveDaysAfter(orgId, 2);

    // Winch 1 holds one batch a day. Two are planned for tomorrow, so the second slips; Winch 2 stands empty.
    const a = await lot("Alpha", day(3)), b = await lot("Beta", day(3)), la = await dyeLot(a), lb = await dyeLot(b);
    const ba = await plan(la, a, one, day(1)), bb = await plan(lb, b, one, day(1));
    const w = await lot("Waiting", day(20), 700);
    let f = await read();
    check("the days set for this dye house are used", f.pace.basis === "set" && f.pace.dyeToDone === 2);
    const bad = f.jobs.filter(j => j.status === "will" && j.customer === `${NAME} Knits`);
    check("exactly the job that does not fit is late, by a day", bad.length === 1 && bad[0].daysOver === 1 && bad[0].ready === day(4), bad.map(j => `${j.name} ${j.ready} ${j.causes[0]}`).join());
    check("the reason names the machine and the push", /Winch 1 has too much planned, which pushes PB-/.test(bad[0]?.causes[0] ?? ""));
    check("goods with no dye lot are counted, and split over the machines", f.jobs.find(j => j.shade === "Waiting")?.status === "ok" && f.jobs.find(j => j.shade === "Waiting")?.kind === "goods");
    const fix = bad[0].fixes[0], lateBatch = bad[0].key === `lot:${la}` ? ba : bb;
    check("it offers a rescue on a machine that can take it", fix.saves && fix.moves.length === 1 && fix.moves[0].id === lateBatch && fix.moves[0].workCentreId !== small, fix.text);
    const press = (moves: unknown) => F.applyFix(orgId, { key: bad[0].key, moves, today, tz: 0 });
    check("a change that was never offered is refused", /plan has changed/.test(await refused(press([{ ...fix.moves[0], day: day(0) }]))) && /plan has changed/.test(await refused(F.applyFix(other.id, { key: bad[0].key, moves: fix.moves, today, tz: 0 }))));
    await press(fix.moves);
    check("pressing it twice does nothing more", /plan has changed/.test(await refused(press(fix.moves))));
    f = await read();
    check("made for real, both jobs make their date", [la, lb].every(id => ["ok", "tight"].includes(f.jobs.find(j => j.key === `lot:${id}`)!.status)));
    if (mode !== "keep") {
      await db.insert(S.productionDowntime).values({ orgId, workCentreId: two, startedAt: now, endedAt: new Date(now.getTime() + 6 * 86400000), reason: "breakdown", notes: NAME } as any);
      await db.insert(S.productionDowntime).values({ orgId, workCentreId: one, startedAt: now, endedAt: new Date(now.getTime() + 6 * 86400000), reason: "breakdown", notes: NAME } as any);
      const [open] = await db.insert(S.productionDowntime).values({ orgId, workCentreId: two, startedAt: new Date(now.getTime() - 60000), reason: "breakdown", notes: NAME } as any).returning({ id: S.productionDowntime.id });
      check("no work is offered to a machine nobody has given an end", !(await read()).jobs.some(x => x.fixes.some(y => y.moves.some(m => m.workCentreId === two))));
      await db.delete(S.productionDowntime).where(eq(S.productionDowntime.id, open.id));
      f = await read();
      const j = f.jobs.find(x => x.key === `lot:${la}`)!;
      check("a stopped machine is felt and named", j.status === "will" && /is stopped/.test(j.causes[0]), j.causes[0]);
      check("with nothing left to try it says to agree a new date", j.fixes.at(-1)!.kind === "tell", j.fixes.at(-1)!.text);
      await db.update(S.dyeLots).set({ labDip: "pending", expectedDate: day(-1) }).where(eq(S.dyeLots.id, la));
      const late = (await read()).jobs.find(x => x.key === `lot:${la}`)!;
      check("a date already gone, and a lab dip not answered", late.status === "late" && late.causes.some(c => /not approved the lab dip/.test(c)));
      check("another organisation sees none of it", !(await F.lateForecast(other.id, today, 0)).jobs.some(x => x.customer.startsWith(NAME)));
      check("a wrong day, or days that are not days, are refused", /Choose a date/.test(await refused(F.lateForecast(orgId, "yesterday", 0))) && /whole days/.test(await refused(F.saveDaysAfter(orgId, -1))) && /whole days/.test(await refused(F.saveDaysAfter(orgId, "2.5"))));

      // The morning message
      const person = async (who: string, role = "company_admin", status = "Active") => { const [u] = await db.insert(S.users).values({ name: who, email: `${who}@late.test`, passwordHash: "x", role, orgId, status } as any).returning({ id: S.users.id }); await db.insert(S.userOrganisations).values({ userId: u.id, orgId, role } as any); return u.id; };
      const boss = await person("boss"), left = await person("left", "company_user", "Inactive"), rep = await person("rep", "rep");
      for (const u of [boss, left, rep]) { await F.setMyMessage(orgId, u, { hour: 7, timeZone: "Asia/Karachi" }); await db.update(S.morningMessages).set({ lastSentOn: null }).where(eq(S.morningMessages.userId, u)); }
      check("a wrong hour or zone is refused", /Choose the hour/.test(await refused(F.setMyMessage(orgId, boss, { hour: 13, timeZone: "Asia/Karachi" }))) && /time zone/.test(await refused(F.setMyMessage(orgId, boss, { hour: 7, timeZone: "x/y" }))));
      const out: { to: string; subject: string; html: string }[] = [], seven = new Date(`${today}T02:05:00Z`), send = async (m: any) => { out.push(m); };
      check("nothing goes out before the hour", (await F.runMorningMessages(new Date(`${today}T01:05:00Z`), send, orgId)).due === 0);
      const broken = await F.runMorningMessages(seven, async () => { throw new Error("mail server down"); }, orgId);
      check("a failed send is counted and tried again", broken.failed === 1);
      await Promise.all([F.runMorningMessages(seven, send, orgId), F.runMorningMessages(seven, send, orgId)]);
      check("two runs at once send one message, only to who may still see it", out.length === 1 && out[0].to === "boss@late.test", out.map(m => m.to).join());
      check("it leads with the bad news", /miss (its|their) date|late already/.test(out[0]?.subject ?? "") && out[0].html.includes("Why:"), out[0]?.subject);
      check("and is not repeated the same day", (await F.runMorningMessages(new Date(`${today}T03:05:00Z`), send, orgId)).sent === 0 && out.length === 1);
      check("a new hour does not send a second one today", (await F.setMyMessage(orgId, boss, { hour: 10, timeZone: "Asia/Karachi" })) !== null && (await F.runMorningMessages(new Date(`${today}T05:05:00Z`), send, orgId)).sent === 0);
      await F.stopMyMessage(orgId, boss);
      check("stopped means stopped", (await F.myMessage(orgId, boss)) === null);
    } else { await C.moveBatches(orgId, [{ id: lateBatch, day: day(1), workCentreId: one }]); console.log("kept"); }
  } finally {
    if (mode !== "keep") { await clean(); await db.update(S.receivingSettings).set({ daysAfterDyeing: setWas?.daysAfterDyeing ?? null }).where(eq(S.receivingSettings.orgId, orgId)); }
    await db.update(S.organisations).set({ enabledModules: org.enabledModules }).where(eq(S.organisations.id, orgId));
  }
  console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
