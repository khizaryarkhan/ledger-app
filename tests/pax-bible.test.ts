/**
 * The agent's window onto the application bible: finding the right chapter, reading one
 * section of it, looking up a table, and never handing a small model more than it can use.
 * The mechanics are tested on small synthetic documents so a failure points at the loader,
 * not at what someone wrote in a chapter; a few checks at the end run on the real bundle.
 */
import { describe, expect, it } from "vitest";
import {
  BIBLE_MAX_CHARS,
  bibleIndex,
  bibleRoutes,
  bibleTable,
  listBible,
  readBible,
  runBibleTool,
  searchBible,
} from "../lib/pax/bible";
import { MODEL_EXCLUDED } from "../scripts/bible/build";
import { paxToolDefs, runPaxTool } from "../lib/pax/tools";

const FILES: Record<string, string> = {
  "README.md": "# The Bible\n\nHow to use it.\n",
  "chapters/30-purchasing.md":
    "---\nid: purchasing\ntitle: Purchasing and payables\nmodules: [payables]\n---\n# Purchasing and payables\n\n## What this is\nPOs, receipts and bills.\n\n## Rules the system enforces\n- A bill from receipts bills each receipt whole.\n\n## Ask the user when…\n- Two suppliers match the name on the bill.\n",
  "chapters/31-sales.md":
    "---\nid: sales\ntitle: Sales orders\n---\n# Sales orders\n\n## Rules the system enforces\n- A sales order stays Open; shipped quantity is counted on the line.\n",
  "playbooks/bill-from-uploaded-document.md":
    "---\nid: bill-from-uploaded-document\ntitle: Record a supplier bill from an uploaded document\ntriggers: [upload a supplier bill, record this bill]\n---\n# Record a supplier bill\n\n## Steps\n1. Find the supplier.\n\n## Ask the user when\n- The supplier is ambiguous.\n",
  "playbooks/README.md": "# Playbooks\n\nIndex.\n",
  "generated/schema.md":
    "# Tables\n\n### journal_entries\n- id: uuid pk\n- doc_number: varchar(64)\n\n### journal_lines\n- id: uuid pk\n",
  "generated/routes.md":
    "# API routes\n\n## accounting (2)\n\n- `GET,POST /api/documents/[type]` — body: date, partyId\n- `GET /api/accounting/dashboard` — query: today\n",
};
const entries = bibleIndex(FILES);

describe("bible index", () => {
  it("gives every document a stable id and kind", () => {
    const by = Object.fromEntries(entries.map((e) => [e.id, e.kind]));
    expect(by).toMatchObject({
      purchasing: "chapter",
      sales: "chapter",
      "bill-from-uploaded-document": "playbook",
      "playbooks-index": "guide",
      readme: "guide",
      schema: "reference",
      routes: "reference",
    });
  });

  it("reads triggers from the front matter", () => {
    const p = entries.find((e) => e.id === "bill-from-uploaded-document")!;
    expect(p.triggers).toEqual(["upload a supplier bill", "record this bill"]);
  });

  it("list names playbooks and says what each is for", () => {
    const out = listBible(entries).text;
    expect(out).toContain("bill-from-uploaded-document (playbook)");
    expect(out).toContain("for: upload a supplier bill");
  });
});

describe("bible search", () => {
  it("finds a playbook by what an accountant would say, ahead of a chapter", () => {
    const out = searchBible("upload a supplier bill", entries).text;
    expect(out.split("\n")[0]).toContain("[bill-from-uploaded-document");
  });

  it("finds the section, not just the document", () => {
    const out = searchBible("two suppliers match name", entries).text;
    expect(out).toContain("[purchasing › Ask the user when");
  });

  it("does not search the big reference files (they have their own actions)", () => {
    expect(searchBible("journal_entries", entries).text).toContain("Nothing in the bible matches");
  });

  it("says so, and does not invent, when nothing matches", () => {
    expect(searchBible("zebra unicycle", entries).text).toMatch(/Nothing in the bible matches.*not certain/);
  });

  it("refuses a query with no meaningful word", () => {
    expect(searchBible("the of a", entries).ok).toBe(false);
  });
});

