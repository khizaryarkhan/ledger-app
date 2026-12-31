import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALERTS, ALERT_INPUT, ALERT_KINDS, SEND_WHEN, alertEmail, booksModel, isSendDay, isSendTime, lateProblems, nextSend, outProblems, overProblems, reportEmail, rftProblems, sayWhen, weekday, whatIsNew, type Told } from "@/lib/pax/messages";
import { readOffer } from "@/lib/pax/dyeing/message-tool";
import { orchestratorRules } from "@/lib/pax/dyeing/agents";
import { buildReport } from "@/lib/pax/dyeing/engine";
import { resolveReport } from "@/lib/pax/saved-reports";
import { paxToolDefs, runPaxTool } from "@/lib/pax/tools";
import { exportOf } from "@/components/pax/export";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const H = 3_600_000;

describe("when a report is sent", () => {
  it("knows the days", () => { expect([weekday("2027-01-04"), weekday("2027-01-10")]).toEqual([1, 7]); expect(isSendDay({ days: [1, 5], hour: 8 }, "2027-01-08")).toBe(true); expect(isSendDay({ days: [1], hour: 8 }, "2027-01-05")).toBe(false); expect([isSendDay({ monthDay: 28, hour: 8 }, "2027-02-28"), isSendDay({ monthDay: 1, hour: 8 }, "2027-01-11")]).toEqual([true, false]); });
  it("once, from its hour, made up for a few hours, never twice in a day", () => {
    const w = { days: [1], hour: 8, lastSentOn: null };
    expect([7, 8, 11, 12].map(hour => isSendTime(w, { day: "2027-01-04", hour }))).toEqual([false, true, true, false]);
    expect(isSendTime({ ...w, lastSentOn: "2027-01-04" }, { day: "2027-01-04", hour: 9 })).toBe(false); expect(isSendTime({ ...w, lastSentOn: "2026-12-28" }, { day: "2027-01-04", hour: 8 })).toBe(true); expect(isSendTime(w, { day: "2027-01-05", hour: 8 })).toBe(false);
  });
  it("shows the next day it really goes out", () => {
    const at = (hour: number, lastSentOn: string | null, day = "2027-01-04") => nextSend({ days: [1], hour: 8, lastSentOn }, { day, hour });
    expect([at(7, null), at(9, null), at(12, null), at(9, "2027-01-04"), at(9, null, "2027-01-05")]).toEqual(["2027-01-04", "2027-01-04", "2027-01-11", "2027-01-11", "2027-01-11"]); expect(nextSend({ monthDay: 1, hour: 8, lastSentOn: "2027-01-01" }, { day: "2027-01-01", hour: 9 })).toBe("2027-02-01");
  });
  it("says it in words", () => expect([sayWhen({ days: [1], hour: 8 }), sayWhen({ days: [5, 1, 3], hour: 9 }), sayWhen({ days: [1, 2, 3, 4, 5, 6, 7], hour: 6 }), sayWhen({ monthDay: 1, hour: 7 })]).toEqual(["Every Monday at 8:00", "Every Monday, Wednesday and Friday at 9:00", "Every day at 6:00", "On day 1 of every month at 7:00"]));
  it("refuses what cannot be a schedule", () => {
    const ok = (w: object) => SEND_WHEN.safeParse({ hour: 8, timeZone: "Asia/Karachi", ...w }).success;
    expect([ok({ days: [1] }), ok({ monthDay: 28 })]).toEqual([true, true]);
    for (const bad of [{}, { days: [] }, { days: [8] }, { days: [1], monthDay: 1 }, { monthDay: 31 }, { days: [1], hour: 3 }, { days: [1], timeZone: "Nowhere/Land" }, { days: [1], to: "x@y.z" }]) expect(ok(bad), JSON.stringify(bad)).toBe(false);
  });
});

