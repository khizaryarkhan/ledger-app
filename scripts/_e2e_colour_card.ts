/**
 * Dev-database check of the colour card (0202): lights, extra dark, fluorescent, the file's reading and the photo's address are kept as they
 * should be, a number already on the list is asked about, and a correction keeps the name and number. Cleans up.
 *   npx tsx scripts/_e2e_colour_card.ts
 */
import { loadEnvConfig } from "@next/env"; loadEnvConfig(process.cwd(), true);
let failed = 0;
const check = (name: string, pass: boolean, detail = "") => { console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? "  - " + detail : ""}`); if (!pass) failed++; };
const refused = async (p: Promise<unknown>) => p.then(() => "", (e: any) => String(e?.message ?? e));
const NAME = "E2E Colour Card";
async function main() {
  if (!/ep-ancient-math/.test(process.env.DATABASE_URL ?? "")) throw new Error("Dev database only");
  const { db } = await import("../db"), S = await import("../db/schema"), { and, eq, inArray, like, ne } = await import("drizzle-orm");
  const H = await import("../lib/dyeing/shades-server"), X = await import("../lib/dyeing/samples-server"), M = await import("../lib/dyeing/colour-memory-server");
  const [org] = await db.select().from(S.organisations).where(like(S.organisations.name, "QA%")), [other] = await db.select().from(S.organisations).where(ne(S.organisations.id, org.id)).limit(1), orgId = org.id;
  const clean = async () => {
    const people = (await db.select({ id: S.parties.id }).from(S.parties).where(and(eq(S.parties.orgId, orgId), like(S.parties.name, `${NAME}%`)))).map(p => p.id);
    if (people.length) { await db.delete(S.dyeSamples).where(inArray(S.dyeSamples.partyId, people)); await db.delete(S.shades).where(inArray(S.shades.partyId, people)); await db.delete(S.parties).where(inArray(S.parties.id, people)); }
    await db.delete(S.apItems).where(and(eq(S.apItems.orgId, orgId), like(S.apItems.name, `${NAME}%`)));
  };
  await clean();
  try {
    const party = async (n: string) => (await db.insert(S.parties).values({ orgId, partyType: "customer", name: `${NAME} ${n}` } as any).returning({ id: S.parties.id }))[0].id;
    const [mine, theirs] = [await party("A"), await party("B")];
    const curve = Array(35).fill(2.0).join(","), qtx = { text: `[STANDARD_DATA 0]\nSTD_NAME=JET\nSTD_REFLPOINTS=35,\nSTD_REFLINTERVAL=10,\nSTD_REFLLOW=360,\nSTD_VIEWING=LAV\nSTD_R=${curve},\n`, reading: 0 };
    const jet = { partyId: mine, name: "Jet", colour: "black", depth: "extra dark", matchAgainst: "pantone", pantoneCode: "19-0303", lightSource: "D65", lightSource2: "TL84" };
    const a = (await H.createShade(orgId, { ...jet, qtx }, null)).shade!;
    const row = (await H.listShades(orgId, mine))[0] as any;
    check("lights, depth and the file's reading are kept", row.depth === "extra dark" && row.lightSource2 === "TL84" && row.readingName === "JET" && row.fluorescent === false);
    check("the curve and the photo's address never leave the server", !("reading" in row) && !("photoUrl" in row) && !("reading" in a) && !("photoUrl" in a));
    const again = await H.createShade(orgId, { ...jet, name: "Something Else", pantoneSuffix: "TCX" }, null);
    check("the same number is asked about", again.shade === null && again.same?.join() === "Jet");
    check("another customer may use that number freely", !!(await H.createShade(orgId, { ...jet, partyId: theirs }, null)).shade);
    check("and it is saved when confirmed", !!(await H.createShade(orgId, { ...jet, name: "Something Else", confirmSimilar: true }, null)).shade);
    const fixed = await H.updateShade(orgId, a.id, { pantoneSuffix: "TCX", fluorescent: true, lightSource2: "", name: "Hacked", pantoneCode: "11-1111" }) as any;
    check("missing letters can be added; name, number and reading stay", fixed.pantoneSuffix === "TCX" && fixed.fluorescent && fixed.lightSource2 === null && fixed.name === "Jet" && fixed.pantoneCode === "19-0303" && fixed.readingName === "JET");
    check("a second light alone is refused", /first light/.test(await refused(H.updateShade(orgId, a.id, { lightSource: "", lightSource2: "A" }))));
    check("a bad file changes nothing", (await refused(H.updateShade(orgId, a.id, { depth: "light", qtx: { text: "no", reading: 0 } }))) !== "" && ((await H.listShades(orgId, mine)) as any[]).find(x => x.id === a.id).depth === "extra dark");
    check("another organisation is refused", (await refused(H.updateShade(other.id, a.id, { depth: "light" }))) !== "" && (await H.shadePhoto(other.id, a.id)) === null);
    check("only a photo in our own store, under this colour, is recorded", (await refused(H.saveShadePhoto(orgId, a.id, { blobUrl: "https://evil.example/x.png", contentType: "image/png" }))) !== "");
    const s = await X.createSample(orgId, { grams: 10, partyId: mine, receivedDate: "2027-01-01", kind: "dip", shadeId: a.id }, null), d = await X.sampleDetail(orgId, s.id);
    check("a sample of it takes its light", d.light1 === "D65" && d.shadePhoto === false && /fluorescent/.test(d.colourRef ?? ""));
    check("Colour memory reads the swatch from the colour card", (await M.memoryForSample(orgId, s.id, true)).wanted.read);
  } finally { await clean(); }
  console.log(failed ? `\n${failed} FAILED` : "\nall passed"); process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
