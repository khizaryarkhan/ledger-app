import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { colourStep, expected, latestDate, readReply, replyText, stepOf, stepText, withApproval } from "@/lib/dyeing/customer-window";
import { JOB_STAGES } from "@/lib/dyeing/job-flow";
import { withoutPrivateLinks } from "@/lib/sentry-scrub";
import { checkApiPath } from "@/lib/mcp/policy";

const src = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
const DIP = "11111111-1111-4111-8111-111111111111";

describe("where a colour stands, for the customer", () => {
  const at = (p: Partial<Parameters<typeof colourStep>[0]>) => colourStep({ toCome: 0, received: 100, delivered: 0, inLots: 100, stages: [], ...p });
  it("has a word for every one of our stages, and says nothing about invoicing", () => {
    for (const s of JOB_STAGES) expect(stepOf(s), s).toBeTruthy();
    expect(stepOf("invoice")).toBe("delivered");
  });
  it("waits for fabric, then has it", () => {
    expect(at({ received: 0, inLots: 0, toCome: 100 })).toBe("ordered");
    expect(at({ inLots: 0 })).toBe("received");
  });
  it("speaks for the goods furthest behind", () => {
    expect(at({ stages: ["ready", "dyeing"] })).toBe("dyeing");
    expect(at({ stages: ["ready"], inLots: 60 })).toBe("received");
  });
  it("says Delivered only when all of it is", () => {
    expect(at({ stages: ["closed"], delivered: 100 })).toBe("delivered");
    expect(at({ stages: ["closed"], delivered: 100, toCome: 50 })).toBe("ordered");
    expect(at({ stages: ["closed", "finishing"], delivered: 50 })).toBe("finishing");
  });
});

describe("a colour that waits for approval", () => {
  it("holds fabric that is here, and says who it waits for", () => {
    expect(withApproval("received", "yours")).toBe("approval");
    expect(withApproval("received", null)).toBe("received");
    expect(withApproval("ordered", "yours")).toBe("ordered");
    expect(withApproval("dyeing", "ours")).toBe("dyeing");
    expect(stepText("approval", "yours")).toBe("Awaiting your approval");
    for (const d of ["ours", "answered"] as const) expect(stepText("approval", d)).not.toMatch(/awaiting your/i);
  });
});

describe("the date a customer reads", () => {
  it("never shows a passed date as if it still held", () => {
    expect(expected("2026-12-26", "received", "2026-12-31")).toEqual({ passed: "2026-12-26" });
    expect(expected("2026-12-31", "received", "2026-12-31")).toEqual({ date: "2026-12-31" });
    expect(expected("2026-12-26", "ready", "2026-12-31")).toBeNull();
    expect(expected("2027-01-05", "delivered", "2026-12-31")).toBeNull();
    expect(expected(null, "dyeing", "2026-12-31")).toBeNull();
  });
  it("takes a new date given on the dye lot", () => expect(latestDate(["2026-12-26", null, "2027-01-04"])).toBe("2027-01-04"));
});

describe("an answer from somebody we cannot see", () => {
  const ok = { dipId: DIP, decision: "Approved", saidBy: " Ali \n Raza ", note: "" };
  it("reads only what is on the form", () => expect(readReply({ ...ok, orgId: "x", formulaId: "y" })).toEqual({ reply: { dipId: DIP, decision: "Approved", reason: null, saidBy: "Ali Raza", note: null } }));
  it("refuses what is missing, too long or not offered", () => {
    for (const bad of [null, {}, { ...ok, dipId: "1 or 1=1" }, { ...ok, decision: "NotChosen" }, { ...ok, saidBy: "  " }, { ...ok, saidBy: "a".repeat(81) }, { ...ok, note: "a".repeat(501) }, { ...ok, decision: "Rejected" }, { ...ok, decision: "Adjust", reason: "constructor" }]) expect(readReply(bad), JSON.stringify(bad)).toHaveProperty("error");
  });
  it("is told to the lab in words", () => {
    expect(replyText({ decision: "Approved", saidBy: "Ali", reason: null }, "B")).toBe("Ali approved option B");
    expect(replyText({ decision: "Adjust", saidBy: "Ali", reason: "red" })).toBe("Ali asked to change it: too red");
  });
});

describe("the private link", () => {
  const server = src("lib/dyeing/customer-window-server.ts");
  it("is looked up by its hash and never kept in the clear", () => {
    expect(server).toContain("eq(customerWindows.tokenHash, hashOf(token))");
    expect(server).toMatch(/tokenEnc: encryptSecret\(token\)/);
    expect(src("db/migrations/0196_customer_window.sql")).not.toMatch(/"token" /);
  });
  it("answers from the public side only through the window's own organisation and customer", () => {
    const pub = server.slice(server.indexOf("export async function windowView"));
    expect(pub).not.toMatch(/listOrders|jobBoard\(|orderDetail/);
    for (const p of ["app/api/customer-window/[token]/route.ts", "app/api/customer-window/[token]/paper/route.ts"]) {
      expect(src(p)).toContain("windowByToken(params.token)");
      expect(src(p)).toContain("rateLimit(");
      expect(src(p)).not.toMatch(/get\("(partyId|orgId)"\)/);
    }
  });
  it("lets nothing on the page start dyeing", () => expect(server).not.toMatch(/answerDip|setLabDip|syncDyeLotDips/));
  it("cannot be read or opened by an AI connection", () => {
    for (const p of ["/api/customer-window/abc", "/api/customer-stock/windows", `/api/customer-stock/windows/${DIP}/send`]) expect(checkApiPath(p).ok, p).toBe(false);
  });
  it("does not send its address on to other sites", () => expect(src("next.config.js")).toMatch(/customer-window[\s\S]{0,200}no-referrer/));
  it("is given out only by opening the window, never by reading about it", () => {
    expect(src("app/api/customer-stock/windows/route.ts")).toMatch(/canPostInventoryTxn\(role\)[\s\S]*windowState\(orgId!, [^,]+\)\)/);
    expect(server).toContain("withUrl = false");
  });
  it("is taken out of error reports", () => {
    expect(withoutPrivateLinks({ u: `/customer-window/${"a".repeat(43)}/paper/x`, v: `/api/portal/${"b".repeat(40)}` })).toEqual({ u: "/customer-window/[link]/paper/x", v: "/api/portal/[link]" });
    for (const f of ["instrumentation-client.ts", "sentry.server.config.ts", "sentry.edge.config.ts"]) expect(src(f), f).toMatch(/beforeSend: [\s\S]*beforeSendTransaction: /);
  });
});
