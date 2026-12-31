import { describe, it, expect } from "vitest";
import { dueState, isBlankCard, isCalendarDay, jobCardError, jobRisk, mergeJobCards, readJobCard, summariseCards, type JobCard } from "@/lib/dyeing/job-card";
import { clientReceiptError } from "@/lib/dyeing/ownership";

const card = (c: Partial<JobCard> = {}): JobCard => ({ shade: null, wash: null, promisedDate: null, note: null, ...c });

describe("job card input", () => {
  it("trims words and treats blanks as not said", () => {
    expect(readJobCard({ shade: "  Navy ", wash: "   ", promisedDate: "", note: 4 as any })).toEqual(card({ shade: "Navy" }));
    expect(isBlankCard(readJobCard({}))).toBe(true);
  });
  it("refuses a date that is not a real day", () => {
    expect(isCalendarDay("2026-02-30")).toBe(false);
    expect(jobCardError(card({ promisedDate: "2026-02-30" }))).toMatch(/not a valid date/);
  });
  it("refuses a promise earlier than the goods arrived, and allows the same day", () => {
    expect(jobCardError(card({ promisedDate: "2026-01-04" }), "2026-01-05")).toMatch(/before the goods arrived/);
    expect(jobCardError(card({ promisedDate: "2026-01-05" }), "2026-01-05")).toBeNull();
  });
  it("refuses a shade longer than the column", () => {
    expect(jobCardError(card({ shade: "x".repeat(81) }))).toMatch(/colour/);
  });
  it("is not part of the receipt's own rules, so a receipt with no card is still valid", () => {
    expect(clientReceiptError({ partyId: "p", receivedDate: "2026-01-05", lines: [{ itemId: "i", qty: 10, sourceLotNo: "A1" }] })).toBeNull();
  });
});

describe("cards on lots made from other lots", () => {
  it("keeps what every source agrees on and the earliest promise", () => {
    expect(mergeJobCards([card({ shade: "Navy", wash: "Soft", promisedDate: "2026-03-09" }), card({ shade: "Navy", wash: "Stone", promisedDate: "2026-03-02" })]))
      .toEqual(card({ shade: "Navy", promisedDate: "2026-03-02" }));
  });
  it("drops the shade when one source never had a card, but keeps the promise", () => {
    expect(mergeJobCards([card({ shade: "Navy", promisedDate: "2026-03-09" }), null])).toEqual(card({ promisedDate: "2026-03-09" }));
  });
  it("is no card at all when nothing survives", () => {
    expect(mergeJobCards([card({ shade: "Navy" }), card({ shade: "Red" })])).toBeNull();
  });
  it("shows a batch every shade on it", () => {
    expect(summariseCards([card({ shade: "Navy" }), card({ shade: "Red", promisedDate: "2026-03-02" }), card({ shade: "Navy" })]))
      .toEqual({ shade: "Navy, Red", promisedDate: "2026-03-02" });
  });
});

describe("how a promise stands", () => {
  it("is late after the day, soon within three days across a month end, otherwise fine", () => {
    expect(dueState("2026-01-30", "2026-01-31")).toBe("late");
    expect(dueState("2026-02-02", "2026-01-30")).toBe("soon");
    expect(dueState("2026-02-03", "2026-01-30")).toBe("ok");
    expect(dueState(null, "2026-01-30")).toBe("none");
  });
  it("flags a batch planned after the promise even when the date is far off", () => {
    expect(jobRisk("2026-02-20", "2026-01-30", ["2026-02-21"])).toBe("planned-after");
    expect(jobRisk("2026-02-20", "2026-01-30", ["2026-02-20", null])).toBeNull();
    expect(jobRisk("2026-01-29", "2026-01-30", [])).toBe("late");
  });
});
