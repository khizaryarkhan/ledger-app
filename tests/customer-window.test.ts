import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { colourStep, DIP_BUTTON, dipMail, expected, waitingText, latestDate, readReply, replyText, stepOf, stepText, withApproval } from "@/lib/dyeing/customer-window";
import { readAuthor, readMessage } from "@/lib/dyeing/customer-messages";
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

describe("a message", () => {
  it("reads only what is on the form, and keeps its line breaks", () => {
    expect(readMessage({ body: " Hi\r\n\u0007there ", orgId: "x", fromCustomer: false })).toEqual({ message: { orderId: null, body: "Hi\n there", aboutColour: false } });
    expect(readMessage({ body: "Hi", orderId: DIP, aboutColour: true })).toEqual({ message: { orderId: DIP, body: "Hi", aboutColour: true } });
  });
  it("is refused when empty, too long, or about something that is no order", () => {
    for (const b of [null, {}, { body: "  " }, { body: "a".repeat(2001) }, { body: "Hi", orderId: "1 or 1=1" }]) expect(readMessage(b), JSON.stringify(b)?.slice(0, 40)).toHaveProperty("error");
    expect(readAuthor({ saidBy: " " })).toHaveProperty("error");
    expect(readAuthor({ saidBy: "Ali \n Raza" })).toEqual({ author: "Ali Raza" });
  });
  it("approves nothing and touches no order, lab dip or batch", () => {
    const m = src("lib/dyeing/customer-messages-server.ts");
    expect(m).not.toMatch(/update\(|answerDip|setLabDip|lab_dips|insert into (?!customer_messages)/);
    expect(m.match(/update (\w+)/g)).toEqual(["update customer_messages"]);
  });
  it("keeps the public side to the window's own customer, and AI connections out", () => {
    const r = src("app/api/customer-window/[token]/messages/route.ts");
    expect(r).toContain("windowByToken(params.token)"); expect(r).toContain("rateLimit("); expect(r).not.toMatch(/partyId\b.*body|replyToCustomer|conversation\(/);
    for (const p of ["/api/customer-window/abc/messages", `/api/customer-stock/windows/${DIP}/messages`]) expect(checkApiPath(p).ok, p).toBe(false);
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

describe("the email about a lab dip", () => {
  it("says how much waits only when the email does not say it already", () => {
    expect([0, 1].map(n => waitingText(n, true))).toEqual(["", ""]);
    expect(waitingText(3, true)).toBe("3 colours wait for your approval on your page, this one included.");
    expect([0, 1, 2].map(n => waitingText(n, false))).toEqual(["", "1 colour waits for your approval on your page.", "2 colours wait for your approval on your page."]);
  });
  it("leads to the customer's page, not to one lab dip", () => { expect(DIP_BUTTON).toMatch(/your page/); expect(dipMail("Navy", null, ["a"], false).message).toMatch(/open your page to approve it/); });
  it("says the link stays the same", () => expect(src("lib/dyeing/window-mail-server.ts")).toMatch(/the same link each time[\s\S]*Anyone with/));
  it("names the colour and the customer's own number, and asks for the approval", () => {
    const m = dipMail("Dress Blues", "150", ["Round 1, option A"], false);
    expect(m.subject).toBe("Please approve the lab dip for Dress Blues");
    expect(m.message).toMatch(/^We have sent you the lab dip for Dress Blues \(your number 150\)\./);
    expect(m.message).toMatch(/approve it or ask for a change/);
  });
  it("speaks of several, and of one still waiting", () => {
    expect(dipMail("Navy", null, ["a", "b"], false).message).toMatch(/^We have sent you 2 lab dips for Navy\./);
    const again = dipMail("Navy", null, ["a"], true);
    expect(again.subject).toMatch(/^Reminder: please approve/);
    expect(again.message).toMatch(/^The lab dip for Navy is waiting for your approval\./);
    expect(dipMail("Navy", null, ["a", "b"], true).message).toMatch(/^2 lab dips for Navy are waiting/);
  });
});
