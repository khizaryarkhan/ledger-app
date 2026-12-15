/**
 * Writes the generated half of the application bible (docs/bible/generated/*).
 *
 *   npm run bible:generate
 *
 * The content comes from scripts/bible/build.ts, which tests/bible-fresh.test.ts
 * also calls, so a committed file that no longer matches the code fails CI.
 */
import { mkdirSync, writeFileSync } from "fs";
import path from "path";
import { buildBible, buildBibleBundle } from "./bible/build";

const root = path.resolve(__dirname, "..");
const files = buildBible();

for (const [rel, content] of Object.entries(files)) {
  const full = path.join(root, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  console.log(`wrote ${rel} (${Math.round(content.length / 1024)} KB)`);
}

// Written AFTER the files above, because the bundle reads the chapters from disk.
const bundle = buildBibleBundle();
writeFileSync(path.join(root, "lib", "pax", "bible-data.ts"), bundle, "utf8");
console.log(`wrote lib/pax/bible-data.ts (${Math.round(bundle.length / 1024)} KB)`);
