import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  chooseModel, DEFAULT_ORG_DAILY_MESSAGES, FALLBACK_MODEL, managedModelFrom, orgDailyCap, publicBuiltIn,
} from "@/lib/pax/default-model";

const KEY = "fw_test_key_0000000000";
const own = { provider: "anthropic", model: "claude-haiku-5-5", baseUrl: null, keyLast4: "abcd", tier: "full" as const, apiKey: "sk-own-1234" };

describe("managedModelFrom: the built-in model comes from the server's environment", () => {
  it("is off when no key is configured", () => {
    expect(managedModelFrom({})).toBeNull();
    expect(managedModelFrom({ PAX_DEFAULT_API_KEY: "   " })).toBeNull();
  });

  it("is off when the key is too short to be real", () => {
    expect(managedModelFrom({ PAX_DEFAULT_API_KEY: "short" })).toBeNull();
  });

  it("uses Fireworks and the fallback model when only a key is set", () => {
    const m = managedModelFrom({ PAX_DEFAULT_API_KEY: KEY })!;
    expect(m.provider).toBe("fireworks");
    expect(m.model).toBe(FALLBACK_MODEL);
    expect(m.baseUrl).toBeNull();
    expect(m.apiKey).toBe(KEY);
    expect(m.keyLast4).toBe("0000");
  });

  it("takes the model name from the environment", () => {
    const m = managedModelFrom({ PAX_DEFAULT_API_KEY: KEY, PAX_DEFAULT_MODEL: "accounts/fireworks/models/glm-5p3" })!;
    expect(m.model).toBe("accounts/fireworks/models/glm-5p3");
  });

  it("ignores a model name with characters a model id cannot hold", () => {
    const m = managedModelFrom({ PAX_DEFAULT_API_KEY: KEY, PAX_DEFAULT_MODEL: "bad name; drop table" })!;
    expect(m.model).toBe(FALLBACK_MODEL);
  });

  it("proposes changes by default; PAX_DEFAULT_TIER=read switches that off", () => {
    expect(managedModelFrom({ PAX_DEFAULT_API_KEY: KEY, PAX_DEFAULT_TIER: "read" })!.tier).toBe("read");
    expect(managedModelFrom({ PAX_DEFAULT_API_KEY: KEY })!.tier).toBe("full");
    expect(managedModelFrom({ PAX_DEFAULT_API_KEY: KEY, PAX_DEFAULT_TIER: "full" })!.tier).toBe("full");
  });
});

describe("chooseModel: a user's own model always wins", () => {
  const managed = managedModelFrom({ PAX_DEFAULT_API_KEY: KEY })!;

  it("uses the user's own model when they have one", () => {
    const c = chooseModel(own, managed)!;
    expect(c.source).toBe("own");
    expect(c.model.apiKey).toBe("sk-own-1234");
  });

  it("falls back to the built-in model when they have none", () => {
    const c = chooseModel(null, managed)!;
    expect(c.source).toBe("default");
    expect(c.model.provider).toBe("fireworks");
  });

  it("returns nothing when neither exists", () => {
    expect(chooseModel(null, null)).toBeNull();
  });

  it("still uses the user's own model when no built-in is configured", () => {
    expect(chooseModel(own, null)!.source).toBe("own");
  });
});

describe("publicBuiltIn: what a browser may be told", () => {
  it("is null when there is no built-in model", () => {
    expect(publicBuiltIn(null)).toBeNull();
  });

  it("gives only the brand: never the key, the model or the host", () => {
    const p = publicBuiltIn(managedModelFrom({ PAX_DEFAULT_API_KEY: KEY })!)!;
    expect(p.label).toBe("PAX Intelligence");
    expect(JSON.stringify(p)).not.toContain(KEY);
    expect(JSON.stringify(p)).not.toMatch(/deepseek|glm|fireworks|v4p1/i);
    expect(Object.keys(p)).toEqual(["label"]);
  });
});

describe("orgDailyCap: the platform pays for the built-in model, so it is capped", () => {
  it("has a default", () => {
    expect(orgDailyCap({})).toBe(DEFAULT_ORG_DAILY_MESSAGES);
  });

  it("can be set from the environment", () => {
    expect(orgDailyCap({ PAX_DEFAULT_DAILY_MESSAGES: "50" })).toBe(50);
  });

  it("ignores nonsense and values below one", () => {
    expect(orgDailyCap({ PAX_DEFAULT_DAILY_MESSAGES: "lots" })).toBe(DEFAULT_ORG_DAILY_MESSAGES);
    expect(orgDailyCap({ PAX_DEFAULT_DAILY_MESSAGES: "0" })).toBe(DEFAULT_ORG_DAILY_MESSAGES);
    expect(orgDailyCap({ PAX_DEFAULT_DAILY_MESSAGES: "-5" })).toBe(DEFAULT_ORG_DAILY_MESSAGES);
  });
});

describe("the chat route wires the default in without weakening the org's rules", () => {
  const src = readFileSync(join(process.cwd(), "app/api/pax-console/chat/route.ts"), "utf8");

  it("resolves the model through the own-then-default rule", () => {
    expect(src).toContain("getEffectiveModel");
    expect(src).not.toMatch(/getSecretModel\(/);
  });

  it("caps the built-in model per organisation", () => {
    expect(src).toMatch(/source === "default"[\s\S]{0,200}rateLimit\(`pax-default:/);
  });

  it("still applies the organisation's provider rules and the data notice to the built-in model", () => {
    expect(src).toContain("providerRefusal(policy, model.provider");
    expect(src).toContain("hasConsented");
  });
});

describe("the settings route", () => {
  const src = readFileSync(join(process.cwd(), "app/api/pax-console/settings/route.ts"), "utf8");

  it("tells the browser about the built-in model only through publicBuiltIn", () => {
    expect(src).toContain("publicBuiltIn(managedModelFrom(process.env))");
    expect(src).not.toMatch(/PAX_DEFAULT_API_KEY/);
  });
});
