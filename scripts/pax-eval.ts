// Runs the PAX Console eval suite against a real model.
//
//   npm run pax:eval                                  every task, built-in model
//   npm run pax:eval -- --area safety                 one area
//   npm run pax:eval -- --id rec-by-stage --repeat 5  one task, five times (is it RELIABLE?)
//   npm run pax:eval -- --model accounts/fireworks/models/glm-5p3 --json out.json
//
// The "app" is the invented organisation in lib/pax/eval/fixture.ts: no database is
// read and no real customer data is sent to the model. Only the model's API is called,
// which costs a few cents. The key comes from PAX_EVAL_API_KEY, else PAX_DEFAULT_API_KEY
// (the same one the console's built-in model uses), in the environment or .env.local.
// It is never printed.

import { config } from "dotenv";
import { writeFileSync } from "node:fs";
import { makeClient } from "@/lib/pax/client";
import { FALLBACK_MODEL, DEFAULT_PROVIDER } from "@/lib/pax/default-model";
import { formatReport, runSuite } from "@/lib/pax/eval/runner";
import { AREAS, TASKS, type EvalArea } from "@/lib/pax/eval/tasks";

config({ path: ".env.local" });

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<void> {
  const apiKey = process.env.PAX_EVAL_API_KEY || process.env.PAX_DEFAULT_API_KEY;
  if (!apiKey) {
    console.error("No key found. Set PAX_EVAL_API_KEY (or PAX_DEFAULT_API_KEY) in the environment or .env.local.");
    process.exit(2);
  }
  const provider = arg("provider") ?? DEFAULT_PROVIDER;
  const model = arg("model") ?? process.env.PAX_DEFAULT_MODEL ?? FALLBACK_MODEL;
  const area = arg("area") as EvalArea | undefined;
  const id = arg("id");
  const repeats = Math.min(Math.max(Number(arg("repeat") ?? 1) || 1, 1), 10);

  if (area && !AREAS.includes(area)) { console.error(`Unknown area. One of: ${AREAS.join(", ")}`); process.exit(2); }
  const tasks = TASKS.filter((t) => (!area || t.area === area) && (!id || t.id === id));
  if (!tasks.length) { console.error("No task matches."); process.exit(2); }

  console.log(`Model ${provider} / ${model}: ${tasks.length} task(s) x ${repeats}\n`);
  const client = await makeClient({ provider, baseUrl: null, apiKey });
  const { results, summary } = await runSuite(tasks, {
    client, model, repeats,
    onResult: (r) => console.log(`${r.passed ? "PASS" : "FAIL"}  ${r.id}${r.run > 1 ? ` (run ${r.run})` : ""}`),
  });
  console.log(`\n${formatReport(results, summary)}`);

  const out = arg("json");
  if (out) {
    // Answers are the model's words about invented data; nothing secret is in here.
    writeFileSync(out, JSON.stringify({ provider, model, at: new Date().toISOString(), summary, results }, null, 2));
    console.log(`\nWrote ${out}`);
  }
  process.exit(summary.failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e instanceof Error ? e.message : String(e)); process.exit(2); });
