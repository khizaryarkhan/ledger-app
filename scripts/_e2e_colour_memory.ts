/**
 * Dev-database check of colour memory: a swatch reading finds the nearest colour already dyed, bulk results come from the batches, another
 * customer is named to an admin only, and another organisation sees nothing.
 *   npx tsx scripts/_e2e_colour_memory.ts          check and clean up
 *   npx tsx scripts/_e2e_colour_memory.ts keep     leave the records, to look at the screens
 *   npx tsx scripts/_e2e_colour_memory.ts clean    remove them
 */
import { loadEnvConfig } from "@next/env"; loadEnvConfig(process.cwd(), true);
let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => "", (e: any) => String(e?.message ?? e));
const NAME = "E2E Memory";

async function main() {
  if (!/ep-ancient-math/.test(process.env.DATABASE_URL ?? "")) throw new Error("Dev database only");
  const { db } = await import("../db"), S = await import("../db/schema");
  const { and, eq, inArray, like, ne } = await import("drizzle-orm");
  const X = await import("../lib/dyeing/samples-server"), L = await import("../lib/dyeing/lab-dips-server"), H = await import("../lib/dyeing/shades-server"), M = await import("../lib/dyeing/colour-memory-server");
  const [org] = await db.select({ id: S.organisations.id }).from(S.organisations).where(like(S.organisations.name, "QA%")), orgId = org.id;
  const [other] = await db.select({ id: S.organisations.id }).from(S.organisations).where(ne(S.organisations.id, orgId)).limit(1);

  async function clean() {
    const people = (await db.select({ id: S.parties.id }).from(S.parties).where(and(eq(S.parties.orgId, orgId), like(S.parties.name, `${NAME}%`)))).map(p => p.id);
    if (people.length) {
      const lots = (await db.select({ id: S.inventoryLots.id }).from(S.inventoryLots).where(inArray(S.inventoryLots.ownerPartyId, people))).map(l => l.id);
      await db.delete(S.processBatches).where(and(eq(S.processBatches.orgId, orgId), inArray(S.processBatches.ownerPartyId, people)));
      if (lots.length) await db.delete(S.inventoryLots).where(inArray(S.inventoryLots.id, lots));
      await db.delete(S.dyeSamples).where(inArray(S.dyeSamples.partyId, people));
      await db.delete(S.colourApprovals).where(inArray(S.colourApprovals.partyId, people));
      await db.delete(S.formulas).where(and(eq(S.formulas.orgId, orgId), inArray(S.formulas.partyId, people)));
      await db.delete(S.dyeLots).where(inArray(S.dyeLots.partyId, people));
      await db.delete(S.shades).where(inArray(S.shades.partyId, people));
      await db.delete(S.parties).where(inArray(S.parties.id, people));
    }
    await db.delete(S.workCentres).where(and(eq(S.workCentres.orgId, orgId), like(S.workCentres.name, `${NAME}%`)));
    await db.delete(S.apItems).where(and(eq(S.apItems.orgId, orgId), like(S.apItems.name, `${NAME}%`)));
  }
  const mode = process.argv[2];
  await clean();
  if (mode === "clean") { console.log("clean"); process.exit(0); }
  try {
    const party = async (n: string) => (await db.insert(S.parties).values({ orgId, partyType: "customer", name: `${NAME} ${n}` } as any).returning({ id: S.parties.id }))[0].id;
    const item = async (n: string, fibres: object[] | null) => (await db.insert(S.apItems).values({ orgId, source: "native", name: `${NAME} ${n}`, customerMaterial: !!fibres, productType: "RawMaterial", baseUom: "kg", status: "Active", materialSpec: fibres && { type: "fabric", structure: "Single Jersey", fibres, yarns: [] } } as any).returning({ id: S.apItems.id }))[0].id;
    const [mine, theirs] = [await party("Knitwear"), await party("Rival Mills")];
    const cotton = await item("Jersey cotton", [{ fibre: "Cotton", pct: 100 }]), rib = await item("Rib cotton elastane", [{ fibre: "Cotton", pct: 95 }, { fibre: "Elastane", pct: 5 }]), pes = await item("Interlock polyester", [{ fibre: "Polyester", pct: 100 }]);
    const red = await item("Red 195", null), blue = await item("Blue 19", null);
    const shade = async (partyId: string, name: string, colour: string, depth: string, more = {}) => (await H.createShade(orgId, { partyId, name, colour, depth, confirmSimilar: true, ...more }, null)).shade!.id;
    const curve = (level: number, tilt: number) => Array.from({ length: 35 }, (_, i) => (level + i * tilt).toFixed(3)).join(",");
    const std = (n: string, r: string) => `[STANDARD_DATA 0]\nSTD_NAME=${n}\nSTD_REFLINTERVAL=10,\nSTD_REFLLOW=360,\nSTD_R=${r}\n`, bat = (n: string, r: string) => `[BATCH_DATA 0]\nSTD_NAME=x\nBAT_NAME=${n}\nBAT_REFLINTERVAL=10,\nBAT_REFLLOW=360,\nBAT_R=${r}\n`;
    const sample = async (partyId: string, itemId: string, shadeId: string) => { const s = await X.createSample(orgId, { grams: 10, partyId, receivedDate: "2026-12-01", shadeId, itemId } as any, null); await X.testSample(orgId, s.id, { testDate: "2026-12-02", gsm: 180, itemId } as any, null); return s.id; };
    const approve = async (partyId: string, itemId: string, shadeId: string, pct: number, reading: [string, string] | null, rounds = 1) => {
      const id = await sample(partyId, itemId, shadeId); let dip = "";
      for (let i = 1; i <= rounds; i++) {
        dip = (await L.addDip(orgId, id, { grams: 10, ratio: 20, newRound: i > 1, sentDate: "2026-12-03", swatchPlace: "Drawer 4", lines: [{ itemId: blue, basis: "pct_weight", amount: pct, stockPct: 1 }, { itemId: red, basis: "pct_weight", amount: 0.4, stockPct: 1 }] }, null)).id;
        if (i < rounds) await L.answerDip(orgId, dip, { decision: "Rejected", decidedOn: "2026-12-05", reason: "light" }, null);
      }
      if (reading) await L.saveDipReading(orgId, dip, { text: std("Swatch", reading[0]) + bat("Dip", reading[1]), standard: 0, sample: 1 });
      await L.answerDip(orgId, dip, { decision: "Approved", decidedOn: "2026-12-06" }, null);
      return (await db.select({ f: S.labDips.formulaId }).from(S.labDips).where(eq(S.labDips.id, dip)))[0].f!;
    };
    const wanted = curve(8, 0.2);
    const navy = await shade(theirs, "Harbour Navy", "navy", "dark"), far = await shade(theirs, "Sky", "blue", "light"), poly = await shade(theirs, "Poly Navy", "navy", "dark", { matchAgainst: "pantone", pantoneCode: "19-4024" });
    const fNavy = await approve(theirs, rib, navy, 3.1, [wanted, curve(8.2, 0.2)], 3);
    await approve(theirs, cotton, far, 0.2, [curve(50, 0.4), curve(50, 0.4)]);
    await approve(theirs, pes, poly, 2.5, [wanted, wanted]);

    // Bulk: two batches of the navy, one of them dyed again; and an old formula that never had a lab dip.
    const [wc] = await db.insert(S.workCentres).values({ orgId, name: `${NAME} Winch`, loadUom: "kg" } as any).returning({ id: S.workCentres.id });
    const run = async (shadeId: string, itemId: string, formulaId: string, n: number, more: object = {}) => {
      const [dl] = await db.insert(S.dyeLots).values({ orgId, partyId: theirs, shadeId, dyeLotNo: `EM${n}`, noKey: `em${n}` } as any).returning({ id: S.dyeLots.id });
      const [lot] = await db.insert(S.inventoryLots).values({ orgId, itemId, lotNo: `EM-${Date.now()}-${n}`, ownerPartyId: theirs, receivedDate: "2026-12-10", origQty: "100", remainingQty: "100", unitCost: "0", sourceType: "receipt" } as any).returning({ id: S.inventoryLots.id });
      const [b] = await db.insert(S.processBatches).values({ orgId, workCentreId: wc.id, dyeLotId: dl.id, plannedQty: "100", status: "Done", ownerPartyId: theirs, formulaId, actualInQty: "100", actualOutQty: "95", endedAt: new Date("2026-12-12T10:00:00Z"), ...more } as any).returning({ id: S.processBatches.id });
      await db.insert(S.processBatchLots).values({ orgId, batchId: b.id, lotId: lot.id, qty: "100" } as any);
      return b.id;
    };
    const b1 = await run(navy, rib, fNavy, 1);
    await run(navy, rib, fNavy, 2, { additions: [{ itemId: blue, itemName: "Blue", qty: 0.2, baseUom: "kg" }] });
    await db.insert(S.processBatches).values({ orgId, workCentreId: wc.id, plannedQty: "95", status: "Planned", ownerPartyId: theirs, formulaId: fNavy, rerunOfId: b1, rerunReason: "off_target" } as any);
    const teal = await shade(theirs, "Old Teal", "turquoise", "medium");
    const [old] = await db.insert(S.formulas).values({ orgId, code: `EM-${Date.now()}`, name: "Old teal", partyId: theirs, status: "Approved" } as any).returning({ id: S.formulas.id });
    await run(teal, cotton, old.id, 3);

    // The new sample
    const midnight = await shade(mine, "Midnight", "navy", "dark", { matchAgainst: "pantone", pantoneCode: "19-4024" }), id = await sample(mine, cotton, midnight);
    const blind = await M.memoryForSample(orgId, id, false);
    check("before a reading: same colour in words is not offered over a measured one, the number is a guide on polyester", !blind.wanted.read && blind.matches.some(m => m.shade === "Harbour Navy" && m.kind === "family") && blind.matches.some(m => m.shade === "Poly Navy" && m.kind === "guide"), blind.matches.map(m => `${m.shade}:${m.kind}`).join());
    check("a file with no reading is refused", /Choose the reading/.test(await refused(X.saveSwatchReading(orgId, id, { text: "x", reading: 0 }))));
    check("another organisation cannot save one", /not open/.test(await refused(X.saveSwatchReading(other.id, id, { text: std("S", wanted), reading: 0 }))));
    await X.saveSwatchReading(orgId, id, { text: std("Buyer swatch", wanted), reading: 0 });
    const Q = await import("../lib/dyeing/colour-files-server"), sent = std("Buyer swatch", wanted);
    await X.saveSwatchReading(orgId, id, { text: sent + "MILL_LOT=77\r\n\u0000", reading: 0, fileName: "buyer.qtx" });
    const f1 = await Q.colourFile(orgId, "sample", id);
    check("the whole file is kept as it came, with its name", f1?.name === "buyer.qtx" && f1.content === sent + "MILL_LOT=77\r\n" && (await X.sampleDetail(orgId, id)).colourFile === "buyer.qtx");
    await X.saveSwatchReading(orgId, id, { text: sent, reading: 0, fileName: "second.qtx" });
    check("a new file takes its place", (await Q.colourFile(orgId, "sample", id))?.name === "second.qtx" && (await Q.fileNames(orgId, "sample", [id])).size === 1);
    check("another organisation cannot have it", (await Q.colourFile(other.id, "sample", id)) === null);
    await X.saveSwatchReading(orgId, id, { remove: true });
    check("removing the reading removes the file", (await Q.colourFile(orgId, "sample", id)) === null);
    check("a wrong file can be taken away", (await X.sampleDetail(orgId, id)).swatchReading === null);
    await X.saveSwatchReading(orgId, id, { text: std("Buyer swatch", wanted), reading: 0 });
    const d = await X.sampleDetail(orgId, id);
    check("the curve comes with one sample, never with the list", (await X.sampleDetail(orgId, id)).swatchReading?.r?.length === 43 && (await X.listSamples(orgId)).find(x => x.id === id)?.swatchReading?.name === "Buyer swatch" && (await X.listSamples(orgId)).every(x => !x.swatchReading?.r));
    const got = await M.memoryForSample(orgId, id, false), top = got.matches[0];
    check("the nearest reading comes first, on cotton with elastane", top?.shade === "Harbour Navy" && top.kind === "reading" && top.fit === "alike" && top.de! < 1 && top.readFrom === "dip", `${top?.de} ${top?.words}`);
    check("the polyester that reads the same stays a guide", got.matches.find(m => m.shade === "Poly Navy")?.kind === "guide");
    check("a far colour is not offered", !got.matches.some(m => m.shade === "Sky"));
    check("its formula and lab rounds are told", top.lines.length === 2 && top.lines[0].amount === 3.1 && top.dip?.round === 3 && top.dip.swatchPlace === "Drawer 4");
    check("bulk: 1 of 2 right, why, and dye added at the bath", top.bulk?.batches === 2 && top.bulk.right === 1 && top.bulk.causes.join() === "Result off target" && top.bulk.topped === 1 && top.bulk.qty === 190 && top.bulk.uom === "kg", JSON.stringify(top.bulk));
    check("another customer is named to an admin only", got.matches.every(m => m.customer === null) && (await M.memoryForSample(orgId, id, true)).matches[0].customer === `${NAME} Rival Mills`);
    check("another organisation sees nothing", /not found/.test(await refused(M.memoryForSample(other.id, id, true))));
    const q = { fabric: null, standard: null, number: null, colour: null, depth: null, L: null, a: null, b: null, viewing: null };
    check("a formula with no lab dip is remembered from bulk", (await M.searchMemory(orgId, { ...q, fabric: cotton, colour: "turquoise", depth: "medium" }, true)).matches.some(m => m.formulaId === old.id && !m.dip && m.bulk?.right === 1));
    check("a number typed with its letters is found", (await M.searchMemory(orgId, { ...q, number: "Pantone 19-4024 TCX" }, true)).matches.some(m => m.shade === "Poly Navy" && m.kind === "number"));
    check("an empty question is refused", /Give a colour reading/.test(await refused(M.searchMemory(orgId, q, true))));
    check("so is a reading that is not one", /not a valid/.test(await refused(M.searchMemory(orgId, { ...q, L: "abc", a: "1", b: "1" }, true))));
    // Formulas and samples that changed afterwards
    const bad = await shade(theirs, "Bad Olive", "green", "dark"), [fBad] = await db.insert(S.formulas).values({ orgId, code: `EMB-${Date.now()}`, name: "Bad olive", partyId: theirs, status: "Approved" } as any).returning({ id: S.formulas.id });
    const failedRun = await run(bad, cotton, fBad.id, 4);
    await db.insert(S.loadChecks).values({ orgId, batchId: failedRun, name: "Shade", result: "Fail" } as any);
    const olive = (await M.searchMemory(orgId, { ...q, fabric: cotton, colour: "green", depth: "dark" }, true)).matches[0];
    check("a formula that never came right is marked, not praised", olive.doubtful && olive.bulk?.right === 0 && olive.bulk.judged === 1);
    const [src] = await db.select({ s: S.labDips.sampleId }).from(S.labDips).where(eq(S.labDips.formulaId, fNavy));
    await db.update(S.dyeSamples).set({ shadeId: far, itemId: pes }).where(eq(S.dyeSamples.id, src.s));
    const still = (await M.memoryForSample(orgId, id, false)).matches[0];
    check("an approval stays with the shade and fabric that were approved", still.shade === "Harbour Navy" && still.fabric.endsWith("Rib cotton elastane"));
    const [ap] = await db.select().from(S.colourApprovals).where(eq(S.colourApprovals.shadeId, navy));
    await db.insert(S.colourApprovalFabrics).values({ orgId, approvalId: ap.id, shadeId: navy, itemId: cotton } as any);
    const covered = (await M.memoryForSample(orgId, id, false)).matches.filter(m => m.shade === "Harbour Navy");
    check("a covered fabric is remembered with its lab dip, and offered once", covered.length === 1 && covered[0].fit === "same" && covered[0].dip?.round === 3);
    await db.delete(S.colourApprovalFabrics).where(and(eq(S.colourApprovalFabrics.approvalId, ap.id), eq(S.colourApprovalFabrics.itemId, cotton)));
    await L.withdrawApproval(orgId, ap.id, { reason: "Rival changed it", today: "2026-12-30" });
    const gone = (await M.memoryForSample(orgId, id, false)).matches.find(m => m.shade === "Harbour Navy")!;
    check("a withdrawn colour says so, without the other customer's words", gone.doubtful && gone.dip?.withdrawn === "ask an admin why");

    const start = await L.addDip(orgId, id, { grams: 10, ratio: 20, startId: top.formulaId, lines: [{ itemId: blue, basis: "pct_weight", amount: 3 }] }, null);
    check("a lab dip can start from it, and says so", (await L.dipsOf(orgId, eq(S.labDips.id, start.id)))[0].recipe.startName === top.formula);
    if (mode === "keep") await L.removeDip(orgId, start.id);
  } finally { if (mode !== "keep") await clean(); }
  console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
