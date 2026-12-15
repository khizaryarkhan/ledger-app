/**
 * Data points mapping: the database half. Saves an admin's mapping and resolves it onto
 * customers and projects. Pure rules live in ./rules.ts. No QuickBooks calls here (those are
 * in ./qbo.ts) so lib/qbo-sync.ts can import this file without a circular import.
 *
 * Where a mapped value lands: the PROJECT the invoice belongs to, else its CUSTOMER. That is
 * where rep scoping reads (lib/rep-scope.ts), so a rep's login and the Board keep working
 * exactly as before; only who is assigned changes.
 *
 * neon-http has no transactions, so every write is validated first, then done in the fewest
 * statements, and a resolve is safe to run again at any time (it only ever moves towards the
 * mapping).
 */

import { db } from "@/db";
import {
  invoices, customers, projects, reps, regions,
  dataPointMappings, dataPointValueMaps, dataPointSettings,
} from "@/db/schema";
import { and, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import {
  DATA_POINT_KEYS, SOURCE_KINDS, LINE_RULES, APPLY_MODES, normName, invoiceSourceValue, resolveValue,
  rollUp, shouldWrite,
  type DataPointKey, type SourceKind, type LineRule, type ApplyMode, type Target, type SourceTags,
  type EntityInvoice,
} from "./rules";

const UPDATE_CHUNK = 400;
const MAX_VALUES_PER_POINT = 200;
const MAX_LISTED = 25;

export interface MappingRow {
  dataPoint: DataPointKey;
  sourceKind: SourceKind;
  sourceRef: string | null;
  sourceLabel: string | null;
  lineRule: LineRule;
  mode: ApplyMode;
}

export interface ValueRow { dataPoint: DataPointKey; value: string; targetId: string | null; skipped: boolean }

export interface SaveMapping extends MappingRow {
  values: { value: string; targetId: string | null; skipped: boolean }[];
}

export interface Targets { rep: Target[]; region: Target[] }

export async function loadTargets(orgId: string): Promise<Targets> {
  const [r, g] = await Promise.all([
    db.select({ id: reps.id, name: reps.name }).from(reps).where(eq(reps.orgId, orgId)),
    db.select({ id: regions.id, name: regions.name }).from(regions).where(eq(regions.orgId, orgId)),
  ]);
  return { rep: r, region: g };
}

export async function getSettings(orgId: string) {
  const [row] = await db.select().from(dataPointSettings).where(eq(dataPointSettings.orgId, orgId)).limit(1);
  return row ?? null;
}

async function ensureSettings(orgId: string) {
  await db.insert(dataPointSettings).values({ orgId }).onConflictDoNothing();
}

export async function patchSettings(orgId: string, patch: Partial<typeof dataPointSettings.$inferInsert>) {
  await ensureSettings(orgId);
  await db.update(dataPointSettings).set({ ...patch, updatedAt: new Date() }).where(eq(dataPointSettings.orgId, orgId));
}

export async function loadConfig(orgId: string) {
  const [maps, values, targets, settings] = await Promise.all([
    db.select().from(dataPointMappings).where(eq(dataPointMappings.orgId, orgId)),
    db.select().from(dataPointValueMaps).where(eq(dataPointValueMaps.orgId, orgId)),
    loadTargets(orgId),
    getSettings(orgId),
  ]);
  return { mappings: maps, values, targets, settings };
}

/** Validate a whole save request against the organisation's own reps and regions. */
export function validateSave(input: SaveMapping[], targets: Targets): string | null {
  const seen = new Set<string>();
  for (const m of input) {
    if (!DATA_POINT_KEYS.includes(m.dataPoint)) return "Unknown data point.";
    if (seen.has(m.dataPoint)) return `${m.dataPoint} is mapped twice.`;
    seen.add(m.dataPoint);
    if (!SOURCE_KINDS.includes(m.sourceKind)) return "Unknown source.";
    if (m.sourceKind === "qbo_custom_field" && !m.sourceRef) return "A custom field needs its field id.";
    if (!LINE_RULES.includes(m.lineRule)) return "Unknown line rule.";
    if (!APPLY_MODES.includes(m.mode)) return "Unknown mode.";
    if (m.values.length > MAX_VALUES_PER_POINT) return `Too many values for ${m.dataPoint}. That source looks like free text.`;
    const ok = new Set(targets[m.dataPoint].map((t) => t.id));
    for (const v of m.values) {
      // A value with no letters or digits (a lone "-" or "&", or text with none of a-z) has no usable key:
      // saveConfig leaves it out rather than refusing the whole save.
      if (v.value.length > 255) return "A value is too long.";
      if (!v.skipped && v.targetId && !ok.has(v.targetId)) return `A ${m.dataPoint} you chose no longer exists.`;
    }
  }
  return null;
}

/** Replace the organisation's mappings. A data point left out of `input` goes back to manual. */
export async function saveConfig(orgId: string, userId: string, input: SaveMapping[]): Promise<{ error?: string }> {
  const targets = await loadTargets(orgId);
  const error = validateSave(input, targets);
  if (error) return { error };

  // Upsert, never delete-everything-first: a failure part-way must not leave the organisation with no
  // mapping at all. Data points left out of the request go back to manual.
  const kept = input.map((m) => m.dataPoint);
  const dropped = DATA_POINT_KEYS.filter((k) => !kept.includes(k));
  if (dropped.length) {
    await db.delete(dataPointMappings).where(and(eq(dataPointMappings.orgId, orgId), inArray(dataPointMappings.dataPoint, [...dropped])));
    await db.delete(dataPointValueMaps).where(and(eq(dataPointValueMaps.orgId, orgId), inArray(dataPointValueMaps.dataPoint, [...dropped])));
  }

  for (const m of input) {
    const rows: (typeof dataPointValueMaps.$inferInsert)[] = [];
    const byKey = new Map<string, (typeof rows)[number]>();
    for (const v of m.values) {
      const key = normName(v.value);
      if (!key) continue; // nothing usable to match on
      // A value with no target and no skip is "still to match": nothing to save.
      if (!v.skipped && !v.targetId) continue;
      byKey.set(key, {
        orgId, dataPoint: m.dataPoint, sourceValue: v.value.trim(), valueKey: key,
        targetId: v.skipped ? null : v.targetId, skipped: v.skipped,
      });
    }
    rows.push(...byKey.values());

    // Value matches first, then the mapping row that points at them, so a resolve that reads in
    // between never sees a mapping without its matches.
    await db.delete(dataPointValueMaps).where(and(eq(dataPointValueMaps.orgId, orgId), eq(dataPointValueMaps.dataPoint, m.dataPoint)));
    for (let i = 0; i < rows.length; i += UPDATE_CHUNK) {
      await db.insert(dataPointValueMaps).values(rows.slice(i, i + UPDATE_CHUNK));
    }
    const values = {
      sourceKind: m.sourceKind, sourceRef: m.sourceKind === "qbo_custom_field" ? m.sourceRef : null,
      sourceLabel: m.sourceLabel, lineRule: m.lineRule, mode: m.mode, updatedBy: userId, updatedAt: new Date(),
    };
    await db.insert(dataPointMappings).values({ orgId, dataPoint: m.dataPoint, ...values })
      .onConflictDoUpdate({ target: [dataPointMappings.orgId, dataPointMappings.dataPoint], set: values });
  }
  return {};
}

export interface ResolveSummary {
  ran: boolean;
  invoicesRead: number;
  updated: { customers: number; projects: number };
  conflicted: { name: string; kind: "customer" | "project" }[];
  conflictedTotal: number;
  unmapped: Record<DataPointKey, { value: string; count: number }[]>;
}

const EMPTY: ResolveSummary = {
  ran: false, invoicesRead: 0, updated: { customers: 0, projects: 0 },
  conflicted: [], conflictedTotal: 0, unmapped: { rep: [], region: [] },
};

/**
 * Apply the saved mapping to every project and customer that has open QuickBooks invoices
 * with captured tags. Does nothing when the organisation has no mapping.
 */
export async function resolveOrg(orgId: string): Promise<ResolveSummary> {
  // Mappings and their value matches are read together so a save in progress is seen whole or not at all.
  const [mappings, valueRows] = await Promise.all([
    db.select().from(dataPointMappings).where(eq(dataPointMappings.orgId, orgId)),
    db.select().from(dataPointValueMaps).where(eq(dataPointValueMaps.orgId, orgId)),
  ]);
  if (!mappings.length) return EMPTY;

  const [targets, invs, custRows, projRows] = await Promise.all([
    loadTargets(orgId),
    db.select({
      customerId: invoices.customerId, projectId: invoices.projectId,
      invoiceDate: invoices.invoiceDate, sourceTags: invoices.sourceTags,
    }).from(invoices).where(and(
      eq(invoices.orgId, orgId), isNull(invoices.deletedAt), eq(invoices.source, "qbo"),
      isNotNull(invoices.sourceTags),
      ne(invoices.paymentStatus, "Paid"), ne(invoices.collectionStage, "Closed"),
      sql`coalesce(${invoices.txnType}, 'Invoice') <> 'CreditMemo'`,
    )),
    db.select({ id: customers.id, name: customers.name, repId: customers.repId, regionId: customers.regionId })
      .from(customers).where(eq(customers.orgId, orgId)),
    db.select({ id: projects.id, name: projects.name, repId: projects.repId, regionId: projects.regionId })
      .from(projects).where(eq(projects.orgId, orgId)),
  ]);

  const custById = new Map(custRows.map((c) => [c.id, c]));
  const projById = new Map(projRows.map((p) => [p.id, p]));
  const summary: ResolveSummary = {
    ran: true, invoicesRead: invs.length, updated: { customers: 0, projects: 0 },
    conflicted: [], conflictedTotal: 0, unmapped: { rep: [], region: [] },
  };
  const conflictedEntities = new Set<string>();

  for (const m of mappings) {
    const point = m.dataPoint as DataPointKey;
    if (!DATA_POINT_KEYS.includes(point)) continue;
    const saved = new Map<string, { targetId: string | null; skipped: boolean }>();
    for (const v of valueRows) if (v.dataPoint === point) saved.set(v.valueKey, { targetId: v.targetId, skipped: v.skipped });
    const src = { kind: m.sourceKind as SourceKind, ref: m.sourceRef };
    const unmapped = new Map<string, number>();
    const rows: EntityInvoice[] = [];

    for (const i of invs) {
      const { value, mixed } = invoiceSourceValue(i.sourceTags as SourceTags, src, m.lineRule as LineRule);
      let target: string | null = null;
      if (value) {
        const r = resolveValue(value, saved, targets[point]);
        if (r.status === "mapped") target = r.id;
        else if (r.status === "unmapped") unmapped.set(value, (unmapped.get(value) || 0) + 1);
      }
      rows.push({
        entity: i.projectId ? `p:${i.projectId}` : `c:${i.customerId}`,
        target, mixed, date: i.invoiceDate,
      });
    }

    summary.unmapped[point] = [...unmapped].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);

    const field = point === "rep" ? "repId" : "regionId";
    const writes = new Map<string, string[]>(); // "<table>|<winner>" -> ids
    for (const r of rollUp(rows)) {
      const isProject = r.entity.startsWith("p:");
      const id = r.entity.slice(2);
      const row = isProject ? projById.get(id) : custById.get(id);
      if (!row) continue;
      if (r.conflicted) conflictedEntities.add(r.entity);
      if (!shouldWrite(row[field], r.winner, m.mode as ApplyMode)) continue;
      const k = `${isProject ? "p" : "c"}|${r.winner}`;
      const list = writes.get(k);
      if (list) list.push(id); else writes.set(k, [id]);
    }

    for (const [k, ids] of writes) {
      const [table, winner] = k.split("|");
      for (let i = 0; i < ids.length; i += UPDATE_CHUNK) {
        const chunk = ids.slice(i, i + UPDATE_CHUNK);
        if (table === "p") {
          await db.update(projects).set({ [field]: winner }).where(and(eq(projects.orgId, orgId), inArray(projects.id, chunk)));
        } else {
          await db.update(customers).set({ [field]: winner }).where(and(eq(customers.orgId, orgId), inArray(customers.id, chunk)));
        }
      }
      summary.updated[table === "p" ? "projects" : "customers"] += ids.length;
    }
  }

  summary.conflictedTotal = conflictedEntities.size;
  for (const e of conflictedEntities) {
    if (summary.conflicted.length >= MAX_LISTED) break;
    const id = e.slice(2);
    const isProject = e.startsWith("p:");
    const name = (isProject ? projById.get(id)?.name : custById.get(id)?.name) ?? "Unknown";
    summary.conflicted.push({ name, kind: isProject ? "project" : "customer" });
  }

  await patchSettings(orgId, { lastResolvedAt: new Date(), lastSummary: summary as unknown as object });
  return summary;
}

/** A run that has not reported progress for this long is treated as dead, so it can be restarted. */
const STALE_RUN_MS = 15 * 60 * 1000;

/** Running, and recently alive. Every finished page touches `updatedAt`, so a live run keeps this fresh. */
export function isBackfillRunning(s: { backfillStatus: string; updatedAt: Date | null } | null): boolean {
  if (!s || s.backfillStatus !== "running") return false;
  return !!s.updatedAt && Date.now() - new Date(s.updatedAt).getTime() < STALE_RUN_MS;
}

/**
 * Called after a sync. Never throws: a mapping problem must not fail the sync that triggered it.
 * Skipped until the one-time read of open invoices has finished: until then only the invoices a sync
 * happened to touch carry values, and a winner picked from that handful could overwrite a rep.
 */
export async function resolveOrgQuietly(orgId: string): Promise<void> {
  try {
    const settings = await getSettings(orgId);
    if (settings?.backfillStatus !== "done") return;
    await resolveOrg(orgId);
  } catch (e) {
    console.error(`data points resolve failed [${orgId}]:`, e);
  }
}
