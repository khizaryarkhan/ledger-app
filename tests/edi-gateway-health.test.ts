import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  ALERT_REPEAT_HOURS, BACKUP_MAX_AGE_HOURS, CERT_DAYS_MIN, DISK_FREE_MIN_PCT, GATEWAY_SILENT_MINUTES, STATUS_STALE_MINUTES,
  alertSourceId, assessGateway, parseGatewayStatus, type GatewayFacts,
} from "@/lib/edi/gateway-health";

const NOW = new Date("2026-12-10T12:00:00Z");
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
const healthy: GatewayFacts = {
  lastUsedAt: ago(1), statusAt: ago(2), stuckFiles: 0,
  status: { diskFreePct: 60, certDaysLeft: 80, backupAgeHours: 6 },
};
const codes = (f: GatewayFacts) => assessGateway(f, NOW).map((p) => p.code);

describe("gateway health rules", () => {
  it("a healthy gateway has no problems", () => {
    expect(assessGateway(healthy, NOW)).toEqual([]);
  });

  it("a gateway that has gone quiet is reported, judged from the last call and not from anything it said", () => {
    expect(codes({ ...healthy, lastUsedAt: ago(GATEWAY_SILENT_MINUTES - 1) })).toEqual([]);
    expect(codes({ ...healthy, lastUsedAt: ago(GATEWAY_SILENT_MINUTES + 5) })).toContain("silent");
  });

  it("a credential that has never been used is a gateway still being set up, not a silent one", () => {
    expect(codes({ ...healthy, lastUsedAt: null, status: null, statusAt: null })).toEqual([]);
  });

  it("flags a full disk, an expiring or unchecked certificate, and a stale backup", () => {
    expect(codes({ ...healthy, status: { ...healthy.status!, diskFreePct: DISK_FREE_MIN_PCT - 1 } })).toEqual(["disk_low"]);
    expect(codes({ ...healthy, status: { ...healthy.status!, certDaysLeft: CERT_DAYS_MIN - 1 } })).toEqual(["cert_expiring"]);
    expect(codes({ ...healthy, status: { ...healthy.status!, certDaysLeft: -1 } })).toEqual(["cert_expiring"]);
    expect(codes({ ...healthy, status: { ...healthy.status!, certDaysLeft: null } })).toEqual(["cert_unchecked"]);
    expect(codes({ ...healthy, status: { ...healthy.status!, backupAgeHours: BACKUP_MAX_AGE_HOURS + 1 } })).toEqual(["backup_stale"]);
    // A backup that has never run is a problem too, not a pass.
    expect(codes({ ...healthy, status: { ...healthy.status!, backupAgeHours: null } })).toEqual(["backup_stale"]);
  });

  it("a status report that is old says nothing about the disk or certificate", () => {
    const old: GatewayFacts = { ...healthy, statusAt: ago(STATUS_STALE_MINUTES + 10), status: { diskFreePct: 1, certDaysLeft: 1, backupAgeHours: 500 } };
    expect(codes(old)).toEqual([]);
  });

  it("files the gateway gave up on are reported with a count", () => {
    const p = assessGateway({ ...healthy, stuckFiles: 3 }, NOW);
    expect(p.map((x) => x.code)).toEqual(["files_stuck"]);
    expect(p[0].message).toContain("3 outbound files are");
    expect(assessGateway({ ...healthy, stuckFiles: 1 }, NOW)[0].message).toContain("1 outbound file is");
  });
});

describe("status reports are untrusted input", () => {
  it("accepts plain bounded numbers and rounds them", () => {
    expect(parseGatewayStatus({ diskFreePct: 42.46, certDaysLeft: 61.9, backupAgeHours: 3.333 })).toEqual({ diskFreePct: 42.5, certDaysLeft: 61, backupAgeHours: 3.3 });
    expect(parseGatewayStatus({ diskFreePct: 10 })).toEqual({ diskFreePct: 10, certDaysLeft: null, backupAgeHours: null });
  });
  it("refuses anything else", () => {
    for (const bad of [null, "x", [], {}, { diskFreePct: "50" }, { diskFreePct: -1 }, { diskFreePct: 101 }, { diskFreePct: NaN },
      { diskFreePct: 50, certDaysLeft: "soon" }, { diskFreePct: 50, certDaysLeft: 99999 }, { diskFreePct: 50, backupAgeHours: -2 }]) {
      expect(parseGatewayStatus(bad), JSON.stringify(bad)).toBeNull();
    }
  });
});

describe("alert identity (one alert per problem per window)", () => {
  const p = assessGateway({ ...healthy, lastUsedAt: ago(40) }, NOW);
  it("is a valid uuid and stable inside a window", () => {
    const id = alertSourceId("g1", p, NOW);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(alertSourceId("g1", p, new Date(NOW.getTime() + 60_000))).toBe(id);
  });
  it("changes when the window passes, the gateway differs, or the set of problems differs", () => {
    const id = alertSourceId("g1", p, NOW);
    expect(alertSourceId("g1", p, new Date(NOW.getTime() + ALERT_REPEAT_HOURS * 3_600_000))).not.toBe(id);
    expect(alertSourceId("g2", p, NOW)).not.toBe(id);
    expect(alertSourceId("g1", [...p, { code: "disk_low", message: "x" }], NOW)).not.toBe(id);
  });
});

describe("watchdog wiring (source guards)", () => {
  const read = (f: string) => readFileSync(f, "utf8");
  it("the job is registered where Inngest serves functions, so it actually runs", () => {
    expect(read("inngest/index.ts")).toContain("ediGatewayWatchdog");
    expect(read("app/api/inngest/route.ts")).toContain("ediGatewayWatchdog,");
  });
  it("an alert goes only to the gateway's own organisation's admins", () => {
    const src = read("lib/edi/gateway-watch-server.ts");
    expect(src).toContain("eq(userOrganisations.orgId, orgId)");
    expect(src).toContain('inArray(userOrganisations.role, ["company_admin", "super_admin"])');
    expect(src).toContain("notify(g.orgId");
  });
});