describe("a saved report that looks ahead moves with the calendar", () => {
  const at = (from: string | undefined, to: string | undefined, on: string, today: string) => { const r = resolveReport({ v: 2, dates: "rolling", on, report: { dataset: "at_risk", from, to } as any }, today); return [r.from, r.to]; };
  it("this week stays this week, this month this month, and anything else keeps its distance", () => {
    expect(at(undefined, "2027-01-24", "2027-01-20", "2027-01-25")).toEqual([undefined, "2027-01-31"]); expect(at("2027-01-18", "2027-01-24", "2027-01-20", "2027-02-02")).toEqual(["2027-02-01", "2027-02-07"]);
    expect(at("2027-01-01", "2027-01-31", "2027-01-20", "2027-02-10")).toEqual(["2027-02-01", "2027-02-28"]); expect(at("2027-01-20", "2027-01-27", "2027-01-20", "2027-01-25")).toEqual(["2027-01-25", "2027-02-01"]);
  });
  it("what was over, or meant as a date, does not slide", () => {
    expect(at("2027-01-01", "2027-01-31", "2027-02-20", "2027-03-01")).toEqual(["2027-02-01", "2027-02-28"]); expect(at("2027-01-01", undefined, "2027-01-20", "2027-02-10")).toEqual(["2027-01-01", undefined]);
    expect(at(undefined, "2027-03-15", "2027-01-20", "2027-02-10")).toEqual([undefined, "2027-03-15"]); expect(at("2027-01-05", "2027-02-10", "2027-01-20", "2027-02-01")).toEqual(["2027-01-05", "2027-02-10"]);
  });
  it("next week stays next week, and today to Sunday ends on Sunday", () => { expect(at("2027-01-25", "2027-01-31", "2027-01-20", "2027-02-01")).toEqual(["2027-02-08", "2027-02-14"]); expect(at("2027-01-20", "2027-01-24", "2027-01-20", "2027-01-25")).toEqual(["2027-01-25", "2027-01-31"]); });
  it("this week, asked on its last day, is still this week", () => expect(at("2027-01-18", "2027-01-24", "2027-01-24", "2027-01-27")).toEqual(["2027-01-25", "2027-01-31"]));
  it("overdue means before today", () => expect(at(undefined, "2027-01-19", "2027-01-20", "2027-02-10")).toEqual([undefined, "2027-02-09"]));
  it("kept dates are kept", () => expect(resolveReport({ v: 2, dates: "fixed", on: "2027-01-20", report: { dataset: "at_risk", to: "2027-01-24" } as any }, "2027-03-01").to).toBe("2027-01-24"));
});

describe("what is news", () => {
  const p = (key: string) => ({ key, text: key, href: "/" }), run = (told: Told, keys: string[], at: number) => { const r = whatIsNew(told, keys.map(p), at); return { news: r.news.map(x => x.key), next: r.next }; };
  it("told when it starts, silent while it lasts, told again when it comes back another day", () => {
    const a = run({}, ["x", "y"], 0); expect(a.news).toEqual(["x", "y"]);
    const b = run(a.next, ["x", "y", "z"], 100 * H); expect(b.news).toEqual(["z"]);
    const c = run(b.next, ["z"], 101 * H); expect([c.news, c.next.x.on]).toEqual([[], false]);
    expect(run(c.next, ["x", "z"], 102 * H).news).toEqual([]); expect(run(c.next, ["x", "z"], 125 * H).news).toEqual(["x"]);
  });
  it("one that comes and goes is told once, however long it goes on; gone for a whole day, it is new", () => {
    let told = run({}, ["x"], 0).next;
    for (let h = 1; h < 100; h++) { const r = run(told, h % 2 ? [] : ["x"], h * H); expect(r.news, `${h}`).toEqual([]); told = r.next; }
    expect(run(told, ["x"], 122 * H).news).toEqual([]); expect(run(told, ["x"], 123 * H).news).toEqual(["x"]);
  });
  it("nothing changed means nothing to write; what is long over is forgotten", () => { const a = run({}, ["x"], 0).next; expect(run(a, ["x"], 5 * H).next).toEqual(a); expect(run(run(a, [], H).next, [], 9 * 24 * H).next).toEqual({}); });
});

