// Every working screen of the app is described somewhere in the bible, so an agent asked "how do
// I…" about any screen finds it. Asked for 2026-12-16: "our bible should cover end to end
// operational knowledge of the application". A new screen fails this until a chapter or playbook
// names its path, or it is added below with the reason it is not operational.
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Screens an accountant never works in. Each pattern carries its reason. */
const NOT_OPERATIONAL: readonly { pattern: RegExp; why: string }[] = [
  { pattern: /^\/admin(-login|\/|$)/, why: "platform admin, our staff only" },
  { pattern: /-alternative$|^\/alternatives$|^\/accounts-receivable-software-for-|^\/automated-invoice-reminders$|^\/credit-control-software$|^\/customer-payment-portal$/, why: "marketing pages" },
  { pattern: /^\/blog(\/|$)/, why: "marketing blog" },
  { pattern: /^\/(privacy|terms)$/, why: "legal pages" },
  { pattern: /^\/print\//, why: "print layouts of documents already described" },
  { pattern: /^\/oauth\/authorize$/, why: "AI-connection consent screen, chapter 72 covers the flow" },
];

const pages = [...new Set([...readFileSync("docs/bible/generated/pages.md", "utf8").matchAll(/`(\/[^`]*)`/g)].map((m) => m[1]))];
const text = ["docs/bible/chapters", "docs/bible/playbooks"]
  .flatMap((d) => readdirSync(d).filter((f) => f.endsWith(".md")).map((f) => readFileSync(`${d}/${f}`, "utf8"))).join("\n");

/** A path is mentioned as itself, or (for a dynamic one) as its parent followed by a slash. */
const mentioned = (p: string): boolean => text.includes(p) || (p.includes("[") && text.includes(p.replace(/\/\[[^\]]+\].*$/, "") + "/"));

describe("bible coverage", () => {
  it("reads the screen list", () => expect(pages.length).toBeGreaterThan(150));
  it("describes every working screen", () => {
    const missing = pages.filter((p) => !NOT_OPERATIONAL.some((n) => n.pattern.test(p)) && !mentioned(p));
    expect(missing, "Describe these screens in a chapter or playbook, or list them in NOT_OPERATIONAL with a reason").toEqual([]);
  });
});
