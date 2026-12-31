import type { JobCard } from "@/lib/dyeing/job-card";

/** A lot held for a customer, as /api/customer-stock returns it. */
export type GoodsLot = {
  expiryDate?: string | null; unitCost?: number;
  id: string; lotNo: string | null; sourceLotNo: string | null; status: string; itemId: string; itemName: string; baseUom: string | null;
  ownerPartyId: string; ownerName: string; received: number; remaining: number; receivedDate: string | null;
  packageCount: number | null; grossQty: number | null; altQty: number | null; altUom: string | null; descriptor: string | null;
  sourceType?: string | null; sourceId?: string | null;
  card: JobCard | null;
  rolls: { total: number; free: number } | null;
  receiving: { shade: string | null; shadeId: string | null; dyeLot: string | null; dyeLots: { id: string; no: string }[]; receiptId: string | null } | null;
};
export type GatePassReceipt = { id: string; receiptNo: string | null; receivedDate: string; clientRef: string | null; status: string; partyName: string; photoName: string | null };

/** The receipt a lot came in on. Lots from before receiving details were kept name it as their source. */
export const receiptOf = (l: GoodsLot) => l.receiving?.receiptId ?? (l.sourceType === "customer" ? l.sourceId ?? null : null);
