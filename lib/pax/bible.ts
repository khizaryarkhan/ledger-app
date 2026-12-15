// The agent's window onto the application bible (docs/bible).
//
// The bible is far too large to put in every prompt, so the agent asks for what it needs:
// list what exists, search by words, read a chapter or one section of it, look up one table's
// columns, or find routes by name. Everything it can reach is compiled into bible-data.ts by
// scripts/bible/build.ts, which also decides what is NOT offered (see MODEL_EXCLUDED there).
//
// Pure: no filesystem, no network, no database. It cannot change anything and holds no figures,
// so the same code runs on Vercel, in tests and in the offline eval.

import { BIBLE_FILES } from "./bible-data";

/** One answer never exceeds this: a small model's context is small, and noise costs accuracy. */
export const BIBLE_MAX_CHARS = 14_000;
const SEARCH_LIMIT = 6;
const ROUTE_LIMIT = 40;
const EXCERPT_CHARS = 240;

export type BibleKind = "guide" | "chapter" | "playbook" | "reference";

export interface BibleEntry {
  id: string;
  kind: BibleKind;
  title: string;
  file: string;
  chars: number;
  triggers: string[];
  body: string;
}

export interface BibleOutcome {
  ok: boolean;
  text: string;
}

// ── parsing ─────────────────────────────────────────────────────────────────
function front(md: string): { meta: Record<string, string>; body: string } {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(md);
  if (!m) return { meta: {}, body: md };
  const meta: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { meta, body: md.slice(m[0].length) };
}

