/**
 * Data points mapping: the QuickBooks half. Reads what the company's invoices actually carry
 * (so the admin can pick a source and see real values), and re-reads open invoices once to
 * capture their Class / Location / custom-field values, because the sync copy held until now
 * stored invoice headers only.
 *
 * Kept apart from ./server.ts so lib/qbo-sync.ts can import server.ts without a cycle.
 */

import { db } from "@/db";
import { invoices } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { getValidToken, qboApiGet, fetchClassNames } from "@/lib/qbo-sync";
import { getSettings, loadTargets, patchSettings, resolveOrg } from "./server";
import {
  extractQboTags, fieldKey, suggestField, MAX_LIST_VALUES,
  type DiscoveredField, type DataPointKey,
} from "./rules";

const SAMPLE_SIZE = 1000;
const PAGE_SIZE = 500;
const VALUES_SHOWN = 60;
const WRITE_BATCH = 25;

export interface DiscoverResult {
  sampleSize: number;
  fields: DiscoveredField[];
  /** The field key whose values look most like this company's reps / regions, if any. */
  suggested: Record<DataPointKey, string | null>;
  /** How many classes the company has. Lets the screen explain a Class that never shows on invoices. */
  classesInCompany: number;
}

async function queryInvoices(accessToken: string, realmId: string, sqlText: string): Promise<any[]> {
  const data = await qboApiGet(accessToken, realmId, `query?query=${encodeURIComponent(sqlText)}`);
  return data?.QueryResponse?.Invoice || [];
}

interface Tally { label: string; level: "line" | "invoice"; kind: DiscoveredField["kind"]; ref: string | null; counts: Map<string, number>; invoices: number }

function bump(t: Tally, value: string) {
  t.counts.set(value, (t.counts.get(value) || 0) + 1);
}

/** Look at the company's most recent invoices and report, per field, which values it holds and how often. */
export async function discoverQbo(orgId: string): Promise<DiscoverResult> {
  const token = await getValidToken(orgId);
  if (!token) throw new Error("QuickBooks is not connected.");
  const [sample, classNames] = await Promise.all([
    queryInvoices(
      token.accessToken, token.realmId,
      `select * from Invoice ORDERBY TxnDate DESC STARTPOSITION 1 MAXRESULTS ${SAMPLE_SIZE}`,
    ),
    fetchClassNames(token.accessToken, token.realmId),
  ]);

  const tallies = new Map<string, Tally>();
  const get = (key: string, make: () => Tally) => {
    let t = tallies.get(key);
    if (!t) { t = make(); tallies.set(key, t); }
    return t;
  };

  for (const qi of sample) {
    const tags = extractQboTags(qi, classNames);
    if (tags.class?.length) {
      const t = get("qbo_class", () => ({ label: "Class", level: "line", kind: "qbo_class", ref: null, counts: new Map(), invoices: 0 }));
      t.invoices += 1;
      for (const v of new Set(tags.class.map((l) => l.v))) bump(t, v);
    }
    if (tags.location) {
      const t = get("qbo_location", () => ({ label: "Location", level: "invoice", kind: "qbo_location", ref: null, counts: new Map(), invoices: 0 }));
      t.invoices += 1;
      bump(t, tags.location);
    }
    for (const f of qi?.CustomField || []) {
      const id = String(f?.DefinitionId ?? "").trim();
      const val = typeof f?.StringValue === "string" ? f.StringValue.trim() : "";
      if (!id || !val) continue;
      const key = fieldKey("qbo_custom_field", id);
      const label = `Custom field: ${String(f?.Name || id).trim()}`;
      const t = get(key, () => ({ label, level: "invoice", kind: "qbo_custom_field", ref: id, counts: new Map(), invoices: 0 }));
      t.invoices += 1;
      bump(t, val);
    }
  }

  const fields: DiscoveredField[] = [...tallies].map(([key, t]) => ({
    key, kind: t.kind, ref: t.ref, label: t.label, level: t.level,
    invoices: t.invoices, distinct: t.counts.size,
    values: [...t.counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count).slice(0, VALUES_SHOWN),
  }));

  const targets = await loadTargets(orgId);
  return {
    sampleSize: sample.length,
    fields,
    suggested: { rep: suggestField(fields, targets.rep), region: suggestField(fields, targets.region) },
    classesInCompany: classNames.size,
  };
}

/**
 * Re-read one page of open invoices and store their source values. Returns done=true on the last page.
 * The cursor lives in data_point_settings, so a retried step never repeats a page it finished.
 */
export async function backfillPage(orgId: string): Promise<{ done: boolean; read: number }> {
  const token = await getValidToken(orgId);
  if (!token) throw new Error("QuickBooks is not connected.");
  const settings = await getSettings(orgId);
  const cursor = settings?.backfillCursor ?? 0;

  const [page, classNames] = await Promise.all([
    queryInvoices(
      token.accessToken, token.realmId,
      `select * from Invoice where Balance > '0' ORDERBY Id STARTPOSITION ${cursor + 1} MAXRESULTS ${PAGE_SIZE}`,
    ),
    fetchClassNames(token.accessToken, token.realmId),
  ]);

  for (let i = 0; i < page.length; i += WRITE_BATCH) {
    await Promise.all(page.slice(i, i + WRITE_BATCH).map((qi: any) =>
      db.update(invoices).set({ sourceTags: extractQboTags(qi, classNames) })
        .where(and(eq(invoices.orgId, orgId), eq(invoices.qboId, String(qi.Id)))),
    ));
  }

  const done = page.length < PAGE_SIZE;
  await patchSettings(orgId, {
    backfillCursor: cursor + page.length,
    backfillDone: (settings?.backfillDone ?? 0) + page.length,
    ...(done ? { backfillStatus: "done", backfillError: null } : {}),
  });
  return { done, read: page.length };
}

/** Reset progress and mark a backfill as running. The caller then sends the Inngest event. */
export async function markBackfillStarted(orgId: string): Promise<void> {
  await patchSettings(orgId, { backfillStatus: "running", backfillCursor: 0, backfillDone: 0, backfillError: null });
}

export async function markBackfillFailed(orgId: string, message: string): Promise<void> {
  await patchSettings(orgId, { backfillStatus: "error", backfillError: message.slice(0, 500) });
}

/** Everything after the pages are in: resolve the mapping onto customers and projects. */
export async function finishBackfill(orgId: string) {
  return resolveOrg(orgId);
}

export { MAX_LIST_VALUES };
