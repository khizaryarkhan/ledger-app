/**
 * PATCH  /api/parties/[type]/[id]  → edit a native customer/supplier/employee
 * DELETE /api/parties/[type]/[id]  → delete, guarded until a transaction uses it
 *
 * House rule: editable/deletable until something depends on it. Deactivate via
 * PATCH { status: "Inactive" } when the record can't be deleted.
 */

import { adminOr } from "@/lib/dyeing/job-duties";
import { db } from "@/db";
import { customers, apSuppliers, employees, parties, countries } from "@/db/schema";
import { requireOrg, ok, bad, ownsInOrg } from "@/lib/api";
import { customerExtras } from "@/lib/party-customer-fields";
import { and, eq, ne } from "drizzle-orm";
import { partyReferences, blockerMessage } from "@/lib/inventory/references";
import { NextResponse } from "next/server";
import { leadTimeOf } from "@/lib/inventory/delivery-performance";
import { partyEdiValues } from "@/lib/party-edi-server";

type PartyType = "customers" | "suppliers" | "employees";
const valid = (t: string): t is PartyType => t === "customers" || t === "suppliers" || t === "employees";
const s = (v: any, n = 255) => (v == null || String(v).trim() === "" ? null : String(v).trim().slice(0, n));

const CONTACT = ["firstName", "lastName", "phone", "mobile", "website", "taxNumber", "notes",
  "addressStreet", "addressLine2", "addressCity", "addressState", "addressPostcode", "country"] as const;

export async function GET(_req: Request, { params }: { params: { type: string; id: string } }) {
  const { error, orgId } = await requireOrg();
  if (error) return error;
  if (!valid(params.type)) return bad("Unknown list", 404);
  const table = params.type === "customers" ? customers : params.type === "suppliers" ? apSuppliers : employees;
  const [row] = await db.select().from(table as any).where(and(eq((table as any).id, params.id), eq((table as any).orgId, orgId!))).limit(1);
  if (!row) return bad("Not found", 404);
  // Lead time (0114), country code and GLN (0139) live on parties, not the views.
  const [extra] = params.type !== "employees"
    ? await db.select({ leadTimeDays: parties.leadTimeDays, countryCode: parties.countryCode, gln: parties.gln,
        ourAccountNumber: parties.ourAccountNumber, discountPercent: parties.discountPercent, discountDays: parties.discountDays,
        incoterm: parties.incoterm, incotermPlace: parties.incotermPlace })
        .from(parties).where(and(eq(parties.id, params.id), eq(parties.orgId, orgId!))).limit(1)
    : [];
  return ok({
    ...row, name: (row as any).displayName || row.name,
    leadTimeDays: params.type === "suppliers" ? extra?.leadTimeDays ?? null : null,
    countryCode: extra?.countryCode ?? null, gln: extra?.gln ?? null,
    // Trading terms (0142), from parties.
    ourAccountNumber: extra?.ourAccountNumber ?? null, discountPercent: extra?.discountPercent ?? null, discountDays: extra?.discountDays ?? null,
    incoterm: extra?.incoterm ?? null, incotermPlace: extra?.incotermPlace ?? null,
  });
}

export async function PATCH(req: Request, { params }: { params: { type: string; id: string } }) {
  const { error, orgId, role, job } = await requireOrg();
  if (error) return error;
  if (!valid(params.type)) return bad("Unknown list", 404);
  // Customers are edited by whoever works the ledger; suppliers and employees
  // stay an admin decision (same split as POST).
  if (params.type !== "customers" && !adminOr(role, job, "buy", "bill")) return bad("Admins only", 403);
  const b = await req.json().catch(() => ({}));

  const set: Record<string, any> = { updatedAt: new Date() };
  if (b.name !== undefined) { const n = s(b.name); if (!n) return bad("Name is required"); set.name = n; }
  if (b.email !== undefined) set.email = s(b.email);
  if (b.currency !== undefined) {
    // customers.currency is NOT NULL and "" means "not yet set" (locks on the
    // first transaction), so a blank customer value leaves the column alone.
    if (params.type !== "customers") set.currency = b.currency ? String(b.currency).trim().toUpperCase().slice(0, 8) : null;
    else if (String(b.currency).trim()) set.currency = String(b.currency).trim().toUpperCase().slice(0, 8);
  }
  if (b.status !== undefined && params.type !== "customers") set.status = b.status === "Inactive" ? "Inactive" : "Active";
  if (b.paymentTerms !== undefined && Number.isFinite(Number(b.paymentTerms))) set.paymentTerms = Math.max(0, Math.trunc(Number(b.paymentTerms)));

  if (params.type === "employees") {
    if (b.phone !== undefined) set.phone = s(b.phone, 64);
    await db.update(employees).set(set).where(and(eq(employees.id, params.id), eq(employees.orgId, orgId!)));
    return ok({ id: params.id, updated: true });
  }
  // EDI identifiers (0139): validated before anything is written, applied to `parties` after the view update.
  const edi = await partyEdiValues(orgId!, b, params.id);
  if ("error" in edi) return bad(edi.error);
  // customers & suppliers share the generic contact/address fields.
  for (const k of CONTACT) if (b[k] !== undefined) set[k] = s(b[k], k === "notes" ? 4000 : 255);
  if (b.companyName !== undefined) set.companyName = s(b.companyName);
  if (params.type === "customers") {
    const extras = customerExtras(b);
    if ("error" in extras) return bad(extras.error);
    if (extras.values.countryId && !(await ownsInOrg(countries, extras.values.countryId, orgId!))) return bad("Country not found in this organisation", 404);
    const code = b.code !== undefined ? s(b.code, 64) : null;
    if (code) {
      const [dup] = await db.select({ id: customers.id }).from(customers).where(and(eq(customers.orgId, orgId!), eq(customers.code, code), ne(customers.id, params.id))).limit(1);
      if (dup) return bad(`Customer code "${code}" already exists`, 409);
      set.code = code;
    }
    await db.update(customers).set({ ...set, ...extras.values }).where(and(eq(customers.id, params.id), eq(customers.orgId, orgId!)));
  } else {
    if (set.name !== undefined) set.displayName = set.name;
    await db.update(apSuppliers).set(set).where(and(eq(apSuppliers.id, params.id), eq(apSuppliers.orgId, orgId!)));
    if (b.leadTimeDays !== undefined) {
      const lead = leadTimeOf(b.leadTimeDays);
      if (lead === "invalid") return bad("Lead time must be a whole number of days (0–3650).");
      await db.update(parties).set({ leadTimeDays: lead }).where(and(eq(parties.id, params.id), eq(parties.orgId, orgId!)));
    }
  }
  if (Object.keys(edi.values).length) {
    await db.update(parties).set(edi.values).where(and(eq(parties.id, params.id), eq(parties.orgId, orgId!)));
  }
  return ok({ id: params.id, updated: true });
}

export async function DELETE(_req: Request, { params }: { params: { type: string; id: string } }) {
  const { error, orgId, role } = await requireOrg();
  if (error) return error;
  if (!["company_admin", "super_admin"].includes(role!)) return bad("Admins only", 403);
  if (!valid(params.type)) return bad("Unknown list", 404);
  const blockers = await partyReferences(orgId!, params.type, params.id);
  if (blockers.length) return NextResponse.json({ error: blockerMessage(params.type.slice(0, -1), blockers), blockers }, { status: 409 });
  const table = params.type === "customers" ? customers : params.type === "suppliers" ? apSuppliers : employees;
  await db.delete(table).where(and(eq((table as any).id, params.id), eq((table as any).orgId, orgId!)));
  return ok({ id: params.id, deleted: true });
}
