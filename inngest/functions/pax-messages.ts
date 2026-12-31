/**
 * Saved reports and alerts (lib/pax/messages-server.ts): every hour, for whoever's hour it is where they are. One event per organisation, so
 * a slow one holds nobody up. Trying again is safe: each message is claimed before it is sent.
 */

import { inngest } from "@/lib/inngest";
import { messageOrgs, messagePeople, runMessages } from "@/lib/pax/messages-server";

export const paxMessageScheduler = inngest.createFunction(
  { id: "pax-messages-scheduler", retries: 1, triggers: [{ cron: "10 * * * *" }] },
  async ({ step }) => {
    const orgs = await step.run("whose-hour", () => messageOrgs());
    if (orgs.length) await inngest.send(orgs.map((orgId: string) => ({ name: "pax/messages" as const, data: { orgId } })));
    return { queued: orgs.length };
  },
);

export const paxMessageRun = inngest.createFunction(
  { id: "pax-messages", retries: 1, triggers: [{ event: "pax/messages" }] },
  async ({ event, step }) => {
    const orgId = event.data.orgId as string, people = await step.run("who", () => messagePeople(orgId));
    const done = [];
    for (const userId of people) done.push(await step.run(`person-${userId}`, () => runMessages(orgId, new Date(), undefined, userId)));
    return { people: people.length, sent: done.reduce((n, d) => n + d.reports.sent + d.alerts.sent, 0), failed: done.reduce((n, d) => n + d.reports.failed + d.alerts.failed, 0) };
  },
);
