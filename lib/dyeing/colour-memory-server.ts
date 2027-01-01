/**
 * Colour memory, database half (the rules are pure, in colour-memory.ts). READ-ONLY.
 *
 * What is remembered is every shade + fabric + formula that worked: lab dips a customer approved, and formulas that dyed bulk without one
 * (a dye house's work from before it kept lab dips here). How each turned out in bulk is worked out from the batches, never stored.
 */

import { db } from "@/db";
import { and, asc, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { apItems, colourApprovals, dyeSamples, formulaLines, formulas, labDips, parties, processBatches, shades } from "@/db/schema";
import { LedgerValidationError } from "@/lib/ledger";
import { matchColours, readsOtherwise, type ColourNumber, type Remembered, type Wanted } from "@/lib/dyeing/colour-memory";
import type { DipReading, Lab, SwatchReading } from "@/lib/dyeing/colour-reading";
import type { MaterialSpec } from "@/lib/dyeing/material-spec";
import { missCause, rftOverall } from "@/lib/dyeing/rft";
import { RERUN_REASONS } from "@/lib/dyeing/loss";
import { rftLoads } from "@/lib/dyeing/rft-server";
import { COLOURS, COLOUR_STANDARDS, DEPTHS, colourRef } from "@/lib/dyeing/shades";

const fail = (m: string): never => { throw new LedgerValidationError(m); };
const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const DIP_LIMIT = 10000, GROUP_LIMIT = 20000;

type Shade = typeof shades.$inferSelect;
const numberOf = (s: Pick<Shade, "pantoneCode" | "matchAgainst" | "colorRef">): ColourNumber | null =>
  s.pantoneCode ? { standard: "pantone", code: s.pantoneCode } : s.matchAgainst && s.colorRef ? { standard: s.matchAgainst, code: s.colorRef } : null;
const fibresOf = (spec: unknown) => (spec as MaterialSpec | null)?.fibres ?? null;

type Bulk = { batches: number; fine: number; qty: number; uom: string | null; last: string };
type Entry = Remembered & {
  shade: string; colourRef: string | null; fabric: string; partyId: string;
  dip: { id: string; round: number; option: string; swatchPlace: string | null; photo: boolean; withdrawn: string | null } | null;
  /** The colour was read off what we dyed, or only off the swatch it was approved against. */
  readFrom: "dip" | "swatch" | null;
  bulk: Bulk | null;
};
const keyOf = (shadeId: string, itemId: string, formulaId: string) => `${shadeId}|${itemId}|${formulaId}`;

/**
 * Finished first-time batches that had a formula, one row per fabric in them, with that fabric's share of what came out. `fine` = not dyed
 * again and never failed a check. The shade comes from the dye lot, else from how the goods were received.
 */
const runs = (orgId: string) => sql`
  select b.id, b.formula_id, coalesce(dl.shade_id, lr.shade_id) as shade_id, l.item_id, b.ended_at, coalesce(wc.load_uom, '') as uom,
    b.actual_out_qty * pl.qty / nullif(sum(pl.qty) over (partition by b.id), 0) as qty,
    not exists (select 1 from load_checks c where c.batch_id = b.id and c.result = 'Fail')
      and not exists (select 1 from process_batches r where r.rerun_of_id = b.id and r.status in ('Planned', 'Running', 'Done')
        and not (r.from_return and exists (select 1 from rework_lines rl where rl.id = r.rework_line_id and rl.fault = 'exporter'))) as fine
  from process_batches b join work_centres wc on wc.id = b.work_centre_id join process_batch_lots pl on pl.batch_id = b.id join inventory_lots l on l.id = pl.lot_id
    left join dye_lots dl on dl.id = b.dye_lot_id left join lot_receiving lr on lr.lot_id = l.id
  where b.org_id = ${orgId} and b.status = 'Done' and b.formula_id is not null and b.actual_out_qty is not null and b.owner_party_id is not null and b.rerun_of_id is null and b.rework_line_id is null`;

async function remembered(orgId: string, exceptSample: string | null): Promise<Entry[]> {
  const [dips, groups, shadeRows] = await Promise.all([
    // The approval says which shade and fabric were approved: its sample may have been reopened and changed since.
    // Only the two figures of a reading are asked for: its curves are long and are not needed to compare.
    db.select({
      id: labDips.id, round: labDips.round, option: labDips.option, swatchPlace: labDips.swatchPlace, photoName: labDips.photoName, on: labDips.decidedOn, formulaId: labDips.formulaId, sampleId: labDips.sampleId,
      dipLab: sql<Lab | null>`${labDips.reading}->'sampleLab'`, dipViewing: sql<string | null>`${labDips.reading}->>'viewing'`,
      swatchLab: sql<Lab | null>`${dyeSamples.reading}->'lab'`, swatchViewing: sql<string | null>`${dyeSamples.reading}->>'viewing'`,
      shadeId: sql<string | null>`coalesce(${colourApprovals.shadeId}, ${dyeSamples.shadeId})`, itemId: sql<string | null>`coalesce(${colourApprovals.itemId}, ${dyeSamples.itemId})`,
      withdrawnOn: colourApprovals.withdrawnOn, withdrawnReason: colourApprovals.withdrawnReason, withdrawnFabrics: colourApprovals.withdrawnFabrics,
      covers: sql<string[] | null>`(select json_agg(f.item_id) from colour_approval_fabrics f where f.approval_id = ${labDips.approvalId})`,
    }).from(labDips).innerJoin(dyeSamples, eq(dyeSamples.id, labDips.sampleId)).leftJoin(colourApprovals, eq(colourApprovals.id, labDips.approvalId))
      .where(and(eq(labDips.orgId, orgId), eq(labDips.decision, "Approved"), isNotNull(labDips.formulaId))).orderBy(desc(labDips.decidedOn), desc(labDips.createdAt)).limit(DIP_LIMIT),
    db.execute(sql`with r as (${runs(orgId)}) select shade_id, item_id, formula_id, count(distinct id)::int as batches, (count(distinct id) filter (where fine))::int as fine, sum(qty)::text as qty,
      case when count(distinct uom) = 1 then min(uom) end as uom, to_char(max(ended_at), 'YYYY-MM-DD') as last from r where shade_id is not null group by 1, 2, 3 order by max(ended_at) desc nulls last limit ${GROUP_LIMIT}`)
      .then(r => r.rows as { shade_id: string; item_id: string; formula_id: string; batches: number; fine: number; qty: string; uom: string | null; last: string | null }[]),
    db.select().from(shades).where(eq(shades.orgId, orgId)),
  ]);
  const itemIds = [...new Set([...dips.flatMap(d => [d.itemId, ...(d.covers ?? []), ...(d.withdrawnFabrics ?? [])]), ...groups.map(g => g.item_id)])].filter(Boolean) as string[];
  const items = new Map(itemIds.length ? (await db.select({ id: apItems.id, name: apItems.name, spec: apItems.materialSpec }).from(apItems).where(and(eq(apItems.orgId, orgId), inArray(apItems.id, itemIds)))).map(i => [i.id, i]) : []);
  const shadeOf = new Map(shadeRows.map(s => [s.id, s]));
  const out = new Map<string, Entry>();
  const blank = (shadeId: string, itemId: string, formulaId: string, on: string): Entry | null => {
    const s = shadeOf.get(shadeId), i = items.get(itemId);
    return s && i ? {
      key: keyOf(shadeId, itemId, formulaId), on, partyId: s.partyId, shadeId, shade: s.name, colour: s.colour, depth: s.depth, number: numberOf(s), colourRef: colourRef(s),
      itemId, fabric: i.name, fibres: fibresOf(i.spec), formulaId, lab: null, viewing: null, readFrom: null, dip: null, bulk: null,
    } : null;
  };
  for (const d of dips) {
    if (d.sampleId === exceptSample || !d.shadeId || !d.itemId) continue;
    // The customer's yes also holds for the rib and collar it covers.
    for (const itemId of new Set([d.itemId, ...(d.covers ?? []), ...(d.withdrawnFabrics ?? [])])) {
      const key = keyOf(d.shadeId, itemId, d.formulaId!);
      let e = out.get(key);
      if (!e) {
        const made = blank(d.shadeId, itemId, d.formulaId!, d.on ?? "");
        if (!made) continue;
        // The newest dip of the same formula stands for the older ones.
        made.dip = { id: d.id, round: d.round, option: d.option, swatchPlace: d.swatchPlace, photo: !!d.photoName, withdrawn: d.withdrawnOn ? d.withdrawnReason ?? "no reason given" : null };
        made.doubtful = !!d.withdrawnOn;
        out.set(key, e = made);
      }
      // Any reading of that formula will do, and one of what was dyed beats one of the swatch.
      if (d.dipLab && e.readFrom !== "dip") Object.assign(e, { lab: d.dipLab, viewing: d.dipViewing, readFrom: "dip" });
      else if (d.swatchLab && !e.readFrom) Object.assign(e, { lab: d.swatchLab, viewing: d.swatchViewing, readFrom: "swatch" });
    }
  }
  for (const g of groups) {
    const key = keyOf(g.shade_id, g.item_id, g.formula_id), e = out.get(key) ?? blank(g.shade_id, g.item_id, g.formula_id, g.last ?? "");
    if (!e) continue;
    e.bulk = { batches: Number(g.batches), fine: Number(g.fine), qty: Number(g.qty ?? 0), uom: g.uom, last: g.last ?? "" };
    if (!e.bulk.fine) e.doubtful = true;   // it was dyed, and never once came out right
    out.set(key, e);
  }
  return [...out.values()];
}

/** What the lab needs to judge a match: its formula, and how it did in bulk. Another customer is named to an admin only. */
async function answer(orgId: string, wanted: Wanted, admin: boolean, exceptSample: string | null) {
  const memory = await remembered(orgId, exceptSample), found = matchColours(wanted, memory);
  const formulaIds = [...new Set(found.map(m => m.entry.formulaId))], partyIds = [...new Set(found.map(m => m.entry.partyId))];
  const ranOf = new Map<string, string[]>();
  if (formulaIds.length) {
    const rows = (await db.execute(sql`with r as (${runs(orgId)}) select distinct id, shade_id, item_id, formula_id from r where formula_id in (${sql.join(formulaIds.map(f => sql`${f}::uuid`), sql`, `)}) and shade_id is not null`)).rows as { id: string; shade_id: string; item_id: string; formula_id: string }[];
    for (const r of rows) { const k = keyOf(r.shade_id, r.item_id, r.formula_id); if (found.some(m => m.entry.key === k)) ranOf.set(k, [...(ranOf.get(k) ?? []), r.id]); }
  }
  const batchIds = [...new Set([...ranOf.values()].flat())];
  const [heads, lines, { loads }, bath, people] = await Promise.all([
    formulaIds.length ? db.select({ id: formulas.id, code: formulas.code, version: formulas.version, status: formulas.status, ratio: formulas.mediumRatio }).from(formulas).where(and(eq(formulas.orgId, orgId), inArray(formulas.id, formulaIds))) : [],
    formulaIds.length ? db.select({ formulaId: formulaLines.formulaId, name: apItems.name, uom: apItems.baseUom, basis: formulaLines.basis, amount: formulaLines.amount, unit: formulaLines.unit }).from(formulaLines)
      .innerJoin(apItems, eq(apItems.id, formulaLines.itemId)).where(and(eq(formulaLines.orgId, orgId), inArray(formulaLines.formulaId, formulaIds))).orderBy(asc(formulaLines.sortOrder)) : [],
    batchIds.length ? rftLoads(orgId, inArray(processBatches.id, batchIds)) : Promise.resolve({ loads: [] as Awaited<ReturnType<typeof rftLoads>>["loads"] }),
    batchIds.length ? db.select({ id: processBatches.id, additions: processBatches.additions }).from(processBatches).where(and(eq(processBatches.orgId, orgId), inArray(processBatches.id, batchIds))) : [],
    partyIds.length ? db.select({ id: parties.id, name: parties.name }).from(parties).where(and(eq(parties.orgId, orgId), inArray(parties.id, partyIds))) : [],
  ]);
  const topped = new Set(bath.filter(b => Array.isArray(b.additions) && b.additions.length).map(b => b.id));
  const matches = found.flatMap(m => {
    const e = m.entry, f = heads.find(h => h.id === e.formulaId), ids = new Set(ranOf.get(e.key) ?? []), ran = loads.filter(l => ids.has(l.id)), all = rftOverall(ran), known = admin || e.partyId === wanted.partyId;
    if (!f) return [];
    const causes = [...new Set(ran.map(missCause).filter(Boolean) as string[])].map(c => RERUN_REASONS[c as keyof typeof RERUN_REASONS] ?? "Failed a check");
    return [{
      key: e.key, kind: m.kind, fit: m.fabric, de: m.de, words: m.words, otherSetup: m.otherSetup, readFrom: e.readFrom, doubtful: !!e.doubtful, otherwise: readsOtherwise(m),
      shade: e.shade, colour: e.colour, depth: e.depth, colourRef: e.colourRef, fabric: e.fabric, on: e.on, customer: known ? people.find(p => p.id === e.partyId)?.name ?? null : null,
      formulaId: e.formulaId, formula: `${f.code} v${f.version}`, retired: f.status === "Retired", ratio: f.ratio == null ? null : Number(f.ratio),
      lines: lines.filter(l => l.formulaId === e.formulaId).map(l => ({ name: l.name, basis: l.basis, amount: Number(l.amount), unit: l.unit ?? l.uom })),
      // A photo, or what somebody wrote about a withdrawal, may name the other customer.
      dip: e.dip && { round: e.dip.round, option: e.dip.option, swatchPlace: e.dip.swatchPlace, photoOf: known && e.dip.photo ? e.dip.id : null, withdrawn: e.dip.withdrawn && (known ? e.dip.withdrawn : "ask an admin why") },
      bulk: e.bulk && { batches: e.bulk.batches, right: all.right, judged: all.judged, qty: Math.round(e.bulk.qty * 100) / 100, uom: e.bulk.uom, topped: ran.filter(l => topped.has(l.id)).length, causes, last: e.bulk.last },
    }];
  });
  return { matches, known: memory.length, measured: memory.filter(e => e.lab).length, wanted: { read: !!wanted.lab, fabric: !!wanted.itemId } };
}
export type ColourMemory = Awaited<ReturnType<typeof answer>>;

export async function memoryForSample(orgId: string, id: string, admin: boolean): Promise<ColourMemory> {
  const [row] = isUuid(id) ? await db.select({ s: dyeSamples, shade: shades, spec: apItems.materialSpec }).from(dyeSamples).leftJoin(shades, eq(shades.id, dyeSamples.shadeId)).leftJoin(apItems, eq(apItems.id, dyeSamples.itemId))
    .where(and(eq(dyeSamples.orgId, orgId), eq(dyeSamples.id, id))).limit(1) : [];
  if (!row) return fail("Sample not found.");
  let lab: Lab | null = null, viewing: string | null = null;
  const swatch = row.s.reading as SwatchReading | null;
  // The colour record may hold a reading of its own, from the buyer's file.
  if (swatch) { lab = swatch.lab; viewing = swatch.viewing; } else {
    // The swatch was read when a dip was: that is the same colour.
    const [d] = await db.select({ reading: labDips.reading }).from(labDips).where(and(eq(labDips.orgId, orgId), eq(labDips.sampleId, id), isNotNull(labDips.reading))).orderBy(desc(labDips.round), desc(labDips.option)).limit(1);
    const read = d?.reading as DipReading | undefined;
    if (read) { lab = read.standardLab; viewing = read.viewing; }
    else if (row.shade?.reading) { const own = row.shade.reading as SwatchReading; lab = own.lab; viewing = own.viewing; }
  }
  return answer(orgId, {
    partyId: row.s.partyId, shadeId: row.s.shadeId, itemId: row.s.itemId, fibres: fibresOf(row.spec), colour: row.shade?.colour ?? null, depth: row.shade?.depth ?? null, number: row.shade ? numberOf(row.shade) : null, lab, viewing,
  }, admin, id);
}

export async function searchMemory(orgId: string, q: Record<"fabric" | "standard" | "number" | "colour" | "depth" | "L" | "a" | "b" | "viewing", string | null>, admin: boolean): Promise<ColourMemory> {
  const figure = (v: string | null, low: number, high: number) => { if (v === null || !v.trim()) return null; const n = Number(v); return n >= low && n <= high ? n : fail("The colour reading is not a valid one."); };
  const [L, a, b] = [figure(q.L, 0, 110), figure(q.a, -200, 200), figure(q.b, -200, 200)];
  const lab = L !== null && a !== null && b !== null ? { L, a, b } : null;
  const colour = (COLOURS as readonly string[]).includes(q.colour ?? "") ? q.colour : null, depth = (DEPTHS as readonly string[]).includes(q.depth ?? "") ? q.depth : null;
  const code = (q.number ?? "").trim().slice(0, 64).replace(/^pantone\s*/i, "").replace(/\s*(TCX|TPG|TSX|TN|TPX)$/i, ""), standard = COLOUR_STANDARDS.find(s => s.value === q.standard)?.value ?? "pantone";
  if (!lab && !code && !(colour && depth)) fail("Give a colour reading, a number, or a colour and its depth.");
  const [item] = isUuid(q.fabric) ? await db.select({ id: apItems.id, spec: apItems.materialSpec }).from(apItems).where(and(eq(apItems.orgId, orgId), eq(apItems.id, q.fabric))).limit(1) : [];
  if (q.fabric && !item) fail("Choose the fabric from the list.");
  return answer(orgId, { partyId: null, shadeId: null, itemId: item?.id ?? null, fibres: fibresOf(item?.spec), colour, depth, number: code ? { standard, code } : null, lab, viewing: q.viewing?.slice(0, 80) || null }, admin, null);
}
