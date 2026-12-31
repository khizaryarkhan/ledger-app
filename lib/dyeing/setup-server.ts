/** What is on record for the setup page: counts only, one round trip. Reads nothing else and changes nothing. */
import { db } from "@/db";
import { sql } from "drizzle-orm";
import type { SetupFacts } from "@/lib/dyeing/setup";

export async function setupFacts(orgId: string): Promise<SetupFacts> {
  const res = await db.execute(sql`select
    (select coalesce(address_street, '') <> '' or coalesce(address_city, '') <> '' from organisations where id = ${orgId}) as has_address,
    (select coalesce(logo_url, '') <> '' from organisations where id = ${orgId}) as has_logo,
    (select count(*)::int from work_centres where org_id = ${orgId} and status = 'Active') as machines,
    (select count(*)::int from work_centres where org_id = ${orgId} and status = 'Active' and hours_per_day is null) as machines_no_hours,
    (select count(*)::int from parties where org_id = ${orgId} and party_type = 'customer') as customers,
    (select count(*)::int from ap_items where org_id = ${orgId} and customer_material and coalesce(status, '') <> 'Inactive') as fabrics,
    (select count(*)::int from ap_items where org_id = ${orgId} and not customer_material and product_type = 'RawMaterial' and coalesce(status, '') <> 'Inactive') as ingredients,
    (select count(*)::int from service_rates where org_id = ${orgId} and status = 'Active') as rates,
    (select count(*)::int from user_organisations m join users u on u.id = m.user_id where m.org_id = ${orgId} and u.status = 'Active' and u.role not in ('super_admin', 'platform_admin')) as people,
    (select count(*)::int from client_receipts where org_id = ${orgId}) as receipts,
    (select count(*)::int from dye_lots where org_id = ${orgId}) as dye_lots,
    (select count(*)::int from process_batches where org_id = ${orgId} and status <> 'Cancelled') as batches,
    (select count(*)::int from process_batches where org_id = ${orgId} and status = 'Done') as finished,
    (select count(*)::int from customer_deliveries where org_id = ${orgId} and status = 'Posted') as deliveries,
    (select count(*)::int from transaction_links where org_id = ${orgId} and relation = 'delivery_invoice') as invoiced`);
  const r = (res as unknown as { rows: Record<string, unknown>[] }).rows[0] ?? {};
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    hasAddress: !!r.has_address, hasLogo: !!r.has_logo, machines: n("machines"), machinesNoHours: n("machines_no_hours"), customers: n("customers"), fabrics: n("fabrics"),
    ingredients: n("ingredients"), rates: n("rates"), people: n("people"), receipts: n("receipts"), dyeLots: n("dye_lots"), batches: n("batches"), finished: n("finished"),
    deliveries: n("deliveries"), invoiced: n("invoiced"),
  };
}
