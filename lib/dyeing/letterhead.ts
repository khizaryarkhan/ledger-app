/** Who a printed paper is from: the organisation's own name, address and logo, as set in Settings. */

import { db } from "@/db";
import { eq } from "drizzle-orm";
import { organisations } from "@/db/schema";

export type Letterhead = { name: string; address: string; logoUrl: string | null };

export async function letterhead(orgId: string): Promise<Letterhead> {
  const [o] = await db.select().from(organisations).where(eq(organisations.id, orgId)).limit(1);
  return {
    name: o?.displayName || o?.name || "", logoUrl: o?.logoUrl ?? null,
    address: [o?.addressStreet, o?.addressLine2, o?.addressCity, o?.addressState, o?.addressPostcode, o?.addressCountry].filter(Boolean).join(", "),
  };
}
