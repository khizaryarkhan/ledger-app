/**
 * Which delivered goods are billed: the one rule, read by the invoice, the delivery list, the Job Board and the dashboard. Pure.
 *
 *  - Goods are billed when they are delivered, whichever batch they came out of. A re-dye before delivery takes its kilos off the
 *    batch it came from, so each kilo is delivered, and billed, once.
 *  - Goods the customer sent back were billed the first time. They are billed again only when the fault was the customer's and an
 *    administrator chose to charge. A re-dye of returned goods carries the same return, so the same answer.
 */
export type BatchBilling = { reworkLineId: string | null; fault: string | null; charge: boolean | null };

/** Stored as "exporter"; people read "customer". */
export const isChargedRework = (b: BatchBilling): boolean => !!b.reworkLineId && b.fault === "exporter" && !!b.charge;
export const isBillable = (b: BatchBilling): boolean => !b.reworkLineId || isChargedRework(b);