describe("the problems", () => {
  const rep = (dataset: string, columns: string[], rows: (string | number | null)[][]) => ({ dataset, columns: columns.map(k => ({ key: k, label: k === "standard" ? "Standard (kg)" : k, kind: "qty" })), rows: rows.map(cells => ({ cells })) }) as any;
  it("right first time: only below the limit, and only with enough batches to judge", () => {
    const go = (judged: number, pct: number | null) => rftProblems(rep("rft", ["judged", "right", "rft_pct"], [[judged, 3, pct]]), 90, "2027-01").length;
    expect([go(5, 60), go(4, 60), go(5, 90), go(5, null)]).toEqual([1, 0, 0, 0]);
  });
  it("over standard: each item above the limit, in its own unit", () => {
    const got = overProblems(rep("consumption", ["item", "variance_pct", "standard", "actual"], [["Navy", 13.33, 9, 10.2], ["Salt", 10, 180, 198], ["New dye", null, 0, 5]]), 10, "2027-01");
    expect(got.map(x => [x.key, x.text, x.detail])).toEqual([["over:2027-01:Navy:kg", "Navy is 13.33 % over standard this month", "Used 10.2 kg, the formulas say 9 kg."]]);
  });
  it("runs out: the first batch each item is short for", () => expect(outProblems([{ no: "PB-2", day: "2027-01-09", short: ["Navy", "Salt"] }, { no: "PB-1", day: "2027-01-06", short: ["Navy"] }]).map(x => x.text)).toEqual(["Navy runs out on Wed 6 Jan", "Salt runs out on Sat 9 Jan"]));
  it("late jobs: with the reason and the rescue", () => { const j = { key: "lot:1", name: "DL-1", customer: "Alpha", status: "will", due: "2027-01-08", ready: "2027-01-10", causes: ["Winch 1 is stopped."], fixes: [{ text: "Dye it on Winch 2.", saves: true }], href: "/" }; expect(lateProblems([j, { ...j, key: "b", status: "tight" }])).toEqual([{ key: "lot:1", href: "/supply-chain/late", text: "DL-1 for Alpha, due Fri 8 Jan: ready Sun 10 Jan", detail: "Winch 1 is stopped. This saves it: Dye it on Winch 2." }]); });
  it("limits are sane, and only for alerts that have one", () => { const ok = (a: object) => ALERT_INPUT.safeParse({ timeZone: "UTC", ...a }).success; expect([ok({ kind: "rft_below", threshold: 85 }), ok({ kind: "rft_below", threshold: 0 }), ok({ kind: "rft_below", threshold: 101 }), ok({ kind: "late_job" }), ok({ kind: "stock" })]).toEqual([true, false, false, true, false]); });
});

describe("the emails", () => {
  const facts = Array.from({ length: 45 }, (_, i) => ({ ref: `B${i}`, href: null, day: "2027-01-04", uom: "kg", dims: { shade: i ? `Shade ${i}` : "<b>Navy</b>" }, n: { redyes: 1, redyedIn: 1000.5, firstTime: 0, redyeCost: null } }));
  const r = buildReport({ request: { dataset: "redyes", groupBy: ["shade"], measures: ["redyes", "kg"], limit: 100 } as any, facts, from: "2027-01-01", to: "2027-01-20", canSeeCost: true, currency: "PKR", refreshedAt: "" });
  const m = reportEmail(exportOf(r, "Re-dyeing", "Mill", "2027-01-20 08:00"), "Re-dyeing\r\nBcc: x@y.z", "Mill", { days: [1], hour: 8 }, "https://app");
  it("carry the table, its total, how to stop it, and no markup from names", () => {
    expect(m.subject).toBe("Re-dyeing Bcc: x@y.z · Mill"); for (const s of ["1,000.5", "Total", "5 more rows are in the app", "every monday at 8:00", "https://app/pax-console?tab=reports", "&lt;b&gt;Navy"]) expect(m.html).toContain(s);
    expect(m.html).not.toContain("<b>Navy</b>");
  });
  it("books: rows left out are named", () => expect(booksModel({ grid: { columns: [], rows: [], totals: [], moreRows: 12 }, note: "n" }, "x", "y", "2027-01-20").notes).toEqual(["12 smaller rows are not shown; the totals include them.", "n"]));
  it("say when there is nothing", () => expect(reportEmail(exportOf(buildReport({ request: { dataset: "redyes", groupBy: ["shade"] } as any, facts: [], from: "2027-01-01", to: "2027-01-20", canSeeCost: true, currency: null, refreshedAt: "" }), "T", "Mill", "x"), "T", "Mill", { days: [1], hour: 8 }, "a").html).toContain("nothing on record"));
  it("an alert leads with the first problem and links each", () => { const a = alertEmail([{ kind: "runs_out", news: [{ key: "a", text: "Navy <i>runs out", href: "/supply-chain/reorder" }, { key: "b", text: "Salt", href: "/x" }] }], "Mill", "https://app"); expect(a.subject).toBe("Navy <i>runs out, and 1 more · Mill"); expect(a.html).toContain('href="https://app/supply-chain/reorder"'); expect(a.html).not.toContain("<i>"); });
  it("a report on the books has its currency on every row", () => {
    const g = booksModel({ grid: { columns: ["Current", "1-30"], rows: [{ key: "Acme", currency: "USD", cells: { Current: 5 }, total: 5 }], totals: [{ currency: "USD", cells: { Current: 5 }, total: 5 }] }, note: "n" }, "Ageing", "Mill", "2027-01-20");
    expect(g.sections[0].rows.map(x => x.cells)).toEqual([["Acme", "USD", 5, 0, 5], ["Total", "USD", 5, 0, 5]]);
    expect(booksModel({ totals: [{ currency: "USD", count: 2, amount: 10 }], groups: [{ key: "A", amount: 10, nested: {} }] }, "x", "y", "2027-01-20").sections.map(s => s.columns.map(c => c.kind))).toEqual([["text", "int", "money"], ["text", "money"]]);
  });
});

