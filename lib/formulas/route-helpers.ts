/** Small shared bits for the formula routes. Each route still calls requireOrg and requireModule itself. */

import { ok, bad } from "@/lib/api";
import { LedgerValidationError } from "@/lib/ledger";

export const isAdminRole = (role: string | null | undefined) => role === "company_admin" || role === "super_admin";

/** Run a server action: a validation message becomes a 400 in words, anything else a logged 500. */
export async function run<T>(label: string, fn: () => Promise<T>) {
  try { return ok(await fn()); }
  catch (e: any) {
    if (e instanceof LedgerValidationError) return bad(e.message);
    console.error(`[formulas] ${label} failed:`, e);
    return bad("Something went wrong. Nothing was lost; try again.", 500);
  }
}

export const readJson = async (req: Request): Promise<any> => (await req.json().catch(() => ({}))) ?? {};
