/**
 * EDI gateway watchdog: every five minutes, look at every live gateway credential and alert the organisation's admins
 * when the gateway has gone quiet, its disk or certificate is in trouble, its backup has stopped, or files are stuck.
 * Rules: lib/edi/gateway-health.ts. Alerts repeat at most every six hours (lib/edi/gateway-watch-server.ts).
 */

import { inngest } from "@/lib/inngest";
import { runGatewayWatchdog } from "@/lib/edi/gateway-watch-server";

export const ediGatewayWatchdog = inngest.createFunction(
  { id: "edi-gateway-watchdog", retries: 1, triggers: [{ cron: "*/5 * * * *" }] },
  async ({ step }) => step.run("check-gateways", () => runGatewayWatchdog()),
);