describe("asked in the chat", () => {
  const shown = [{ dataset: "redyes", groupBy: ["shade"] } as any], go = (a: object, may: any[] = [...ALERT_KINDS], list = shown) => readOffer(a, list, "2027-01-20", may);
  it("fills in the form, and says it is not set up yet", () => {
    const r = go({ what: "report", days: ["Monday"], hour: 8 }); expect(r.ok && r.offer).toEqual({ what: "report", title: "Re-dyeing by colour", report: shown[0], on: "2027-01-20", when: { days: [1], hour: 8 } }); expect(r.text).toMatch(/NOT set up yet/);
    const a = go({ what: "alert", alert: "over_standard", threshold: 10 }); expect(a.ok && a.offer).toEqual({ what: "alert", kind: "over_standard", threshold: 10 });
    expect(go({ what: "report" }).text).toMatch(/filled in with Monday.*filled in with 8:00/);
  });
  it("refuses in words", () => { expect(go({ what: "report", hour: 8 }, [], []).text).toMatch(/no report is on the screen yet/); expect(go({ what: "alert", alert: "late_job" }, []).text).toMatch(/access does not include/); expect(go({ what: "report", hour: 2 }).text).toMatch(/from 5:00 to 20:00/); expect(go({ what: "alert", alert: "rft_below", threshold: 400 }).ok).toBe(false); expect(go({ what: "report", to: "boss@x.y" }).ok).toBe(false); });
  it("is a tool only where there is a form for it", async () => { expect(paxToolDefs({}).some(t => t.function.name === "offer_message")).toBe(false); expect((await runPaxTool({} as any, "offer_message", "{}", {})).ok).toBe(false); expect(orchestratorRules(false).join()).toMatch(/offer_message/); });
});

describe("who gets it", () => {
  it("someone who can never be sent one is told so, and is not given a form", () => {
    const chat = src("app/api/pax-console/chat/route.ts"), offer = chat.slice(chat.indexOf("env.offerMessage ="));
    expect(offer.indexOf("liveCaller(orgId!, userId)")).toBeGreaterThan(0); expect(offer.indexOf("liveCaller(orgId!, userId)")).toBeLessThan(offer.indexOf("readOffer("));
    expect(src("components/pax/messages.tsx")).toContain("got.email ?"); expect(src("lib/pax/messages-server.ts")).toContain("fail(ONLY_MEMBERS)");
  });
  const server = src("lib/pax/messages-server.ts");
  it("only the person who asked, with the access of that moment, claimed before it is sent", () => {
    for (const s of ["to: me.email", "to: to.email", "await who(r.ownerUserId)", "claimed = (await db.update", "await who(userId)", "lt(paxSavedReports.lastSentOn, at.day)", "eq(paxAlerts.rev, a.rev)"]) expect(server, s).toContain(s);
    expect(server.match(/await send\(/g)).toHaveLength(2);
  });
  it("every route is the signed-in person's own, and closed to AI connections", () => { for (const f of ["app/api/pax-console/alerts/route.ts", "app/api/pax-console/reports/[id]/schedule/route.ts"]) for (const s of ["isAiCall(session)", "sameOrigin(req)", "userIdOf(session)"]) expect(src(f), `${f} ${s}`).toContain(s); });
  it("an alert is behind the figures it is about", () => expect(ALERT_KINDS.map(k => ALERTS[k].dataset)).toEqual(["at_risk", "rft", "consumption", "plan"]));
});
