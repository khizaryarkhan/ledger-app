// A name must reach the books exactly as the user typed it. Models tidy text: they collapse a
// double space ("zChristopher  Scott"), which then never matches the source file again.
//
// If a proposed name differs from a span of the user's own message only in spacing or letter
// case, the user's span is used instead. A name the user never wrote is left alone.

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The span of `message` that `name` was copied from, spacing and case as the user typed it, or null. */
export function typedSpan(name: string, message: string): string | null {
  const tokens = name.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  const re = new RegExp(tokens.map(escape).join("\\s+"), "gi");
  const hits = message.match(re);
  return hits && hits.length === 1 ? hits[0] : null;
}

/** Fix the name fields of a proposed body against what the user typed. Returns a new body; never mutates. */
export function restoreTypedNames(body: unknown, message: string, fields: readonly string[] = ["name", "displayName"]): unknown {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const out: Record<string, unknown> = { ...(body as Record<string, unknown>) };
  for (const f of fields) {
    const v = out[f];
    if (typeof v !== "string") continue;
    const span = typedSpan(v, message);
    if (span && span !== v) out[f] = span;
  }
  return out;
}
