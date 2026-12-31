/** Dev-database check of reports by email and alerts: who gets one, when, once, and never after their access is gone. Nothing is really mailed.   npx tsx scripts/_e2e_pax_messages.ts */
import { loadEnvConfig } from "@next/env"; loadEnvConfig(process.cwd(), true);
let failed = 0;
const check = (name: string, pass: boolean, detail: unknown = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${!pass && detail ? "  - " + (typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 500) : ""}`); if (!pass) failed++; };
const NAME = "E2E Message", MAIL = "paxmsg-";
async function main() {
  if (!/ep-ancient-math/.test(process.env.DATABASE_URL ?? "")) throw new Error("Dev database only");
  const { db } = await import("../db"), S = await import("../db/schema"), { and, eq, inArray, like } = await import("drizzle-orm"), { SUITE_MODULES } = await import("../lib/org-product"), M = await import("../lib/pax/messages-server");
  const [org] = await db.select().from(S.organisations).where(like(S.organisations.name, "QA%")), orgId = org.id;
  const modules = (m: string[]) => db.update(S.organisations).set({ enabledModules: m as any }).where(eq(S.organisations.id, orgId));
  async function clean() {
    const us = (await db.select({ id: S.users.id }).from(S.users).where(like(S.users.email, `${MAIL}%`))).map(u => u.id); if (us.length) { await db.delete(S.userOrganisations).where(inArray(S.userOrganisations.userId, us)); await db.delete(S.users).where(inArray(S.users.id, us)); }
    await db.delete(S.orgRoles).where(and(eq(S.orgRoles.orgId, orgId), like(S.orgRoles.name, `${NAME}%`)));
    const people = (await db.select({ id: S.parties.id }).from(S.parties).where(and(eq(S.parties.orgId, orgId), like(S.parties.name, `${NAME}%`)))).map(p => p.id), items = (await db.select({ id: S.apItems.id }).from(S.apItems).where(and(eq(S.apItems.orgId, orgId), like(S.apItems.name, `${NAME}%`)))).map(i => i.id);
    if (people.length) { await db.delete(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), inArray(S.processBatches.ownerPartyId, people))); await db.delete(S.dyeLots).where(inArray(S.dyeLots.partyId, people)); await db.delete(S.shades).where(inArray(S.shades.partyId, people)); }
    if (items.length) { await db.delete(S.inventoryMovements).where(inArray(S.inventoryMovements.itemId, items)); await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.itemId, items)); await db.delete(S.apItems).where(inArray(S.apItems.id, items)); }
    await db.delete(S.workCentres).where(and(eq(S.workCentres.orgId, orgId), like(S.workCentres.name, `${NAME}%`))); if (people.length) await db.delete(S.parties).where(inArray(S.parties.id, people));
  }
  await clean();
  try {
    const all = [...new Set([...(org.enabledModules as string[]), ...SUITE_MODULES, "pax_console"])]; await modules(all);
    const today = new Date().toISOString().slice(0, 10), T = (d: string, h: number) => new Date(`${d}T${String(h).padStart(2, "0")}:10:00Z`), plus = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10), wd = ((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
    const person = async (n: string, role: string, roleId: string | null = null) => { const [u] = await db.insert(S.users).values({ email: `${MAIL}${n}@example.test`, name: n, passwordHash: "x", role, orgId, status: "Active" } as any).returning({ id: S.users.id }); await db.insert(S.userOrganisations).values({ userId: u.id, orgId, role, roleId } as any); return u.id; };
    const [qr] = await db.insert(S.orgRoles).values({ orgId, name: `${NAME} quality`, baseRole: "company_user", modules: { customer_stock: "edit", manufacturing: "edit", pax_console: "edit" }, preset: "dyehouse:quality" } as any).returning({ id: S.orgRoles.id });
    const boss = await person("boss", "company_admin"), qual = await person("quality", "company_user", qr.id);
    // One late job, one batch that used 20 % too much navy, and a plan that needs more navy than there is.
    const [party] = await db.insert(S.parties).values({ orgId, partyType: "customer", name: `${NAME} Alpha` } as any).returning({ id: S.parties.id }), [dye] = await db.insert(S.apItems).values({ orgId, source: "native", name: `${NAME} Navy`, productType: "RawMaterial", baseUom: "kg", status: "Active", onHandQty: "5" } as any).returning({ id: S.apItems.id }), [wc] = await db.insert(S.workCentres).values({ orgId, name: `${NAME} Winch`, loadUom: "kg", maxLoad: "500", cycleHours: "8", hoursPerDay: "8" } as any).returning({ id: S.workCentres.id });
    await db.insert(S.inventoryLots).values({ orgId, itemId: dye.id, lotNo: `EM-${Date.now()}`, origQty: "5", remainingQty: "5", unitCost: "400", receivedDate: today, status: "Open" } as any);
    const [shade] = await db.insert(S.shades).values({ orgId, partyId: party.id, name: "Navy", nameKey: `${NAME}-n`.toLowerCase(), colour: "navy", depth: "dark" } as any).returning({ id: S.shades.id }), [lot] = await db.insert(S.dyeLots).values({ orgId, partyId: party.id, shadeId: shade.id, dyeLotNo: "EM-1", noKey: "em-1", expectedDate: plus(1) } as any).returning({ id: S.dyeLots.id });
    const snap = (qty: number) => ({ code: "F-1", lines: [{ itemId: dye.id, itemName: `${NAME} Navy`, qty, baseUom: "kg" }] }), base = { orgId, workCentreId: wc.id, dyeLotId: lot.id, ownerPartyId: party.id, plannedQty: "300" };
    await db.insert(S.processBatches).values({ ...base, batchNo: "EM-B1", status: "Planned", plannedStart: plus(5), formulaSnapshot: snap(9) } as any);
    const [d] = await db.insert(S.processBatches).values({ ...base, batchNo: "EM-B0", dyeLotId: null, status: "Done", actualInQty: "300", actualOutQty: "290", startedAt: T(today, 0), endedAt: T(today, 0), consumedAt: T(today, 0), formulaSnapshot: snap(10), ingredientCost: "4800" } as any).returning({ id: S.processBatches.id });
    await db.insert(S.inventoryMovements).values({ orgId, itemId: dye.id, movementType: "issue_production", qty: "-12", unitCost: "400", totalCost: "-4800", refType: "ProcessLoad", refId: d.id, movementDate: today } as any);

    const out: { to: string; subject: string; html: string }[] = [], send = async (m: any) => { out.push(m); }, down = async () => { throw new Error("mail server down"); }, refused = (p: Promise<unknown>) => p.then(() => "", (e: any) => String(e.message));
    const save = async (who: string, title: string, report: object) => (await db.insert(S.paxSavedReports).values({ orgId, ownerUserId: who, title, definition: { v: 2, report, dates: "rolling", on: today } as any }).returning({ id: S.paxSavedReports.id }))[0].id, row = async (id: string) => (await db.select().from(S.paxSavedReports).where(eq(S.paxSavedReports.id, id)))[0], unsent = (id: string) => db.update(S.paxSavedReports).set({ lastSentOn: null }).where(eq(S.paxSavedReports.id, id));
    // Reports. Karachi is five hours ahead: 8:00 there is 3:00 UTC.
    const r1 = await save(boss, "Batches with cost", { dataset: "batches", groupBy: ["customer"], measures: ["batches", "kg_out", "dye_cost"] }), when = { days: [wd], hour: 8, timeZone: "Asia/Karachi" };
    check("somebody else cannot put my report on a schedule", /Report not found/.test(await refused(M.setSchedule(orgId, qual, r1, when))));
    const guest = await db.insert(S.users).values({ email: `${MAIL}guest@example.test`, name: "guest", passwordHash: "x", role: "company_user", status: "Active" } as any).returning({ id: S.users.id }), rg = await save(guest[0].id, "Guest", { dataset: "rft" });
    check("refused when it is set up, for someone it could never reach", /only for people who belong/.test(await refused(M.setSchedule(orgId, guest[0].id, rg, when))));
    await M.setSchedule(orgId, boss, r1, when); await unsent(r1);
    check("only the people with something due", (await M.messagePeople(orgId, T(today, 3))).includes(boss) && !(await M.messagePeople(orgId, T(today, 3))).includes(qual) && (await M.runMessages(orgId, T(today, 3), send, qual)).reports.due === 0);
    check("not before the hour, and not on another day", (await M.runMessages(orgId, T(today, 2), send)).reports.due === 0 && (await M.runMessages(orgId, T(plus(1), 3), send)).reports.due === 0 && !(await M.messageOrgs(T(plus(1), 3))).includes(orgId));
    const bad = await M.runMessages(orgId, T(today, 3), down);
    check("a mail that fails is put back and said on the report", bad.reports.failed === 1 && (await row(r1)).lastSentOn === null && /could not be sent/.test((await row(r1)).sendNote ?? ""), bad);
    await Promise.all([M.runMessages(orgId, T(today, 4), send), M.runMessages(orgId, T(today, 4), send)]);
    check("two runs at once send one, to its owner, with the figures", out.length === 1 && out[0].to === `${MAIL}boss@example.test` && out[0].html.includes("4,800") && out[0].html.includes(`${NAME} Alpha`), out.map(o => o.to));
    check("not again the same day; the note is gone", (await M.runMessages(orgId, T(today, 5), send)).reports.sent === 0 && out.length === 1 && (await row(r1)).sendNote === null);
    check("a new hour today does not send a second one", (await M.setSchedule(orgId, boss, r1, { ...when, hour: 11 }), (await M.runMessages(orgId, T(today, 6), send)).reports.sent) === 0);
    const r2 = await save(qual, "Right first time", { dataset: "rft", groupBy: ["machine"] }), r3 = await save(qual, "Cost", { dataset: "job_cost", groupBy: ["customer"] });
    for (const r of [r2, r3]) { await M.setSchedule(orgId, qual, r, when); await unsent(r); }
    out.length = 0; await M.runMessages(orgId, T(today, 3), send);
    check("each gets what their job may see; the rest is not sent, and says why", out.length === 1 && out[0].subject.startsWith("Right first time") && /does not bill/.test((await row(r3)).sendNote ?? ""), [(await row(r3)).sendNote, out.map(o => o.subject)]);
    const [bk] = await db.insert(S.paxSavedReports).values({ orgId, ownerUserId: qual, title: "Bills", definition: { v: 1, body: { dataset: "payables" }, dates: "rolling" } as any, sendDays: [wd], sendHour: 8, sendTimeZone: "Asia/Karachi" }).returning({ id: S.paxSavedReports.id });
    out.length = 0; await M.runMessages(orgId, T(today, 3), send); check("books outside the role are not sent either", out.length === 0 && /not part of your role/.test((await row(bk.id)).sendNote ?? ""), (await row(bk.id)).sendNote);
    out.length = 0; await unsent(r2); await db.update(S.orgRoles).set({ modules: { customer_stock: "edit", manufacturing: "edit" } as any }).where(eq(S.orgRoles.id, qr.id)); await M.runMessages(orgId, T(today, 3), send);
    check("PAX taken off the role: it stops", out.length === 0 && /access to PAX/.test((await row(r2)).sendNote ?? ""));
    await db.update(S.orgRoles).set({ modules: { customer_stock: "edit", manufacturing: "edit", pax_console: "edit" } as any }).where(eq(S.orgRoles.id, qr.id));
    await unsent(r2); await db.update(S.users).set({ status: "Inactive" }).where(eq(S.users.id, qual)); await M.runMessages(orgId, T(today, 3), send); check("a login switched off: it stops", out.length === 0); await db.update(S.users).set({ status: "Active" }).where(eq(S.users.id, qual));
    await unsent(r2); await modules(all.filter(m => m !== "pax_console")); await M.runMessages(orgId, T(today, 3), send); check("PAX switched off for the organisation: it stops", out.length === 0); await modules(all);
    await M.setSchedule(orgId, qual, r2, null); check("stopped means stopped", (await M.runMessages(orgId, T(today, 3), send)).reports.sent === 0 && (await row(r2)).sendHour === null);

    // Alerts
    const seen = async (who: string) => (await M.myAlerts(orgId, who)).alerts;
    check("the list is what each may see", (await seen(boss)).length === 4 && (await seen(qual)).map(a => a.kind).join() === "rft_below,over_standard,runs_out", await seen(qual));
    check("one outside your job cannot be switched on", /does not make dye lots/.test(await refused(M.setAlert(orgId, qual, { kind: "late_job", timeZone: "UTC" }))));
    for (const a of [{ kind: "late_job" }, { kind: "over_standard", threshold: 10 }, { kind: "runs_out" }, { kind: "rft_below", threshold: 90 }]) await M.setAlert(orgId, boss, { ...a, timeZone: "UTC" });
    out.length = 0; check("nobody is woken at night", (await M.runMessages(orgId, T(today, 3), send)).alerts.due === 0);
    check("a mail that fails leaves it untold", (await M.runMessages(orgId, T(today, 9), down)).alerts.failed === 1 && (await db.select().from(S.paxAlerts).where(eq(S.paxAlerts.userId, boss))).every(a => !Object.values(a.told as any).some((x: any) => x.on)));
    await Promise.all([M.runMessages(orgId, T(today, 9), send), M.runMessages(orgId, T(today, 9), send)]);
    const text = out.map(o => o.html).join("\n"), once = (s: string) => text.split(s).length === 2;
    check("two runs at once tell each problem once", once("EM-1 for") && once("Navy is 20 % over standard") && once("Navy runs out on") && out.every(o => o.to === `${MAIL}boss@example.test`), out.map(o => o.subject));
    check("one batch is too few to judge right first time", !text.includes("Right first time"));
    const n = out.length; await M.runMessages(orgId, T(today, 10), send); await M.runMessages(orgId, T(today, 20), send); check("not again while it lasts", out.length === n);
    await M.setAlert(orgId, boss, { kind: "over_standard", threshold: 25, timeZone: "UTC" }); await M.runMessages(orgId, T(today, 11), send); check("under the new limit: silent", out.length === n);
    await M.setAlert(orgId, boss, { kind: "over_standard", threshold: 15, timeZone: "UTC" }); await M.runMessages(orgId, T(today, 12), send); check("a new limit that is passed is told", out.length === n + 1 && out[n].subject.includes("over standard"), out.slice(n).map(o => o.subject));
    await db.insert(S.paxAlerts).values({ orgId, userId: qual, kind: "late_job", timeZone: "UTC" }); const q = out.length; await M.runMessages(orgId, T(today, 13), send);
    const left = (await seen(qual)).find(a => a.kind === "late_job"); check("one no longer theirs is not sent, is still listed with the reason, and can be switched off", out.length === q && !!left && !left.may && /Not checked/.test(left.note ?? "") && !(await M.stopAlert(orgId, qual, "late_job")).alerts.some(a => a.kind === "late_job"), left);
    const told = JSON.stringify((await db.select().from(S.paxAlerts).where(eq(S.paxAlerts.userId, boss))).map(a => a.told)); check("what is kept holds no figure", !/12|4800|20 %/.test(told.replace(/"at":\d+/g, "").replace(/\d{4}-\d{2}/g, "")), told);
    await M.stopAlert(orgId, boss, "late_job"); check("off is off", !(await seen(boss)).find(a => a.kind === "late_job")!.on);
  } finally { await clean(); await modules(org.enabledModules as string[]); }
  console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
