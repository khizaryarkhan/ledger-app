/**
 * The generated half of the application bible (docs/bible/generated) is read
 * by the PAX agents as fact. A table, route or screen that changes without the
 * bible being rebuilt means an agent confidently describing something that is no
 * longer true, so the committed files must equal what the code produces now.
 *
 * Fix a failure with:  npm run bible:generate
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "fs";
import path from "path";
import { MODEL_EXCLUDED, buildBible, buildBibleBundle } from "../scripts/bible/build";

const root = path.resolve(__dirname, "..");
const built = buildBible();
const bundle = buildBibleBundle();

describe("application bible: the bundle the PAX agents read", () => {
  it("lib/pax/bible-data.ts is current", () => {
    const file = path.join(root, "lib", "pax", "bible-data.ts");
    expect(existsSync(file), "lib/pax/bible-data.ts is missing. Run: npm run bible:generate").toBe(true);
    const onDisk = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
    expect(onDisk === bundle, "lib/pax/bible-data.ts is stale. Run: npm run bible:generate").toBe(true);
  });

  it("leaves out what a tenant's chat must not be able to repeat", () => {
    for (const key of MODEL_EXCLUDED) expect(bundle, key).not.toContain(`${JSON.stringify(key)}:`);
    expect(bundle).not.toMatch(/Known access and permission issues/i);
  });

  it("still carries what an accountant's agent needs", () => {
    for (const key of ["README.md", "known-issues.md", "generated/schema.md", "generated/routes.md"]) {
      expect(bundle, key).toContain(`${JSON.stringify(key)}:`);
    }
    expect(bundle).toMatch(/"chapters\/11-documents-and-posting\.md":/);
    expect(bundle).toMatch(/"chapters\/72-ai-console-and-mcp\.md":/);
  });
});

describe("application bible: generated reference matches the code", () => {
  for (const [rel, content] of Object.entries(built)) {
    it(`${rel} is current`, () => {
      const file = path.join(root, rel);
      expect(existsSync(file), `${rel} is missing. Run: npm run bible:generate`).toBe(true);
      const onDisk = readFileSync(file, "utf8").replace(/\r\n/g, "\n");
      expect(onDisk === content, `${rel} is stale. Run: npm run bible:generate`).toBe(true);
    });
  }

  it("lists every table, route and screen it claims to", () => {
    const schema = built["docs/bible/generated/schema.md"];
    const tables = (schema.match(/^### /gm) ?? []).length;
    expect(tables).toBeGreaterThan(150);
    expect(built["docs/bible/generated/routes.md"]).toMatch(/\d+ routes\./);
    expect(built["docs/bible/generated/pages.md"]).toMatch(/\d+ screens/);
  });

  it("is deterministic: no dates or commit hashes that would make it differ per run", () => {
    for (const [rel, content] of Object.entries(built)) {
      expect(content, rel).not.toMatch(/\b20\d\d-\d\d-\d\dT\d\d:/);
      expect(content, rel).not.toMatch(/commit [0-9a-f]{7,}/i);
    }
  });
});