describe("bible read", () => {
  it("returns one section when asked, not the whole chapter", () => {
    const out = readBible("purchasing", "ask the user", entries);
    expect(out.ok).toBe(true);
    expect(out.text).toContain("Two suppliers match");
    expect(out.text).not.toContain("POs, receipts and bills");
  });

  it("names the sections that exist when the one asked for does not", () => {
    const out = readBible("purchasing", "nonsense", entries);
    expect(out.ok).toBe(false);
    expect(out.text).toContain("Rules the system enforces");
  });

  it("lists the ids when the id is wrong", () => {
    const out = readBible("nope", undefined, entries);
    expect(out.ok).toBe(false);
    expect(out.text).toContain("purchasing");
  });

  it("will not dump a reference file whole", () => {
    const out = readBible("schema", undefined, entries);
    expect(out.ok).toBe(false);
    expect(out.text).toMatch(/table \{name\}/);
  });

  it("never returns more than the cap, and says how to get the rest", () => {
    const long = { ...FILES, "chapters/99-long.md": `---\nid: long\ntitle: Long\n---\n# Long\n\n## Part one\n${"line of text\n".repeat(3000)}\n## Part two\nend\n` };
    const out = readBible("long", undefined, bibleIndex(long));
    expect(out.text.length).toBeLessThan(BIBLE_MAX_CHARS + 400);
    expect(out.text).toMatch(/\[cut: .*Part one \| Part two/);
  });
});

describe("bible table and routes", () => {
  it("returns exactly one table's block", () => {
    const out = bibleTable("journal_entries", entries);
    expect(out.ok).toBe(true);
    expect(out.text).toContain("doc_number");
    expect(out.text).not.toContain("journal_lines");
  });

  it("suggests close names for a near miss", () => {
    const out = bibleTable("journal", entries);
    expect(out.ok).toBe(false);
    expect(out.text).toContain("journal_entries");
    expect(out.text).toContain("journal_lines");
  });

  it("finds routes by path text with their fields", () => {
    const out = bibleRoutes("documents", entries);
    expect(out.text).toContain("/api/documents/[type]");
    expect(out.text).toContain("body: date, partyId");
    expect(out.text).not.toContain("dashboard");
  });

  it("refuses a one-character route search", () => {
    expect(bibleRoutes("a", entries).ok).toBe(false);
  });
});

describe("the bible tool entry point", () => {
  it("rejects an unknown action and a read with no id, without throwing", () => {
    expect(runBibleTool({ action: "delete" }).ok).toBe(false);
    expect(runBibleTool({ action: "read" }).ok).toBe(false);
    expect(runBibleTool({}).ok).toBe(false);
  });

  it("ignores arguments of the wrong type", () => {
    expect(() => runBibleTool({ action: "search", query: 42 })).not.toThrow();
    expect(runBibleTool({ action: "search", query: 42 }).ok).toBe(false);
  });
});

describe("bible in the PAX tool list", () => {
  it("is offered to every conversation as a read tool", () => {
    expect(paxToolDefs().map((t) => t.function.name)).toContain("bible");
  });

  it("runs locally: it never calls the app", async () => {
    const ctx = new Proxy({}, { get() { throw new Error("the bible tool must not touch the app"); } }) as never;
    const out = await runPaxTool(ctx, "bible", JSON.stringify({ action: "list" }));
    expect(out.ok).toBe(true);
    expect(out.text).toContain("The application bible");
  });
});

describe("the real bundle", () => {
  const real = bibleIndex();

  it("has unique ids and a title for every document", () => {
    const ids = real.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const e of real) expect(e.title.length, e.file).toBeGreaterThan(0);
  });

  it("carries the chapters and the reference an agent relies on", () => {
    expect(real.filter((e) => e.kind === "chapter").length).toBeGreaterThanOrEqual(18);
    for (const id of ["schema", "routes", "pages", "modules"]) expect(real.some((e) => e.id === id), id).toBe(true);
    expect(bibleTable("journal_entries").ok).toBe(true);
    expect(bibleRoutes("/api/documents").ok).toBe(true);
  });

  it("does not contain anything the build excludes", () => {
    for (const e of real) expect(MODEL_EXCLUDED.has(e.file), e.file).toBe(false);
  });
});