const baseName = (file: string) => file.replace(/^.*\//, "").replace(/\.md$/, "");

function firstHeading(body: string, fallback: string): string {
  const m = /^#\s+(.+)$/m.exec(body);
  return m ? m[1].trim() : fallback;
}

function listOf(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .replace(/^\[|\]$/g, "")
    .split(/\s*,\s*/)
    .map((s) => s.replace(/^["']|["']$/g, "").trim())
    .filter(Boolean);
}

function kindOf(file: string): BibleKind {
  if (file.startsWith("chapters/")) return "chapter";
  if (file.startsWith("playbooks/")) return baseName(file) === "README" ? "guide" : "playbook";
  if (file.startsWith("generated/")) return "reference";
  return "guide";
}

let memo: BibleEntry[] | null = null;

/** Every document the agent may read, with a stable id. Built once. */
export function bibleIndex(files: Readonly<Record<string, string>> = BIBLE_FILES): BibleEntry[] {
  if (files === BIBLE_FILES && memo) return memo;
  const seen = new Set<string>();
  const out: BibleEntry[] = [];
  for (const file of Object.keys(files).sort()) {
    const { meta, body } = front(files[file]);
    const kind = kindOf(file);
    let id = kind === "chapter" || kind === "playbook" ? meta.id || baseName(file) : baseName(file).toLowerCase();
    if (kind === "guide" && file.startsWith("playbooks/")) id = "playbooks-index";
    if (seen.has(id)) id = `${kind}:${baseName(file)}`;
    seen.add(id);
    out.push({
      id,
      kind,
      title: meta.title || firstHeading(body, id),
      file,
      chars: body.length,
      triggers: listOf(meta.triggers),
      body,
    });
  }
  if (files === BIBLE_FILES) memo = out;
  return out;
}

interface Section {
  heading: string;
  level: number;
  text: string;
}

function sectionsOf(body: string): Section[] {
  const out: Section[] = [];
  let cur: Section = { heading: "(start)", level: 0, text: "" };
  for (const line of body.split("\n")) {
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      if (cur.text.trim() || cur.level > 0) out.push(cur);
      cur = { heading: h[2].trim(), level: h[1].length, text: line + "\n" };
    } else cur.text += line + "\n";
  }
  if (cur.text.trim() || cur.level > 0) out.push(cur);
  return out;
}

const cap = (text: string, note: string): string =>
  text.length > BIBLE_MAX_CHARS ? `${text.slice(0, BIBLE_MAX_CHARS).replace(/\n[^\n]*$/, "")}\n[cut: ${note}]` : text;

// ── actions ─────────────────────────────────────────────────────────────────
export function listBible(entries: BibleEntry[] = bibleIndex()): BibleOutcome {
  const row = (e: BibleEntry) =>
    `- ${e.id} (${e.kind}): ${e.title}${e.triggers.length ? ` — for: ${e.triggers.slice(0, 4).join("; ")}` : ""}`;
  const group = (kind: BibleKind, label: string) => {
    const rows = entries.filter((e) => e.kind === kind).map(row);
    return rows.length ? `${label}\n${rows.join("\n")}` : "";
  };
  const text = [
    "The application bible. Read a playbook first when your task matches one, then the chapter it names.",
    group("guide", "Guides"),
    group("playbook", "Playbooks (how to do an accountant's task)"),
    group("chapter", "Chapters (how an area works, what it refuses, when to ask)"),
    group("reference", "Reference (use the table and routes actions for these)"),
    "Actions: search {query}; read {id, section?}; table {name}; routes {contains}.",
  ].filter(Boolean).join("\n\n");
  return { ok: true, text };
}

const STOP = new Set(["the", "a", "an", "of", "to", "in", "is", "it", "and", "or", "for", "on", "do", "does", "how", "what", "can", "i", "we", "my", "with", "this", "that"]);

function tokens(q: string): string[] {
  return [...new Set(q.toLowerCase().split(/[^a-z0-9_]+/).filter((t) => t.length > 1 && !STOP.has(t)))];
}

export function searchBible(query: string, entries: BibleEntry[] = bibleIndex()): BibleOutcome {
  const terms = tokens(query);
  if (!terms.length) return { ok: false, text: "Give search a query of at least one meaningful word." };
  type Hit = { score: number; id: string; heading: string; excerpt: string };
  const hits: Hit[] = [];
  for (const e of entries) {
    if (e.kind === "reference") continue; // tables and routes have their own actions
    const docBoost = terms.filter((t) => `${e.title} ${e.triggers.join(" ")}`.toLowerCase().includes(t)).length * (e.kind === "playbook" ? 4 : 2);
    for (const s of sectionsOf(e.body)) {
      const low = s.text.toLowerCase();
      const head = s.heading.toLowerCase();
      let score = 0;
      let first = -1;
      for (const t of terms) {
        const n = low.split(t).length - 1;
        if (n) {
          score += Math.min(n, 5);
          if (first < 0) first = low.indexOf(t);
        }
        if (head.includes(t)) score += 3;
      }
      if (!score) continue;
      const start = Math.max(0, first - 60);
      hits.push({
        score: score + docBoost,
        id: e.id,
        heading: s.heading,
        excerpt: s.text.slice(start, start + EXCERPT_CHARS).replace(/\s+/g, " ").trim(),
      });
    }
  }
  hits.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const top = hits.slice(0, SEARCH_LIMIT);
  if (!top.length) return { ok: true, text: "Nothing in the bible matches. Say you are not certain, or ask the user." };
  return {
    ok: true,
    text: top.map((h) => `[${h.id} › ${h.heading}] ${h.excerpt}`).join("\n\n") + "\n\nUse read {id, section} for the full text.",
  };
}

export function readBible(id: string, section: string | undefined, entries: BibleEntry[] = bibleIndex()): BibleOutcome {
  const e = entries.find((x) => x.id === id);
  if (!e) {
    return { ok: false, text: `No document with id "${id}". Ids: ${entries.map((x) => x.id).join(", ")}.` };
  }
  const sections = sectionsOf(e.body);
  if (section && section.trim()) {
    const want = section.trim().toLowerCase();
    const found = sections.filter((s) => s.heading.toLowerCase().includes(want));
    if (!found.length) {
      return { ok: false, text: `No section matching "${section}" in ${id}. Sections: ${sections.filter((s) => s.level >= 2 && s.level <= 3).map((s) => s.heading).join(" | ")}.` };
    }
    return { ok: true, text: cap(found.map((s) => s.text).join("\n"), "ask for a narrower section") };
  }
  if (e.kind === "reference") {
    return { ok: false, text: `${id} is reference data that is too large to read whole. Use table {name} for a table's columns or routes {contains} to find routes.` };
  }
  const heads = sections.filter((s) => s.level === 2).map((s) => s.heading).join(" | ");
  return { ok: true, text: cap(e.body, `${e.chars - BIBLE_MAX_CHARS} more characters; ask for one section: ${heads}`) };
}

export function bibleTable(name: string, entries: BibleEntry[] = bibleIndex()): BibleOutcome {
  const schema = entries.find((e) => e.id === "schema");
  if (!schema) return { ok: false, text: "The schema reference is not available." };
  const want = name.trim().toLowerCase();
  if (!want) return { ok: false, text: "Give the table name." };
  const blocks = sectionsOf(schema.body).filter((s) => s.level === 3);
  const exact = blocks.find((s) => s.heading.toLowerCase() === want);
  if (exact) return { ok: true, text: cap(exact.text, "table is long") };
  const near = blocks.filter((s) => s.heading.toLowerCase().includes(want)).map((s) => s.heading).slice(0, 12);
  return { ok: false, text: near.length ? `No table named "${name}". Similar: ${near.join(", ")}.` : `No table named "${name}".` };
}

export function bibleRoutes(contains: string, entries: BibleEntry[] = bibleIndex()): BibleOutcome {
  const routes = entries.find((e) => e.id === "routes");
  if (!routes) return { ok: false, text: "The routes reference is not available." };
  const want = contains.trim().toLowerCase();
  if (want.length < 2) return { ok: false, text: "Give at least two characters of a route path or name." };
  const lines = routes.body.split("\n").filter((l) => l.startsWith("- `") && l.toLowerCase().includes(want));
  if (!lines.length) return { ok: true, text: `No route contains "${contains}".` };
  const shown = lines.slice(0, ROUTE_LIMIT);
  return { ok: true, text: shown.join("\n") + (lines.length > shown.length ? `\n[${lines.length - shown.length} more: narrow the text]` : "") };
}

/** The `bible` tool: one entry point, validated, never throws. */
export function runBibleTool(args: Record<string, unknown>): BibleOutcome {
  const str = (k: string): string => (typeof args[k] === "string" ? (args[k] as string) : "");
  switch (args.action) {
    case "list":
      return listBible();
    case "search":
      return searchBible(str("query"));
    case "read":
      return str("id") ? readBible(str("id"), str("section") || undefined) : { ok: false, text: "read needs an id. Use list to see them." };
    case "table":
      return bibleTable(str("name"));
    case "routes":
      return bibleRoutes(str("contains"));
    default:
      return { ok: false, text: "action must be one of: list, search, read, table, routes." };
  }
}
