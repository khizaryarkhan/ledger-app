// One PAX Console message: stored, sent to the USER'S OWN model, and answered.
//
// The reply streams as newline-delimited JSON, one event per line:
//   {type:"conversation", id}            the conversation this belongs to
//   {type:"tool", name, args}            the model is looking something up
//   {type:"tool_done", name, ok, summary}
//   {type:"text", text}                  the answer
//   {type:"done"} | {type:"error", message}
//
// Everything the model reads, it reads as the signed-in user (lib/pax/context.ts),
// and it can change nothing itself: a change is a stored proposal that runs only
// when the user presses Apply (app/api/pax-console/actions/[id]).
//
// What is stored is the conversation's WORDS: the user's messages, the model's
// answers and which lookups it made. Tool results (the data itself) are never
// stored and never replayed — they were read under the access the user had at
// that moment, and the model reads again under today's.

import { NextRequest } from "next/server";
import { z } from "zod";
import { and, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { db } from "@/db";
import { accounts, organisations, paxConversations, paxMessages, paxPendingActions } from "@/db/schema";
import { bad, requireOrg } from "@/lib/api";
import { logEvent } from "@/lib/audit";
import { today } from "@/lib/format";
import { rateLimit } from "@/lib/rate-limit";
import { runAgent, textOnlyHistory, type ChatMessage } from "@/lib/pax/agent";
import { describeProviderError, makeClient } from "@/lib/pax/client";
import { paxToolContext } from "@/lib/pax/context";
import { isAiCall, sameOrigin, userIdOf } from "@/lib/pax/http";
import { acquire } from "@/lib/pax/inflight";
import { orgDailyCap } from "@/lib/pax/default-model";
import { getEffectiveModel } from "@/lib/pax/keys";
import { buildSystemPrompt } from "@/lib/pax/prompt";
import { restoreTypedNames } from "@/lib/pax/exact-names";
import { duplicateRefusal, pendingDuplicate, proposalKey } from "@/lib/pax/duplicates";
import { collectIds, nameMap } from "@/lib/pax/names";
import { canPropose, isQboAdminRole, policyRefusal, PROPOSAL_TTL_MS, providerRefusal } from "@/lib/pax/policy";
import { aiWritesEnabled, hasConsented, loadOrgPolicy } from "@/lib/pax/policy-server";
import type { PaxToolEnv } from "@/lib/pax/tools";
import { auditMeta, summariseTrace, type StepTrace } from "@/lib/pax/trace";
import { hasModule } from "@/lib/modules";
import { REPORT_REQUEST, type ReportRequest } from "@/lib/pax/dyeing/catalog";
import type { Report } from "@/lib/pax/dyeing/engine";
import { keepTraceable } from "@/lib/pax/dyeing/figures";
import type { Outcome } from "@/lib/pax/dyeing/changes";
import { isPreparedRoute } from "@/lib/pax/dyeing/changes";
import { readOffer } from "@/lib/pax/dyeing/message-tool";
import { ONLY_MEMBERS } from "@/lib/pax/messages";
import { liveCaller, myAlerts } from "@/lib/pax/messages-server";
import { askAgents, missingParts, type AgentAnswer } from "@/lib/pax/dyeing/orchestrate";
import { plausibleToday } from "@/lib/pax/saved-reports";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A model may take several steps, each reading from the app.
export const maxDuration = 120;

const HISTORY_LIMIT = 60;
const MAX_CONVERSATIONS = 200;
const MAX_MESSAGES = 400;
const MAX_PENDING = 10;
const Body = z.object({
  conversationId: z.string().uuid().optional(),
  /** The viewer's own day and clock, believed only within a day of ours. */
  today: z.string().max(10).optional(), tz: z.number().int().min(-840).max(840).optional(),
  message: z.string().trim().min(1, "Type a message first.").max(4000, "That message is too long."),
});

const titleOf = (m: string): string => m.replace(/\s+/g, " ").slice(0, 60);
const countOf = (rows: { n: number }[]): number => Number(rows[0]?.n ?? 0);

export async function POST(req: NextRequest) {
  const { error, orgId, role, session } = await requireOrg();
  if (error) return error;
  if (isAiCall(session)) return bad("PAX Console cannot be driven by an AI connection.", 403);
  if (!sameOrigin(req)) return bad("Cross-origin request refused", 403);
  const userId = userIdOf(session);

  const limited = await rateLimit(`pax-chat:${userId}`, 30, 300);
  if (!limited.ok) return bad("You are sending messages quickly. Wait a moment and try again.", 429);

  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return bad(parsed.error.issues[0]?.message ?? "Check the message and try again.");
  const { message } = parsed.data;
  const day = parsed.data.today && plausibleToday(parsed.data.today) ? parsed.data.today : today(), tz = parsed.data.tz ?? 0;

  // The user's own model if they saved one, otherwise the platform's built-in model.
  const picked = await getEffectiveModel(userId);
  if (!picked) return bad("No AI model is available. Ask an admin to turn on the built-in model, or open Your model and add your own key.", 400);
  const { model, source } = picked;

  // The organisation's rules are enforced here, not only in the settings screen: a model
  // saved before an admin tightened them must stop working, and consent is checked every time.
  // They bind the built-in model too: an admin who limits providers can switch it off that way.
  const policy = await loadOrgPolicy(orgId!);
  const refusal = providerRefusal(policy, model.provider, !!model.baseUrl);
  if (refusal) {
    return bad(source === "default" ? "Your organisation's admin has not allowed the built-in model. Open Your model and add your own, or ask an admin." : refusal, 403);
  }
  if (!(await hasConsented(userId, orgId!))) return bad("Read and accept the data notice first. Open Your model.", 403);

  // The platform pays for the built-in model, so each organisation gets a daily allowance.
  // A user's own model costs the platform nothing and is not counted.
  if (source === "default") {
    const allowance = await rateLimit(`pax-default:${orgId}`, orgDailyCap(process.env), 86_400);
    if (!allowance.ok) return bad("Your organisation has used today's allowance for the built-in model. Open Your model and add your own to keep going, or try again tomorrow.", 429);
  }
  const mayPropose = canPropose({ policy, aiWritesEnabled: await aiWritesEnabled(orgId!), tier: model.tier });
  const mayReadQbo = isQboAdminRole(role);

  let conversationId = parsed.data.conversationId;
  if (conversationId) {
    const [c] = await db.select({ id: paxConversations.id }).from(paxConversations)
      .where(and(eq(paxConversations.id, conversationId), eq(paxConversations.userId, userId), eq(paxConversations.orgId, orgId!))).limit(1);
    if (!c) return bad("Conversation not found.", 404);
    const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(paxMessages).where(eq(paxMessages.conversationId, conversationId));
    if (Number(n) >= MAX_MESSAGES) return bad("This conversation is full. Start a new chat.", 400);
  } else {
    const owned = await db.select({ n: sql<number>`count(*)::int` }).from(paxConversations)
      .where(and(eq(paxConversations.userId, userId), eq(paxConversations.orgId, orgId!)));
    if (countOf(owned) >= MAX_CONVERSATIONS) return bad("You have a lot of conversations. Delete some old ones first.", 400);
  }

  // From here a slot is held until the answer is finished: two answers racing in
  // one conversation would interleave what is stored.
  const releaseUser = acquire(`user:${userId}`);
  if (!releaseUser) return bad("You already have messages being answered. Wait for them to finish.", 429);

  let convId: string;
  let history: ChatMessage[];
  let system: string;
  let dyeing = false;
  const shown: ReportRequest[] = [], askedOn = new Map<ReportRequest, string>();
  const userMessage: ChatMessage = { role: "user", content: message };
  const base = Date.now();
  let releaseConv: (() => void) | null = null;
  const releaseAll = () => { releaseUser(); releaseConv?.(); };
  try {
    if (conversationId) {
      convId = conversationId;
    } else {
      const [c] = await db.insert(paxConversations).values({ orgId: orgId!, userId, title: titleOf(message) }).returning({ id: paxConversations.id });
      convId = c.id;
    }
    releaseConv = acquire(`conv:${convId}`, 1);
    if (!releaseConv) { releaseUser(); return bad("That conversation is already being answered.", 429); }

    // Newest 60, words only, starting at a user message.
    const rows = await db.select({ message: paxMessages.message, createdAt: paxMessages.createdAt }).from(paxMessages)
      .where(eq(paxMessages.conversationId, convId)).orderBy(desc(paxMessages.createdAt)).limit(HISTORY_LIMIT);
    history = textOnlyHistory(rows.reverse().map((r) => r.message as ChatMessage));
    const firstUser = history.findIndex((m) => m.role === "user");
    history = firstUser === -1 ? [] : history.slice(firstUser);

    // Stored first, so what the user typed is kept even if the model then fails.
    await db.insert(paxMessages).values({ conversationId: convId, role: "user", message: userMessage, createdAt: new Date(base) });

    const [org] = await db.select({
      name: organisations.name, displayName: organisations.displayName, currency: organisations.currency,
      enabledModules: organisations.enabledModules, fiscalYearStartMonth: organisations.fiscalYearStartMonth,
    }).from(organisations).where(eq(organisations.id, orgId!)).limit(1);

    dyeing = hasModule(org?.enabledModules, "customer_stock") && hasModule(org?.enabledModules, "manufacturing");

    // One line per lookup made earlier in this conversation: what was looked up, never what came back.
    const noteRows = await db.select({ message: paxMessages.message }).from(paxMessages)
      .where(and(eq(paxMessages.conversationId, convId), eq(paxMessages.role, "note")))
      .orderBy(desc(paxMessages.createdAt)).limit(6);
    const lookups = noteRows.reverse()
      .flatMap((r) => String((r.message as { content?: unknown })?.content ?? "").split("\n"))
      .filter(Boolean)
      .slice(-30);

    // What was already applied, failed or rejected here. Without it the model cannot know a card it raised
    // earlier was applied, and offers to create the same record again.
    const decidedRows = await db.select({ status: paxPendingActions.status, summary: paxPendingActions.summary, result: paxPendingActions.result })
      .from(paxPendingActions)
      .where(and(eq(paxPendingActions.conversationId, convId), inArray(paxPendingActions.status, ["applied", "failed", "rejected"])))
      .orderBy(desc(paxPendingActions.decidedAt)).limit(40);
    const decided = decidedRows.reverse().map((d) =>
      `${d.status === "applied" ? "Applied" : d.status === "rejected" ? "Rejected" : "Failed"}: ${d.summary.slice(0, 140)}${d.status === "failed" && d.result ? ` (${d.result.slice(0, 100)})` : ""}`);

    // Where the books are kept, judged by the chart (as isSyncedOrg does): a synced chart means the
    // provider is the book of record, and a document posted here would never reach it.
    const [synced] = await db.select({ source: accounts.source }).from(accounts)
      .where(and(eq(accounts.orgId, orgId!), ne(accounts.source, "native"))).limit(1);
    const booksIn = synced?.source === "qbo" ? "quickbooks" : synced?.source === "xero" ? "xero" : synced?.source === "sage" ? "sage" : "native";

    system = buildSystemPrompt({
      booksIn,
      lookups,
      decided,
      userName: (session?.user as { name?: string | null } | undefined)?.name ?? null,
      role: role ?? "user",
      orgName: org?.displayName || org?.name || "this organisation",
      homeCurrency: org?.currency ?? "",
      enabledModules: org?.enabledModules,
      fiscalYearStartMonth: org?.fiscalYearStartMonth ?? null,
      today: today(),
      canWrite: mayPropose,
      hasQbo: mayReadQbo,
      canQboWrite: mayPropose && mayReadQbo && policy.qboWritesEnabled,
      canEmail: mayPropose && policy.emailEnabled,
      builtIn: source === "default",
      dyeing,
    });
    // The reports already on screen, so "group it by machine" has something to change. Requests only: the figures are never kept.
    if (dyeing) for (const r of rows.slice(-40)) { const m = r.message as { role?: string; content?: unknown }, p = m?.role === "report" ? REPORT_REQUEST.safeParse(m.content) : null; if (p?.success) { shown.push(p.data); askedOn.set(p.data, new Date(r.createdAt.getTime() - tz * 60_000).toISOString().slice(0, 10)); } }
  } catch (e) {
    releaseAll();
    throw e;
  }
  const ctx = paxToolContext({ requestUrl: req.url, userId, orgId: orgId! });
  const id = convId;

  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (o: Record<string, unknown>) => { try { controller.enqueue(enc.encode(`${JSON.stringify(o)}\n`)); } catch { /* the reader went away */ } };
      const store = (messages: ChatMessage[]) => db.insert(paxMessages).values(messages.map((m, i) => ({
        conversationId: id, role: m.role, message: m, createdAt: new Date(base + 1 + i),
      })));
      send({ type: "conversation", id });
      let proposedThisTurn = false;
      const agentsBy = Date.now() + 75_000;   // the route is cut off at 120 s
      // A proposal is stored and shown as a card; nothing runs until the user presses Apply.
      const answers: AgentAnswer[] = [], agentTrace: StepTrace[] = [], made: ReportRequest[] = [];
      const env: PaxToolEnv = {
        canPropose: mayPropose,
        canQbo: mayReadQbo,
        canQboWrite: mayPropose && mayReadQbo && policy.qboWritesEnabled,
        refusal: (p) => policyRefusal(p, { policy, isQboAdmin: mayReadQbo }),
        propose: async (proposed) => {
          // A name goes in exactly as the user typed it (a model may collapse a double space).
          const p = /^\/api\/(parties\/(customers|suppliers)|accounting\/(accounts|tax-rates)|inventory\/items|projects)\/?$/.test(proposed.path)
            ? { ...proposed, body: restoreTypedNames(proposed.body, message) }
            : proposed;
          const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(paxPendingActions)
            .where(and(eq(paxPendingActions.conversationId, id), eq(paxPendingActions.status, "pending")));
          if (Number(n) >= MAX_PENDING) return { ok: false, text: `Refused: ${MAX_PENDING} proposals are already waiting. Ask the user to apply or reject them first.` };
          // The same thing twice: one already waiting on a card, or one that now exists. Say which, in words.
          const key = proposalKey(p.method, p.path, p.body);
          if (key) {
            const waiting = await db.select({ method: paxPendingActions.method, path: paxPendingActions.path, body: paxPendingActions.body }).from(paxPendingActions)
              .where(and(eq(paxPendingActions.conversationId, id), eq(paxPendingActions.status, "pending")));
            const dupe = pendingDuplicate(key, waiting.map((w) => proposalKey(w.method, w.path, w.body))) ?? await duplicateRefusal(orgId!, p.method, p.path, p.body);
            if (dupe) return { ok: false, text: `Refused: ${dupe}` };
          }
          const [row] = await db.insert(paxPendingActions).values({
            orgId: orgId!, userId, conversationId: id, method: p.method, path: p.path, query: p.query ?? null,
            body: (p.body ?? null) as never, summary: p.summary, expiresAt: new Date(Date.now() + PROPOSAL_TTL_MS),
          }).returning({ id: paxPendingActions.id });
          await logEvent({
            orgId: orgId!, eventType: "pax_proposal", actorId: userId, actorName: null,
            meta: { id: row.id, method: p.method, path: p.path, kind: p.kind, sends: p.sends, summary: p.summary.slice(0, 200), state: "proposed",
              // A change to the plan or to goods is asked about later: keep the words that led to it.
              ...(dyeing && isPreparedRoute(p.method, p.path) ? { question: message.slice(0, 300) } : {}) },
          }).catch(() => {});
          // Names for the ids in the request, so the card reads "Design Fees" and not "linked record" on arrival (same lookup as a reload).
          const names = await nameMap(orgId!, collectIds([p.path, p.body])).catch(() => ({} as Record<string, string>));
          proposedThisTurn = true;
          send({ type: "proposal", id: row.id, method: p.method, path: p.path, query: p.query ?? null, body: p.body ?? null, summary: p.summary, kind: p.kind, sends: p.sends, names, status: "pending" });
          return { ok: true, text: "Proposed. The user now sees a card with an Apply button. Nothing has changed yet. Tell them what you proposed and ask them to review and apply it; do not say it has been done." };
        },
      };
      try {
        const client = await makeClient({ provider: model.provider, baseUrl: model.baseUrl, apiKey: model.apiKey });
        if (dyeing) {
          const ask = async (agent: string, report: ReportRequest) => {
            const r = await ctx.callApi({ method: "POST", path: "/api/pax-console/dyeing", body: { agent, report, today: day, tz } });
            if (r.ok === false) return { ok: false as const, error: "The report could not be worked out." };
            const data = (() => { try { return JSON.parse(r.text); } catch { return null; } })();
            return r.status === 200 && data?.columns ? { ok: true as const, report: data as Report } : { ok: false as const, error: String(data?.error ?? "The report could not be worked out.") };
          };
          env.askDyeing = async (args) => {
            const out = await askAgents({ client, model: model.model, today: day, deadline: agentsBy, ask, shown, trace: agentTrace, question: message, signal: req.signal, emit: (e) => { if (e.type === "dyeing_report") made.push(e.report.request); send(e); } }, args);
            answers.push(...out.answers);
            return out;
          };
          env.prepareDyeing = async (args) => {
            const r = await ctx.callApi({ method: "POST", path: "/api/pax-console/dyeing/prepare", body: { request: args, today: day, tz } });
            const data = r.ok === false ? null : (() => { try { return JSON.parse(r.text); } catch { return null; } })();
            return data && typeof data.ok === "boolean" ? data as Outcome : { ok: false, error: String(data?.error ?? "The change could not be worked out. Try again.") };
          };
          env.offerMessage = async (args) => {
            // No form that its own button would refuse.
            if (!await liveCaller(orgId!, userId)) return { ok: false, text: `Refused: tell the user this and offer nothing else to set up. ${ONLY_MEMBERS}` };
            const may = args.what === "alert" ? (await myAlerts(orgId!, userId)).alerts.filter((a) => a.may).map((a) => a.kind) : [];
            const got = readOffer(args, shown, askedOn.get(shown[shown.length - 1]) ?? day, may);
            if (got.ok) send({ type: "message_offer", offer: got.offer });
            return { ok: got.ok, text: got.text };
          };
          // Only answers built on the agents' reports are held to their figures.
          env.checkAnswer = (text, material) => (answers.length ? missingParts(answers, keepTraceable(text, `${material}\n${answers.map((a) => a.material).join("\n")}\n${day}`).text) : text);
        }
        const result = await runAgent({ client, model: model.model, system, history: [...history, userMessage], ctx, emit: (e) => send(e), signal: req.signal, env, hideModel: source === "default" });
        // A Save button only for a read-only turn: one that proposed a change is not a report. The definition
        // is checked again by the save route, so this event is an offer, never an authority.
        if (!proposedThisTurn) for (const r of result.reports) send({ type: "report", definition: r.definition, about: r.about });
        // The words and the lookups, not what the lookups returned.
        const words: ChatMessage[] = result.produced.filter((m) => m.role !== "tool");
        // Kept before the answer, where they were shown: the request only, so opening the conversation again reads today's figures under today's access.
        if (made.length) words.splice(Math.max(words.length - 1, 0), 0, ...made.map((r) => ({ role: "report" as never, content: r as never })));
        // Lookup labels ride along as a `note` row after the words; history and the screen ignore that role.
        if (result.notes.length) words.push({ role: "note" as never, content: result.notes.join("\n").slice(0, 1200) });
        await store(words);
        // Numbers only (see lib/pax/trace.ts): this is how a model, prompt or skill gets compared.
        const outcome = /^I (reached my step limit|ran out of time)/.test(result.finalText) ? "limit" : "answered";
        await logEvent({
          orgId: orgId!, eventType: "pax_turn", actorId: userId, actorName: null,
          meta: auditMeta(summariseTrace([...result.trace, ...agentTrace], model.model), { model: model.model, provider: model.provider, source, outcome }),
        }).catch(() => {});
        send({ type: "done" });
      } catch (e) {
        const msg = describeProviderError(e, [model.apiKey]);
        await logEvent({
          orgId: orgId!, eventType: "pax_turn", actorId: userId, actorName: null,
          meta: auditMeta(summariseTrace([], model.model), { model: model.model, provider: model.provider, source, outcome: "error" }),
        }).catch(() => {});
        // Keep the conversation readable and alternating: say what happened where the answer would be.
        await store([{ role: "assistant", content: `I could not answer: ${msg}` }]).catch(() => {});
        send({ type: "error", message: msg });
      } finally {
        await db.update(paxConversations).set({ updatedAt: new Date() }).where(eq(paxConversations.id, id)).catch(() => {});
        releaseAll();
        try { controller.close(); } catch { /* already closed by the client */ }
      }
    },
    cancel() { /* the client left; runAgent notices req.signal and stops */ },
  });

  return new Response(stream, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" } });
}
