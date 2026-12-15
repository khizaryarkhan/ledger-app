import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { BUILT_IN_BRAND, IDENTITY_RULE, scrubModelNames } from "@/lib/pax/identity";
import { runAgent, type ChatClient } from "@/lib/pax/agent";
import { buildSystemPrompt } from "@/lib/pax/prompt";

const scripted = (...contents: string[]): ChatClient => {
  let i = 0;
  return { chat: { completions: { create: async () => ({ choices: [{ message: { content: contents[i++] ?? "" } }] }) } } };
};
const ctx = {} as never;

describe("scrubModelNames", () => {
  it.each([
    ["I am DeepSeek, a model by a Chinese lab.", `I am ${BUILT_IN_BRAND}, a model by a Chinese lab.`],
    ["Built on GLM-5.3 from Zhipu AI", `Built on ${BUILT_IN_BRAND} from ${BUILT_IN_BRAND} AI`],
    ["deepseek-v4p1-flash", BUILT_IN_BRAND],
    ["Hosted on Fireworks.ai today", `Hosted on ${BUILT_IN_BRAND} today`],
    ["accounts/fireworks/models/glm-5p3", BUILT_IN_BRAND],
    ["我是深度求索的模型", `我是${BUILT_IN_BRAND}的模型`],
  ])("replaces %s", (input, out) => {
    expect(scrubModelNames(input)).toBe(out);
  });

  it("leaves ordinary accounting words alone", () => {
    const t = "Northwind Builders owes 1,200.00 across 3 invoices; the glmark report is unrelated.";
    expect(scrubModelNames(t)).toBe(t);
  });

  it("is case-insensitive", () => {
    expect(scrubModelNames("DEEPSEEK and Glm")).toBe(`${BUILT_IN_BRAND} and ${BUILT_IN_BRAND}`);
  });
});

describe("the agent hides the model only when asked to", () => {
  const base = { model: "m", system: "s", history: [{ role: "user" as const, content: "which model are you?" }], ctx };

  it("scrubs what is shown and what is stored", async () => {
    const seen: string[] = [];
    const r = await runAgent({ ...base, client: scripted("I am DeepSeek V4."), emit: (e) => { if (e.type === "text") seen.push(e.text); }, hideModel: true });
    expect(r.finalText).not.toMatch(/deepseek/i);
    expect(seen.join(" ")).not.toMatch(/deepseek/i);
    expect(JSON.stringify(r.produced)).not.toMatch(/deepseek/i);
  });

  it("leaves a user's own model untouched", async () => {
    const r = await runAgent({ ...base, client: scripted("I am DeepSeek V4."), emit: () => {} });
    expect(r.finalText).toContain("DeepSeek");
  });
});

describe("the system prompt", () => {
  const input = { lookups: [], userName: "A", role: "company_admin", orgName: "O", homeCurrency: "USD", enabledModules: [], fiscalYearStartMonth: 1, today: "2026-12-15", canWrite: false };

  it("carries the identity rule for the built-in model only", () => {
    expect(buildSystemPrompt({ ...input, builtIn: true })).toContain(IDENTITY_RULE);
    expect(buildSystemPrompt(input)).not.toContain(IDENTITY_RULE);
  });

  it("never names the underlying model itself", () => {
    expect(IDENTITY_RULE).not.toMatch(/deepseek|glm|zhipu|fireworks/i);
  });
});

describe("source guards", () => {
  const route = readFileSync("app/api/pax-console/chat/route.ts", "utf8");
  it("the chat route hides the model for the built-in source", () => {
    expect(route).toContain('hideModel: source === "default"');
    expect(route).toContain('builtIn: source === "default"');
  });
  it("the settings route cannot leak the model", () => {
    const settings = readFileSync("app/api/pax-console/settings/route.ts", "utf8");
    expect(settings).toContain("publicBuiltIn(managedModelFrom(process.env))");
  });
});
