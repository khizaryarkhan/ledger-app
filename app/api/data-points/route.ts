import { z } from "zod";
import { db } from "@/db";
import { qboTokens } from "@/db/schema";
import { eq } from "drizzle-orm";
import { requireOrg, ok, bad } from "@/lib/api";
import { inngest } from "@/lib/inngest";
import { loadConfig, saveConfig, getSettings, resolveOrg, isBackfillRunning } from "@/lib/data-points/server";
import { markBackfillStarted, markBackfillFailed } from "@/lib/data-points/qbo";
import { DATA_POINT_KEYS, SOURCE_KINDS, LINE_RULES, APPLY_MODES } from "@/lib/data-points/rules";

// The mapping screen polls backfill progress. Next 14 caches the database driver's own fetch() inside a
// GET handler, which would freeze the progress at its first answer (see the EDI gateway notes).
export const fetchCache = "force-no-store";
export const revalidate = 0;
export const maxDuration = 120;

const ADMIN_ROLES = new Set(["company_admin", "super_admin"]);

const Body = z.object({
  mappings: z.array(z.object({
    dataPoint: z.enum(DATA_POINT_KEYS as [string, ...string[]]),
    sourceKind: z.enum(SOURCE_KINDS as [string, ...string[]]),
    sourceRef: z.string().max(64).nullable().optional(),
    sourceLabel: z.string().max(255).nullable().optional(),
    lineRule: z.enum(LINE_RULES as [string, ...string[]]),
    mode: z.enum(APPLY_MODES as [string, ...string[]]),
    values: z.array(z.object({
      value: z.string().min(1).max(255),
      targetId: z.string().uuid().nullable(),
      skipped: z.boolean(),
    })).max(200),
  })).max(DATA_POINT_KEYS.length),
});

export async function GET() {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  if (!ADMIN_ROLES.has(role ?? "")) return bad("Only an administrator can change data points.", 403);

  const [config, token] = await Promise.all([
    loadConfig(orgId!),
    db.select({ id: qboTokens.id }).from(qboTokens).where(eq(qboTokens.orgId, orgId!)).limit(1),
  ]);
  return ok({
    connected: token.length > 0,
    mappings: config.mappings,
    values: config.values,
    targets: config.targets,
    settings: config.settings,
  });
}

export async function PUT(req: Request) {
  const { error, session, orgId, role } = await requireOrg();
  if (error) return error;
  if (!ADMIN_ROLES.has(role ?? "")) return bad("Only an administrator can change data points.", 403);

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return bad("That mapping is not valid.", 400);
  const userId = (session!.user as any).id as string;

  const saved = await saveConfig(orgId!, userId, parsed.data.mappings.map((m) => ({
    dataPoint: m.dataPoint as any, sourceKind: m.sourceKind as any,
    sourceRef: m.sourceRef ?? null, sourceLabel: m.sourceLabel ?? null,
    lineRule: m.lineRule as any, mode: m.mode as any,
    values: m.values.map((v) => ({ value: String(v.value), targetId: v.targetId ?? null, skipped: !!v.skipped })),
  })));
  if (saved.error) return bad(saved.error, 400);
  if (!parsed.data.mappings.length) return ok({ saved: true, backfill: "none", summary: null });

  // Invoices synced before this feature carry no source values, so the first save re-reads them from
  // QuickBooks in the background. Once that has finished, a save just resolves straight away.
  const settings = await getSettings(orgId!);
  const status = settings?.backfillStatus ?? "idle";
  // A run that stopped reporting is treated as dead and restarted below, so it can never stay stuck.
  if (isBackfillRunning(settings)) return ok({ saved: true, backfill: "running", summary: null });
  if (status !== "done") {
    await markBackfillStarted(orgId!);
    try {
      await inngest.send({ name: "data-points/backfill", data: { orgId } });
    } catch (e: any) {
      await markBackfillFailed(orgId!, e?.message || "Could not start the background job");
      return bad("Your mapping was saved, but reading invoices from QuickBooks could not be started. Try again.", 502);
    }
    return ok({ saved: true, backfill: "started", summary: null });
  }
  const summary = await resolveOrg(orgId!);
  return ok({ saved: true, backfill: "done", summary });
}
