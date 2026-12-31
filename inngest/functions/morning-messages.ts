/**
 * Morning messages: every hour, whoever's morning it is where they are gets the dates at risk (lib/dyeing/late-server.ts). One event per
 * organisation, so a slow one holds nobody up. Trying again is safe: each message is claimed before it is sent.
 */

import { inngest } from "@/lib/inngest";
import { morningOrgs, runMorningMessages } from "@/lib/dyeing/late-server";

export const morningMessageScheduler = inngest.createFunction(
  { id: "dyeing-morning-scheduler", retries: 1, triggers: [{ cron: "5 * * * *" }] },
  async ({ step }) => {
    const orgs = await step.run("whose-morning", () => morningOrgs());
    if (orgs.length) await inngest.send(orgs.map((orgId: string) => ({ name: "dyeing/morning-messages" as const, data: { orgId } })));
    return { queued: orgs.length };
  },
);

export const morningMessageRun = inngest.createFunction(
  { id: "dyeing-morning-messages", retries: 1, triggers: [{ event: "dyeing/morning-messages" }] },
  async ({ event, step }) => step.run("send-due", () => runMorningMessages(new Date(), undefined, event.data.orgId)),
);
