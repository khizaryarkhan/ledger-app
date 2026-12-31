import { describe, expect, it } from "vitest";
import { clockIn, isDue, morningMessage, sayDay } from "@/lib/dyeing/morning";

describe("whose morning it is", () => {
  it("reads the clock where the person is, summer time included", () => {
    expect(clockIn("Asia/Karachi", new Date("2027-01-04T02:05:00Z"))).toEqual({ day: "2027-01-04", hour: 7, tz: -300 });
    expect(clockIn("America/New_York", new Date("2027-01-04T02:05:00Z"))).toEqual({ day: "2027-01-03", hour: 21, tz: 300 });
    expect(clockIn("Europe/London", new Date("2027-07-01T06:05:00Z"))).toMatchObject({ hour: 7, tz: -60 });
    expect(clockIn("Asia/Kolkata", new Date("2027-01-04T01:35:30Z"))).toMatchObject({ hour: 7, tz: -330 });
    expect(clockIn("Nowhere/Land", new Date())).toBeNull();
  });
  it("is due once, from its hour, and not in the afternoon", () => {
    const at = (hour: number) => ({ day: "2027-01-04", hour });
    expect([6, 7, 10, 11, 15].map(h => isDue({ hour: 7, lastSentOn: "2027-01-03" }, at(h)))).toEqual([false, true, true, false, false]);
    expect(isDue({ hour: 7, lastSentOn: "2027-01-04" }, at(7))).toBe(false);
    expect(isDue({ hour: 7, lastSentOn: null }, at(7))).toBe(true);
  });
  it("says the weekday", () => expect([sayDay("2027-01-04"), sayDay("2028-02-29")]).toEqual(["Mon 4 Jan", "Tue 29 Feb"]));
});

describe("what it says", () => {
  const job = (p: object) => ({ key: "a", kind: "lot", href: "/", name: "R-001", customer: "A <b>& Sons", shade: "Navy", colour: null, depth: null, kg: 300, due: "2027-01-08", status: "will", ready: "2027-01-10", daysOver: 2, causes: ["Winch 1 is stopped."], fixes: [{ kind: "move", text: "Dye PB-1 on Mon 4 Jan on Winch 2.", moves: [], ready: null, saves: true }], ...p }) as any;
  it("leads with the count, then each job with its date, reason and rescue", () => {
    const m = morningMessage({ jobs: [job({}), job({ name: "R-002", status: "ok" })], noHours: false }, "Mill\r\nBcc: x", "https://x/late")!;
    expect(m.subject).toBe("1 job will miss its date · Mill Bcc: x");
    for (const s of ["R-001 · Navy", "Due Fri 8 Jan", "Sun 10 Jan", "2 days late", "Winch 1 is stopped.", "This saves it:", "on Winch 2."]) expect(m.html).toContain(s);
    expect(m.html).not.toContain("R-002");
    expect(m.html).not.toContain("A <b>& Sons");
  });
  it("is short on a good day, and is not sent when there is nothing to say", () => {
    expect(morningMessage({ jobs: [job({ status: "ok" })], noHours: false }, "Mill", "u")!.subject).toBe("All 1 open jobs are on time · Mill");
    expect(morningMessage({ jobs: [], noHours: false }, "Mill", "u")).toBeNull();
  });
});
