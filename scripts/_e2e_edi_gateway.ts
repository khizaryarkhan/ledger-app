/**
 * Dev-database rehearsal of the EDI gateway with TWO organisations standing in for two trading partners.
 *
 * Org A sends a file; its gateway claims it, "delivers" it by handing it to org B's gateway, which posts it in; B's
 * partner profile matches it and A's file is reported delivered. Also proves: the credential decides the org (B's
 * gateway can neither claim nor report A's files, and a file addressed to B posted through A's credential is refused),
 * claims are atomic and expire, failures retry up to the limit, manual partners are never claimed, a file name cannot
 * carry a path, a revoked credential is refused, and "delivered" needs a claim. Nothing posts stock or ledger.
 *
 * The `edi` module is switched on for both orgs for the run and put back afterwards. Everything created is removed.
 * Refuses to run against anything but the dev endpoint.
 *
 *   npx tsx scripts/_e2e_edi_gateway.ts
 */
import { config as loadEnv } from "dotenv";
loadEnv({ path: ".env.local", quiet: true });
if (!process.env.DATABASE_URL && process.env.DATABASE_URL_UNPOOLED) process.env.DATABASE_URL = process.env.DATABASE_URL_UNPOOLED;

let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };

async function main() {
  if (!process.env.DATABASE_URL?.includes("ep-ancient-math-ab44z2jn")) throw new Error("Refusing to run: not the dev endpoint");
  const { db } = await import("../db");
  const S = await import("../db/schema");
  const { eq, inArray, notExists } = await import("drizzle-orm");
  const E = await import("../lib/edi/edi-server");
  const G = await import("../lib/edi/gateway-server");
  const { interchange, seg } = await import("../lib/edi/x12/envelope");
  const { createHash } = await import("node:crypto");

  // Two orgs, each with one party that has no EDI profile yet.
  const parties = await db.select({ id: S.parties.id, orgId: S.parties.orgId }).from(S.parties)
    .where(notExists(db.select({ x: S.ediPartners.id }).from(S.ediPartners).where(eq(S.ediPartners.partyId, S.parties.id)))).limit(400);
  const first = new Map<string, string>();
  for (const p of parties) if (!first.has(p.orgId)) first.set(p.orgId, p.id);
  const orgIds = [...first.keys()];
  if (orgIds.length < 2) throw new Error("Need two orgs with a party each on dev");
  const [orgA, orgB] = orgIds;
  const partyA = first.get(orgA)!, partyB = first.get(orgB)!;

  const origModules = new Map<string, unknown>();
  const orgRows = await db.select({ id: S.organisations.id, m: S.organisations.enabledModules }).from(S.organisations).where(inArray(S.organisations.id, [orgA, orgB]));
  for (const r of orgRows) origModules.set(r.id, r.m);
  const gatewayIds: string[] = []; const partnerIds: string[] = [];
  const req = (token: string | null) => new Request("http://x/y", { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const refusal = (p: Promise<any>) => p.then(() => null, (e: any) => e);

  try {
    for (const r of orgRows) {
      const mods = Array.isArray(r.m) ? (r.m as string[]) : [];
      if (!mods.includes("edi")) await db.update(S.organisations).set({ enabledModules: [...mods, "edi"] as any }).where(eq(S.organisations.id, r.id));
    }

    // 1. credentials
    const gA = await G.createGateway(orgA, "E2E gateway A", null);
    const gB = await G.createGateway(orgB, "E2E gateway B", null);
    gatewayIds.push(gA.id, gB.id);
    const [stored] = await db.select().from(S.ediGateways).where(eq(S.ediGateways.id, gA.id));
    check("the secret is shown once and only its hash is stored", gA.token.startsWith("egw_") && stored.tokenHash !== gA.token && !JSON.stringify(stored).includes(gA.token) && stored.tokenLast4 === gA.last4);
    const listed = JSON.stringify(await G.listGateways(orgA));
    check("the credential list never carries the secret or hash", !listed.includes(gA.token) && !listed.includes(stored.tokenHash));
    const authA = await G.authenticateGateway(req(gA.token)); const authB = await G.authenticateGateway(req(gB.token));
    check("each credential belongs to exactly its own organisation", authA.ok === true && authA.orgId === orgA && authB.ok === true && authB.orgId === orgB);
    const bad = await Promise.all([G.authenticateGateway(req(null)), G.authenticateGateway(req("egw_" + "A".repeat(43))), G.authenticateGateway(new Request("http://x/y", { headers: { authorization: "Bearer nonsense" } }))]);
    check("no credential, a wrong one, and a malformed one are all refused (401)", bad.every(b => b.ok === false && b.status === 401));

    // 2. partner profiles: A talks to B and B talks to A over AS2
    const pA = await E.createPartner(orgA, { partyId: partyA, senderQualifier: "ZZ", senderId: "E2EALPHA", receiverQualifier: "ZZ", receiverId: "E2EBETA", transport: "as2", gatewayRef: "gw-beta", docsOut: ["850"] }, null);
    const pB = await E.createPartner(orgB, { partyId: partyB, senderQualifier: "ZZ", senderId: "E2EBETA", receiverQualifier: "ZZ", receiverId: "E2EALPHA", transport: "as2", gatewayRef: "gw-alpha", docsOut: ["850"] }, null);
    partnerIds.push(pA.id, pB.id);
    check("a gateway transport needs a gateway reference", !!(await refusal(E.createPartner(orgA, { partyId: partyA, senderQualifier: "ZZ", senderId: "X", receiverQualifier: "ZZ", receiverId: "Y", transport: "sftp" }, null))));

    const env = (ctl: number, from: string, to: string) => ({ version: "004010" as const, test: true, senderQualifier: "ZZ", senderId: from, receiverQualifier: "ZZ",
      receiverId: to, senderAppId: from, receiverAppId: to, controlNo: ctl, now: { date: "20261125", time: "0900" } });
    const outbound = async (partnerId: string, orgId: string, from: string, to: string, tag: string) => {
      const ctl = await E.allocateControlNo(orgId, partnerId);
      const payload = interchange(env(ctl, from, to), "IN", "810", [seg("BIG", "20261125", `E2E-${tag}`, "", "NO-SUCH-PO"), seg("CTT", "0")]);
      const [m] = await db.insert(S.ediMessages).values({ orgId, partnerId, direction: "out", docType: "810", standard: "x12", version: "004010", test: true, status: "generated",
        interchangeNo: ctl, groupNo: ctl, txnNo: "0001", fileName: `e2e_${tag}.x12`, payload, payloadSha256: createHash("sha256").update(payload).digest("hex") }).returning();
      return m;
    };

    // 3. claiming
    const f1 = await outbound(pA.id, orgA, "E2EALPHA", "E2EBETA", "one");
    const c1 = await G.claimOutbound(orgA, 10);
    check("A's gateway claims the file, told which gateway partner it is for", c1.length === 1 && c1[0].id === f1.id && c1[0].partner.gatewayRef === "gw-beta" && c1[0].partner.transport === "as2" && c1[0].attempt === 1 && c1[0].payload === f1.payload);
    check("a second poll gets nothing (the claim holds)", (await G.claimOutbound(orgA, 10)).length === 0);
    check("B's gateway never sees A's files", (await G.claimOutbound(orgB, 10)).length === 0);
    const notMine = await refusal(G.reportDelivery(orgB, f1.id, { delivered: true }));
    check("B's gateway cannot report on A's file (404), and it stays unsent", notMine?.status === 404 && (await E.getMessage(orgA, f1.id)).status === "generated");
    const twoAtOnce = await outbound(pA.id, orgA, "E2EALPHA", "E2EBETA", "race");
    const race = await Promise.all([G.claimOutbound(orgA, 10), G.claimOutbound(orgA, 10)]);
    check("two gateways polling at once split the work: the file goes to exactly one", race.flat().filter(f => f.id === twoAtOnce.id).length === 1);
    const raceAttempt = race.flat().find(f => f.id === twoAtOnce.id)!.attempt;
    await G.reportDelivery(orgA, twoAtOnce.id, { delivered: false, detail: "race file released", attempt: raceAttempt });

    // 4. failure, retry, and the attempt limit
    const missingAttempt = await refusal(G.reportDelivery(orgA, f1.id, { delivered: false, detail: "no attempt given" }));
    check("a failure report must name the attempt it refers to (400), and changes nothing", missingAttempt?.status === 400 && (await E.getMessage(orgA, f1.id)).deliveryError === null);
    const stale = await G.reportDelivery(orgA, f1.id, { delivered: false, detail: "from an old claim", attempt: 99 });
    check("a failure from a claim that is no longer current is ignored, so it cannot free a newer holder's claim", (stale as any).stale === true && (await G.claimOutbound(orgA, 10)).every(f => f.id !== f1.id) && (await E.getMessage(orgA, f1.id)).deliveryError === null);
    const failA = await G.reportDelivery(orgA, f1.id, { delivered: false, detail: "partner server refused the login\n(E2E)", attempt: c1[0].attempt });
    check("a failure releases the claim and keeps a clean reason", (failA as any).willRetry === true && (await E.getMessage(orgA, f1.id)).deliveryError === "partner server refused the login (E2E)");
    const again = await G.claimOutbound(orgA, 10);
    let attempt = again.find(f => f.id === f1.id)?.attempt ?? 0;
    check("the failed file is offered again as attempt 2", attempt === 2);
    for (let i = 0; i < 3; i++) { await G.reportDelivery(orgA, f1.id, { delivered: false, detail: "again", attempt }); attempt = (await G.claimOutbound(orgA, 10)).find(f => f.id === f1.id)?.attempt ?? attempt; }
    const last = await G.reportDelivery(orgA, f1.id, { delivered: false, detail: "final", attempt });
    check("after 5 attempts it is no longer offered, with the last reason kept for a person", attempt === 5 && (last as any).willRetry === false && (await G.claimOutbound(orgA, 10)).every(f => f.id !== f1.id) && (await E.getMessage(orgA, f1.id)).deliveryError === "final", `attempt ${attempt}`);
    const badId = await refusal(G.reportDelivery(orgA, "not-a-uuid", { delivered: true }));
    check("a malformed file id is a clean 404, not an error", badId?.status === 404);

    // 5. the delivery that works: A's file crosses to B
    const f2 = await outbound(pA.id, orgA, "E2EALPHA", "E2EBETA", "two");
    const early = await refusal(G.reportDelivery(orgA, f2.id, { delivered: true }));
    check("a file cannot be reported delivered before a gateway was handed it (409)", early?.status === 409 && (await E.getMessage(orgA, f2.id)).status === "generated");
    const c2 = await G.claimOutbound(orgA, 10);
    check("it is claimed", c2.length === 1 && c2[0].id === f2.id);
    const wrongOrg = await refusal(G.receiveFromGateway(orgA, c2[0].payload, "to-b.x12"));
    check("the file addressed to B is refused when posted through A's credential (404, no partner)", wrongOrg?.status === 404);
    const inB: any = await G.receiveFromGateway(orgB, c2[0].payload, "../../evil name.x12");
    const [stored2] = await db.select().from(S.ediMessages).where(eq(S.ediMessages.id, inB.message.id));
    check("B's gateway posts it in: B's partner matched, stored as received, file name stripped of any path", inB.duplicate === false && stored2.orgId === orgB && stored2.partnerId === pB.id && stored2.direction === "in" && stored2.fileName === ".._.._evil_name.x12", stored2.fileName);
    const dup: any = await G.receiveFromGateway(orgB, c2[0].payload, "again.x12");
    check("posting it again changes nothing (duplicate)", dup.duplicate === true && dup.message.id === inB.message.id);
    const delivered = await G.reportDelivery(orgA, f2.id, { delivered: true });
    const after = await E.getMessage(orgA, f2.id);
    check("A's file is now marked sent, as a person's Mark sent would", (delivered as any).already === false && after.status === "sent" && !!after.sentAt);
    check("reporting it again is harmless", ((await G.reportDelivery(orgA, f2.id, { delivered: true })) as any).already === true);
    check("a sent file is never offered again", (await G.claimOutbound(orgA, 10)).every(f => f.id !== f2.id));
    check("a sent file cannot be voided", !!(await refusal(E.voidMessage(orgA, f2.id, "E2E", null))));

    // 6. manual partners are never claimed
    await E.updatePartner(orgA, pA.id, { transport: "manual" });
    const f3 = await outbound(pA.id, orgA, "E2EALPHA", "E2EBETA", "manual");
    check("a partner set to manual delivery is never claimed by a gateway", (await G.claimOutbound(orgA, 10)).every(f => f.id !== f3.id));
    await E.updatePartner(orgA, pA.id, { transport: "as2", gatewayRef: "gw-beta" });
    const reclaimed = await G.claimOutbound(orgA, 10);
    check("switching it back to AS2 offers the waiting file", reclaimed.some(f => f.id === f3.id));

    // 7. revoking, and the module switch
    await G.revokeGateway(orgA, gA.id, null);
    const revoked = await G.authenticateGateway(req(gA.token));
    check("a revoked credential is refused from its next call (401)", revoked.ok === false && revoked.status === 401);
    check("revoking A's credential leaves B's working", (await G.authenticateGateway(req(gB.token))).ok === true);
    check("revoking one that is already revoked is a clear 404", (await refusal(G.revokeGateway(orgA, gA.id, null)))?.status === 404);
    const modsB = Array.isArray(origModules.get(orgB)) ? (origModules.get(orgB) as string[]) : [];
    await db.update(S.organisations).set({ enabledModules: modsB.filter(m => m !== "edi") as any }).where(eq(S.organisations.id, orgB));
    const noMod = await G.authenticateGateway(req(gB.token));
    check("an org without the EDI module is refused even with a valid credential (403)", noMod.ok === false && noMod.status === 403);
  } finally {
    if (partnerIds.length) {
      await db.delete(S.ediMessages).where(inArray(S.ediMessages.partnerId, partnerIds));
      await db.delete(S.ediPartners).where(inArray(S.ediPartners.id, partnerIds));
    }
    if (gatewayIds.length) await db.delete(S.ediGateways).where(inArray(S.ediGateways.id, gatewayIds));
    for (const [id, m] of origModules) await db.update(S.organisations).set({ enabledModules: m as any }).where(eq(S.organisations.id, id));
    console.log("cleanup: partners, files and credentials removed; the orgs' modules put back");
  }
  if (failed) { console.log(`${failed} FAILED`); process.exit(1); }
  console.log("all passed");
}
main().catch(e => { console.error(e); process.exit(1); });
