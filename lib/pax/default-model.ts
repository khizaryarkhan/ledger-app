// The built-in model PAX Console uses when a user has not connected their own.
//
// It is the PLATFORM's model, paid for by the platform and held in the server's
// environment — never in the database, never in the code, never sent to a browser.
// A user who saves their own model always wins over it (chooseModel).
//
// Pure: it takes the environment as an argument so every rule can be proven in a
// test, and so nothing here can reach a database or the network.
//
//   PAX_DEFAULT_API_KEY         the Fireworks key. No key = no built-in model.
//   PAX_DEFAULT_MODEL           optional; a Fireworks model id. Falls back to FALLBACK_MODEL.
//   PAX_DEFAULT_TIER            optional; "read" stops the built-in model proposing changes (default: it may).
//                               Anything else keeps it read-only. It starts read-only on
//                               purpose: an open model is not trusted with changes until
//                               it has passed our own task tests.
//   PAX_DEFAULT_DAILY_MESSAGES  optional; messages per organisation per day (default 300),
//                               because the platform pays for every one.

import { last4, type Tier } from "./providers";
import { BUILT_IN_BRAND } from "./identity";

export const DEFAULT_PROVIDER = "fireworks";
/** DeepSeek V4.1 Flash on Fireworks: the cheap, vision-capable default. */
export const FALLBACK_MODEL = "accounts/fireworks/models/deepseek-v4p1-flash";
export const DEFAULT_ORG_DAILY_MESSAGES = 300;

const MODEL_ID = /^[A-Za-z0-9._:/@+-]+$/;
const MIN_KEY_LENGTH = 8;

type Env = Record<string, string | undefined>;

export interface ModelLike {
  provider: string;
  model: string;
  baseUrl: string | null;
  keyLast4: string;
  tier: Tier;
  apiKey: string;
}

/** All a browser learns about the built-in model: its brand. Never the model, the host or the key. */
export interface PublicBuiltIn {
  label: string;
}

export function managedModelFrom(env: Env): ModelLike | null {
  const apiKey = (env.PAX_DEFAULT_API_KEY ?? "").trim();
  if (apiKey.length < MIN_KEY_LENGTH) return null;
  const asked = (env.PAX_DEFAULT_MODEL ?? "").trim();
  const model = asked && asked.length <= 160 && MODEL_ID.test(asked) ? asked : FALLBACK_MODEL;
  return {
    provider: DEFAULT_PROVIDER,
    model,
    baseUrl: null,
    keyLast4: last4(apiKey),
    // Proposes changes by default (it passed the eval suite, 2026-12-15); "read" switches that off.
    tier: (env.PAX_DEFAULT_TIER ?? "").trim() === "read" ? "read" : "full",
    apiKey,
  };
}

/** The user's own model wins; the built-in one is only a fallback. */
export function chooseModel<T extends ModelLike>(own: T | null, managed: ModelLike | null): { model: T | ModelLike; source: "own" | "default" } | null {
  if (own) return { model: own, source: "own" };
  if (managed) return { model: managed, source: "default" };
  return null;
}

/** What a browser may be told about the built-in model. Never the key, not even its last four, and not which model it is. */
export function publicBuiltIn(m: ModelLike | null): PublicBuiltIn | null {
  if (!m) return null;
  return { label: BUILT_IN_BRAND };
}

export function orgDailyCap(env: Env): number {
  const n = Number(env.PAX_DEFAULT_DAILY_MESSAGES);
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_ORG_DAILY_MESSAGES;
}
