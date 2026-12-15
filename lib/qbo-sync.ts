/**
 * Shared QBO sync logic.
 * Used by:
 *   - POST /api/qbo/sync      — manual sync from Settings
 *   - GET  /api/cron/qbo-sync — scheduled full sync (every 30 min)
 *   - POST /api/webhooks/qbo  — real-time targeted sync on entity change
 */

import { db } from "@/db";
import { tokenRefreshBlocked, blockRefresh } from "@/lib/qbo-token";
import {
  qboTokens, qboSyncLog, customers, projects, invoices, contacts,
  payments, paymentApplications, refundReceipts, journalEntryArLines,
  deposits, estimates,
} from "@/db/schema";
import { extractQboTags } from "@/lib/data-points/rules";
import { resolveOrgQuietly } from "@/lib/data-points/server";
import { eq, inArray, and, isNull, desc, ne, lte, sql } from "drizzle-orm";
import { encryptSecret, decryptSecret } from "@/lib/crypto";
import { paymentRowFromQbo, applicationsFromQboPayment, creditMemoIndex } from "@/lib/qbo/payment-mapping";

const QBO_API = "https://quickbooks.api.intuit.com/v3/company";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Extract all billing emails from a QBO invoice object.
 * QBO stores primary recipients in BillEmail.Address (may be comma-separated)
 * and CC in BillEmailCc.Address. We merge, deduplicate, and return a single
 * comma-separated string so all recipients are captured.
 */
function buildBillingEmails(qi: any): string | null {
  const raw: string[] = [];
  if (qi.BillEmail?.Address) raw.push(qi.BillEmail.Address);
  if (qi.BillEmailCc?.Address) raw.push(qi.BillEmailCc.Address);
  if (raw.length === 0) return null;
  // Split on comma/semicolon, trim, deduplicate
  const all = raw
    .join(",")
    .split(/[,;]/)
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e.includes("@"));
  const unique = [...new Set(all)];
  return unique.length > 0 ? unique.join(", ") : null;
}

// ============================================================
// TOKEN MANAGEMENT
// ============================================================
export async function getValidToken(orgId: string) {
  const [token] = await db.select().from(qboTokens).where(eq(qboTokens.orgId, orgId)).limit(1);
  if (!token) return null;
  // Tokens are encrypted at rest — decrypt for use (legacy plaintext passes through).
  const refreshTokenPlain = decryptSecret(token.refreshToken)!;
  const now = Date.now();
  if (new Date(token.accessTokenExpiresAt).getTime() - now < 10 * 60 * 1000) {
    // See tokenRefreshBlocked() — an audit run must never rotate a live token.
    if (tokenRefreshBlocked()) blockRefresh(orgId);
    const res = await fetch("https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer", {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(
          `${process.env.QBO_CLIENT_ID}:${process.env.QBO_CLIENT_SECRET}`
        ).toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshTokenPlain,
      }),
    });
    if (!res.ok) {
      // Refresh failed — most commonly because the refresh token expired
      // (100-day rolling window) or was revoked from inside QuickBooks. The
      // stale access token is unusable; returning it just produces a
      // confusing 401 downstream. Surface a clear error so the user
      // reconnects QBO via Settings → Integrations.
      const body = await res.text().catch(() => "");
      throw new Error(`QBO refresh token rejected (HTTP ${res.status}). Reconnect QuickBooks under Settings → Integrations. Detail: ${body.slice(0, 200)}`);
    }
    const d = await res.json();
    const updated = {
      ...token,
      accessToken: d.access_token,                       // plaintext, for immediate use
      refreshToken: d.refresh_token || refreshTokenPlain, // plaintext, for immediate use
      accessTokenExpiresAt: new Date(now + d.expires_in * 1000),
      refreshTokenExpiresAt: new Date(now + (d.x_refresh_token_expires_in || 8726400) * 1000),
    };
    await db
      .update(qboTokens)
      .set({
        accessToken: encryptSecret(updated.accessToken)!,
        refreshToken: encryptSecret(updated.refreshToken)!,
        accessTokenExpiresAt: updated.accessTokenExpiresAt,
        refreshTokenExpiresAt: updated.refreshTokenExpiresAt,
        updatedAt: new Date(),
      })
      .where(eq(qboTokens.orgId, orgId));
    return updated;
  }
  return { ...token, accessToken: decryptSecret(token.accessToken)!, refreshToken: refreshTokenPlain };
}

// ============================================================
// QBO API HELPERS
// ============================================================

/** GET a single entity or query endpoint. Handles minorversion correctly. */
export async function qboApiGet(accessToken: string, realmId: string, path: string) {
  const sep = path.includes("?") ? "&" : "?";
  const res = await fetch(`${QBO_API}/${realmId}/${path}${sep}minorversion=65`, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`QBO ${res.status}: ${await res.text()}`);
  return res.json();
}

async function qboQuery(accessToken: string, realmId: string, sql: string) {
  return qboApiGet(accessToken, realmId, `query?query=${encodeURIComponent(sql)}`);
}

/** Paginated fetch with rate-limit delays.
 *  When sinceDate is provided, appends a Metadata.LastUpdatedTime filter so only
 *  recently-changed records are pulled (incremental sync). */
async function qboFetchAllSafe(
  accessToken: string,
  realmId: string,
  entity: string,
  where = "",
  sinceDate?: Date
) {
  let effectiveWhere = where;
  if (sinceDate) {
    const ts = sinceDate.toISOString().replace(/\.\d{3}Z$/, "Z");
    const timeFilter = `Metadata.LastUpdatedTime >= '${ts}'`;
    effectiveWhere = effectiveWhere ? `${effectiveWhere} AND ${timeFilter}` : timeFilter;
  }
  const whereClause = effectiveWhere ? ` where ${effectiveWhere}` : "";
  const all: any[] = [];
  let start = 1;
  const size = 500;
  while (true) {
    const data = await qboQuery(
      accessToken,
      realmId,
      `select * from ${entity}${whereClause} STARTPOSITION ${start} MAXRESULTS ${size}`
    );
    const records = data.QueryResponse?.[entity] || [];
    all.push(...records);
    if (records.length < size) break;
    start += size;
    await sleep(300);
  }
  return all;
}

/**
 * Run DB writes in bounded batches.
 *
 * neon-http issues ONE HTTP request per query, so `Promise.all` over a few
 * thousand updates opens a few thousand simultaneous connections at once and
 * the whole sync dies with "Error connecting to database: fetch failed" — the
 * error a 4,000-invoice org hit on every Full Sync. The retry wrapper in
 * db/index.ts can't save it either, because under that pressure the retries
 * fail for the same reason. Inserts here were already chunked at 50; the
 * updates were simply missed.
 */
async function runBatched<T>(items: T[], run: (item: T) => Promise<any>, size = 25): Promise<void> {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(run));
  }
}

/**
 * The company's classes by id. A QuickBooks invoice line can carry a class id with no name, so the
 * names for Data points mapping come from here. Returns an empty map on any failure: a class lookup
 * must never fail a sync.
 */
export async function fetchClassNames(accessToken: string, realmId: string): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  try {
    for (const c of await qboFetchAllSafe(accessToken, realmId, "Class", "")) {
      const name = String(c.FullyQualifiedName || c.Name || "").trim();
      if (c.Id && name) names.set(String(c.Id), name);
    }
  } catch (e) {
    console.warn("QBO class list unavailable:", (e as any)?.message);
  }
  return names;
}

function topLevelId(custId: string, map: Map<string, any>): string {
  const c = map.get(custId);
  if (!c || !c.ParentRef?.value) return custId;
  return topLevelId(c.ParentRef.value, map);
}

// ============================================================
// FULL SYNC — manual button + scheduled cron
// ============================================================
export async function runQboSync(orgId: string, userId: string, opts: { fullSync?: boolean } = {}) {
  const startTime = Date.now();
  const token = await getValidToken(orgId);
  if (!token) throw new Error("QuickBooks not connected");
  const { accessToken, realmId } = token;

  // Determine incremental sync boundary from last successful run.
  // A 10-minute safety buffer guards against clock skew and in-flight transactions
  // that QBO indexes slightly after their LastUpdatedTime.
  // If no prior log entry exists, sinceDate stays undefined → full historical fetch.
  const [lastLog] = await db
    .select({ syncedAt: qboSyncLog.syncedAt })
    .from(qboSyncLog)
    .where(and(eq(qboSyncLog.orgId, orgId), eq(qboSyncLog.status, "success")))
    .orderBy(desc(qboSyncLog.syncedAt))
    .limit(1);
  // fullSync forces a complete historical re-fetch (ignores the last-sync log).
  const sinceDate = (!opts.fullSync && lastLog)
    ? new Date(lastLog.syncedAt.getTime() - 10 * 60 * 1000)
    : undefined;
  const isIncremental = sinceDate !== undefined;
  console.log(`QBO AR sync [${orgId}]: ${isIncremental ? `incremental since ${sinceDate!.toISOString()}` : "full historical sync"}`);

  const results = {
    customers: 0,
    contacts: 0,
    projects: 0,
    invoicesCreated: 0,
    invoicesUpdated: 0,
    invoicesClosed: 0,
    paidSynced: 0,
    creditsCreated: 0,
    qboTotalAR: 0,
    ledgerTotalAR: 0,
    difference: 0,
  };

  // STEP 1: Fetch from QBO sequentially (rate-limit safe).
  // On incremental runs, invoices/payments/etc carry a Metadata.LastUpdatedTime filter.
  // Customers are always fetched in full (no sinceDate) — they are a small dataset and
  // QBO does not reliably update a sub-customer's LastUpdatedTime when its ParentRef
  // changes (re-parenting a project to a different customer), so a date-filtered fetch
  // would silently miss those changes and leave invoices grouped under the wrong customer.
  // Pull BOTH active and inactive customers. QBO's `select * from Customer`
  // returns ONLY active rows by default, so inactive customers were silently
  // missing — which dropped their estimates/invoices at the customer-FK step
  // (they couldn't resolve their customer). Fetch inactive explicitly and merge.
  const activeQboCustomers = await qboFetchAllSafe(accessToken, realmId, "Customer", "");
  await sleep(400);
  const inactiveQboCustomers = await qboFetchAllSafe(accessToken, realmId, "Customer", "Active = false").catch(() => []);
  const allQboCustomers = [...activeQboCustomers, ...inactiveQboCustomers];
  await sleep(400);

  // For a full sync: two calls — open invoices (Balance>0) + all invoices for close-detection.
  // For incremental: one date-filtered call covers both open and recently-closed invoices;
  // reuse the same array for close detection (only recently-modified invoices are re-evaluated).
  let openInvoices: any[];
  let allInvoicesForClose: any[];
  if (isIncremental) {
    openInvoices = await qboFetchAllSafe(accessToken, realmId, "Invoice", "", sinceDate);
    allInvoicesForClose = openInvoices;
    await sleep(500);
  } else {
    openInvoices = await qboFetchAllSafe(accessToken, realmId, "Invoice", "Balance > '0'");
    await sleep(500);
    allInvoicesForClose = await qboFetchAllSafe(accessToken, realmId, "Invoice");
    await sleep(500);
  }

  const openCredits = await qboFetchAllSafe(accessToken, realmId, "CreditMemo", "", sinceDate);
  await sleep(500);
  const allQboPayments = await qboFetchAllSafe(accessToken, realmId, "Payment", "", sinceDate);
  await sleep(500);
  const allQboRefundReceipts = await qboFetchAllSafe(accessToken, realmId, "RefundReceipt", "", sinceDate);
  await sleep(500);
  // JournalEntries and Deposits are included so write-offs / AR adjustments
  // that don't generate a Payment still reconcile customer balances.
  const allQboJournalEntries = await qboFetchAllSafe(accessToken, realmId, "JournalEntry", "", sinceDate);
  await sleep(300);
  const allQboDeposits = await qboFetchAllSafe(accessToken, realmId, "Deposit", "", sinceDate);
  await sleep(300);
  // Purchase lines that debit AR (e.g. refund cheques) must be captured or
  // the customer would show a phantom negative balance.
  const allQboPurchases = await qboFetchAllSafe(accessToken, realmId, "Purchase", "", sinceDate);
  await sleep(300);
  // Estimates (quotes) — always full-fetched (not date-filtered): the set is
  // small, and incremental would miss estimates whose customers/statuses changed
  // without bumping LastUpdatedTime. Ensures the Invoice-from-Estimates worksheet
  // sees every estimate.
  const allQboEstimates = await qboFetchAllSafe(accessToken, realmId, "Estimate", "");
  await sleep(300);
  // Discover Accounts Receivable account ID(s) — usually one per currency
  const arAccountsRaw = await qboQuery(
    accessToken, realmId,
    `SELECT Id, Name, CurrencyRef FROM Account WHERE AccountType = 'Accounts Receivable'`
  );
  const arAccountIds = new Set<string>(
    (arAccountsRaw?.QueryResponse?.Account || []).map((a: any) => String(a.Id))
  );
  const arAccountNameById = new Map<string, string>(
    (arAccountsRaw?.QueryResponse?.Account || []).map((a: any) => [String(a.Id), a.Name as string])
  );

  // Build: invoiceQboId → latest payment TxnDate
  // For invoices paid in multiple instalments, take the LATEST payment date
  // (that's when the balance hit zero)
  const paymentDateByInvId = new Map<string, string>();
  for (const pay of allQboPayments) {
    const txnDate: string = pay.TxnDate; // YYYY-MM-DD
    if (!txnDate) continue;
    for (const line of (pay.Line || [])) {
      for (const linked of (line.LinkedTxn || [])) {
        if (linked.TxnType === "Invoice") {
          const existing = paymentDateByInvId.get(linked.TxnId);
          // Keep the latest date — that's when it was finally settled
          if (!existing || txnDate > existing) paymentDateByInvId.set(linked.TxnId, txnDate);
        }
      }
    }
  }

  // Fallback closing-date map: built from the Invoice's own LinkedTxn field.
  // QBO populates LinkedTxn on every Invoice with whatever closed it —
  // credit memos, journal entries, write-offs, etc. For invoices not in
  // paymentDateByInvId (no cash payment), this gives us the actual close date
  // so paidAt is populated even for CM/JE-settled invoices.
  const linkedTxnDateByInvId = new Map<string, string>();
  for (const qi of allInvoicesForClose) {
    if (!qi.Id || !Array.isArray(qi.LinkedTxn) || qi.LinkedTxn.length === 0) continue;
    const dates = (qi.LinkedTxn as any[])
      .map((l: any) => l.TxnDate)
      .filter((d: any) => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d));
    if (dates.length > 0) {
      linkedTxnDateByInvId.set(qi.Id, [...dates].sort().at(-1)!);
    }
  }

  const custMap = new Map(allQboCustomers.map((c: any) => [c.Id, c]));
  const parentCustomers = allQboCustomers.filter((c: any) => !c.Job && !c.ParentRef);
  const subCustomers = allQboCustomers.filter((c: any) => c.Job || c.ParentRef);

  // STEP 2: Load Ledger state
  const [allLedgerCustomers, allLedgerProjects, allLedgerInvoices, allLedgerContacts] =
    await Promise.all([
      db.select().from(customers).where(eq(customers.orgId, orgId)),
      db.select().from(projects).where(eq(projects.orgId, orgId)),
      db.select().from(invoices).where(eq(invoices.orgId, orgId)),
      db.select().from(contacts).where(eq(contacts.orgId, orgId)),
    ]);

  const ledgerCustByQboId = new Map(
    allLedgerCustomers.filter((c) => c.qboId).map((c) => [c.qboId!, c])
  );
  const ledgerCustByCode = new Map(allLedgerCustomers.map((c) => [c.code, c]));
  const ledgerProjByCode = new Map(allLedgerProjects.map((p) => [p.code, p]));
  const ledgerInvByNumber = new Map(allLedgerInvoices.map((i) => [i.invoiceNumber, i]));
  const ledgerInvByQboId = new Map(
    allLedgerInvoices.filter((i) => i.qboId).map((i) => [i.qboId!, i])
  );
  const ledgerContactsByCustId = new Map(allLedgerContacts.map((c) => [c.customerId, c]));

  // STEP 2.5 (incremental only): reopen invoices affected by a re-applied payment.
  // On an incremental sync invoices are pulled by LastUpdatedTime. But when an
  // accountant moves a payment from invoice A to invoice B, QBO bumps the PAYMENT
  // (and B), yet often NOT A's LastUpdatedTime — so A stays wrongly Closed until a
  // full sync. The changed payments ARE fetched here, so use them to find every
  // invoice they touch now (current LinkedTxn) or touched before (our stored
  // applications), and fetch those invoices explicitly so STEP 6 can reopen A.
  if (isIncremental && allQboPayments.length > 0) {
    try {
      const ledgerInvIdToQboId = new Map(allLedgerInvoices.filter(i => i.qboId).map(i => [i.id, i.qboId!]));
      const candidateQboIds = new Set<string>();
      // Current links (invoice B + still-applied).
      for (const invQboId of paymentDateByInvId.keys()) candidateQboIds.add(invQboId);
      for (const cm of openCredits) {
        for (const lt of (cm.LinkedTxn || [])) if (lt.TxnType === "Invoice" && lt.TxnId) candidateQboIds.add(lt.TxnId);
      }
      // Previous links (invoice A, now un-applied): our stored applications for
      // the payments that changed this run.
      const changedPayQboIds = allQboPayments.map((p: any) => p.Id).filter(Boolean) as string[];
      if (changedPayQboIds.length > 0) {
        const ledgerPays = await db.select({ id: payments.id })
          .from(payments).where(and(eq(payments.orgId, orgId), inArray(payments.qboId, changedPayQboIds)));
        const ledgerPayIds = ledgerPays.map(p => p.id);
        if (ledgerPayIds.length > 0) {
          const apps = await db.select({ invoiceId: paymentApplications.invoiceId })
            .from(paymentApplications).where(inArray(paymentApplications.paymentId, ledgerPayIds));
          for (const a of apps) { const q = ledgerInvIdToQboId.get(a.invoiceId); if (q) candidateQboIds.add(q); }
        }
      }
      // Only fetch invoices we didn't already pull this run, and never CMs.
      const alreadyFetched = new Set(openInvoices.map((qi: any) => qi.Id));
      const toFetch = [...candidateQboIds].filter(id => id && !alreadyFetched.has(id) && !String(id).startsWith("CM-"));
      const refreshed: any[] = [];
      for (let i = 0; i < toFetch.length; i += 200) {
        const idList = toFetch.slice(i, i + 200).map(id => `'${id}'`).join(",");
        refreshed.push(...await qboFetchAllSafe(accessToken, realmId, "Invoice", `Id IN (${idList})`));
        await sleep(200);
      }
      if (refreshed.length > 0) {
        openInvoices.push(...refreshed);
        if (allInvoicesForClose !== openInvoices) allInvoicesForClose.push(...refreshed);
        (results as any).paymentReopenChecked = refreshed.length;
        console.log(`QBO AR sync [${orgId}]: payment reallocation refreshed ${refreshed.length} invoice(s)`);
      }
    } catch (e: any) {
      console.error(`QBO AR sync [${orgId}]: payment-reallocation refresh failed`, e?.message);
    }
  }

  // STEP 3: Upsert parent customers
  const custsToInsert: any[] = [];
  const custsToUpdate: { id: string; data: any }[] = [];

  for (const qc of parentCustomers) {
    const existing = ledgerCustByQboId.get(qc.Id) || ledgerCustByCode.get(`QBO-${qc.Id}`);
    const payload = {
      name: qc.CompanyName || qc.DisplayName || qc.FullyQualifiedName,
      code: `QBO-${qc.Id}`,
      qboId: qc.Id,
      country: qc.BillAddr?.Country || "Ireland",
      currency: qc.CurrencyRef?.value || "EUR",
      paymentTerms: 30,
      taxNumber: qc.BusinessNumber || "",
      riskRating: "Low" as const,
      // Mirror QBO active flag — inactive customers (Active=false) come in as Inactive here.
      // QBO uses `Active` (boolean). Default to Active if the field is missing.
      status: (qc.Active === false ? "Inactive" : "Active") as "Active" | "Inactive",
      creditLimit: qc.CreditLimit || null,
      accountOwnerId: userId,
      collectionOwnerId: userId,
      notes: qc.Notes || "",
      phone: qc.PrimaryPhone?.FreeFormNumber || "",
      email: qc.PrimaryEmailAddr?.Address || "",
      companyName: qc.CompanyName || "",
      addressStreet: qc.BillAddr?.Line1 || "",
      addressCity: qc.BillAddr?.City || "",
      addressPostcode: qc.BillAddr?.PostalCode || "",
    };
    if (existing) custsToUpdate.push({ id: existing.id, data: payload });
    else {
      custsToInsert.push({ ...payload, orgId });
      results.customers++;
    }
  }

  if (custsToInsert.length > 0) {
    for (let i = 0; i < custsToInsert.length; i += 100)
      await db.insert(customers).values(custsToInsert.slice(i, i + 100));
  }
  await runBatched(custsToUpdate, ({ id, data }) =>
    db.update(customers).set({ ...data, updatedAt: new Date() }).where(eq(customers.id, id)));

  // Reload customers — scoped to THIS org (pre-existing data-isolation fix)
  const freshCustomers = await db.select().from(customers).where(eq(customers.orgId, orgId));
  const freshCustByQboId = new Map(
    freshCustomers.filter((c) => c.qboId).map((c) => [c.qboId!, c])
  );
  const freshCustByCode = new Map(freshCustomers.map((c) => [c.code, c]));

  // STEP 4: Contacts
  // - New customer with no contact → create from QBO PrimaryEmailAddr
  // - Existing contact whose email differs from QBO → update it (Option B:
  //   auto-sync so new invoice email addresses flow through automatically).
  //   Users can override in the Automations UI; the next QBO sync will update
  //   again only when QBO itself has a newer email address.
  const contactsToInsert: any[] = [];
  const contactEmailUpdates: Array<{ id: string; email: string }> = [];

  for (const qc of parentCustomers) {
    if (!qc.PrimaryEmailAddr?.Address) continue;
    const cust = freshCustByQboId.get(qc.Id) || freshCustByCode.get(`QBO-${qc.Id}`);
    if (!cust) continue;

    const existingContact = ledgerContactsByCustId.get(cust.id);
    if (!existingContact) {
      // No contact yet — create one
      contactsToInsert.push({
        orgId,
        customerId: cust.id,
        name: qc.DisplayName || "Primary Contact",
        email: qc.PrimaryEmailAddr.Address,
        phone: qc.PrimaryPhone?.FreeFormNumber || "",
        type: "Billing" as const,
        isPrimary: true,
        isEscalation: false,
        receivesAuto: true,
      });
      results.contacts++;
    } else if (existingContact.email !== qc.PrimaryEmailAddr.Address) {
      // Email changed in QBO — keep contact in sync
      contactEmailUpdates.push({ id: existingContact.id, email: qc.PrimaryEmailAddr.Address });
    }
  }

  if (contactsToInsert.length > 0) {
    for (let i = 0; i < contactsToInsert.length; i += 100)
      await db.insert(contacts).values(contactsToInsert.slice(i, i + 100));
  }
  for (const { id, email } of contactEmailUpdates) {
    await db.update(contacts).set({ email }).where(eq(contacts.id, id));
  }

  // STEP 5: Sub-customers as projects
  //
  // Handles nested cases (e.g. Customer → Job → Sub-job) by walking the
  // ParentRef chain via custMap (which holds ALL QBO customers, both top-level
  // and sub) up to the root, then linking the project to that top-level customer.
  // Without this, sub-sub-customers were silently dropped because their direct
  // parent isn't in the `customers` table.
  let projectsSkipped = 0;
  const projsToInsert: any[] = [];
  for (const qc of subCustomers) {
    // Walk up to the top-level customer id (some sub-customers don't have ParentRef
    // but are still marked Job=true — those get skipped here as a safety net)
    if (!qc.ParentRef?.value && !qc.Job) { projectsSkipped++; continue; }
    const rootQboCustId = qc.ParentRef?.value ? topLevelId(qc.ParentRef.value, custMap) : qc.Id;
    const parentCust =
      freshCustByQboId.get(rootQboCustId) ||
      freshCustByCode.get(`QBO-${rootQboCustId}`);
    if (!parentCust) { projectsSkipped++; continue; }
    const code = `QBO-PROJ-${qc.Id}`;
    if (!ledgerProjByCode.has(code)) {
      projsToInsert.push({
        orgId,
        customerId: parentCust.id,
        name: qc.DisplayName || qc.FullyQualifiedName,
        code,
        qboId: qc.Id,
        ownerId: userId,
        status: (qc.Active === false ? "Inactive" : "Active") as "Active" | "Inactive",
      });
      results.projects++;
    } else {
      // Project already exists — reconcile everything QBO may have changed.
      // QBO does NOT bump a sub-customer's (or its invoices') LastUpdatedTime on
      // rename / re-number / re-parent, but customers are always full-fetched
      // (see above), so we reconcile the stored copy against QBO here every sync.
      // Previously only the parent was refreshed, so a project renamed/renumbered
      // in QBO (e.g. a mistyped code corrected later) kept its stale name forever.
      const existingProj = ledgerProjByCode.get(code)!;
      const freshName = qc.DisplayName || qc.FullyQualifiedName;
      const freshStatus = (qc.Active === false ? "Inactive" : "Active") as "Active" | "Inactive";
      const reparent = existingProj.customerId !== parentCust.id;
      const patch: Record<string, any> = {};
      if (reparent) patch.customerId = parentCust.id;
      if (freshName && existingProj.name !== freshName) patch.name = freshName;
      if (existingProj.status !== freshStatus) patch.status = freshStatus;
      if (Object.keys(patch).length > 0) {
        await db.update(projects).set(patch).where(eq(projects.id, existingProj.id));
        if (patch.name) (results as any).projectsRenamed = ((results as any).projectsRenamed ?? 0) + 1;
      }
      if (reparent) {
        await db.update(invoices)
          .set({ customerId: parentCust.id })
          .where(and(eq(invoices.orgId, orgId), eq(invoices.projectId, existingProj.id)));
        (results as any).projectsReparented = ((results as any).projectsReparented ?? 0) + 1;
      }
    }
  }
  if (projsToInsert.length > 0) {
    for (let i = 0; i < projsToInsert.length; i += 100)
      await db.insert(projects).values(projsToInsert.slice(i, i + 100));
  }
  if (projectsSkipped > 0) {
    console.warn(`QBO sync: skipped ${projectsSkipped} sub-customer(s) — could not resolve parent customer`);
  }
  (results as any).projectsSkipped = projectsSkipped;

  // Reload projects — scoped to THIS org (fix pre-existing data-isolation bug)
  const freshProjects = await db.select().from(projects).where(eq(projects.orgId, orgId));
  const freshProjByQboId = new Map(
    freshProjects.filter((p) => p.qboId).map((p) => [p.qboId!, p])
  );
  const freshProjByCode = new Map(freshProjects.map((p) => [p.code, p]));

  // STEP 5.5: Estimates (quotes)
  {
    const ledgerEsts = await db
      .select({ id: estimates.id, qboId: estimates.qboId })
      .from(estimates)
      .where(eq(estimates.orgId, orgId));
    const estByQboId = new Map(ledgerEsts.filter(e => e.qboId).map(e => [e.qboId!, e.id]));

    const toInsert: any[] = [];
    const toUpdate: { id: string; data: any }[] = [];
    let estimatesSkipped = 0;

    for (const qe of allQboEstimates) {
      const tlId = topLevelId(qe.CustomerRef?.value, custMap);
      const cust = freshCustByQboId.get(tlId) || freshCustByCode.get(`QBO-${tlId}`);
      if (!cust) {
        estimatesSkipped++;
        console.warn(`QBO sync [${orgId}]: estimate ${qe.DocNumber || qe.Id} skipped — customer ${qe.CustomerRef?.value} (${qe.CustomerRef?.name || "?"}) not in ledger`);
        continue;
      }

      let projectId: string | null = null;
      const directQboCust = custMap.get(qe.CustomerRef?.value);
      if (directQboCust?.ParentRef) {
        const proj =
          freshProjByQboId.get(qe.CustomerRef.value) ||
          freshProjByCode.get(`QBO-PROJ-${qe.CustomerRef.value}`);
        if (proj) projectId = proj.id;
      }

      const total     = parseFloat(qe.TotalAmt) || 0;
      const taxAmount = parseFloat(qe.TxnTaxDetail?.TotalTax) || 0;
      const amount    = Math.max(0, total - taxAmount);

      const lineItems = (qe.Line || [])
        .filter((l: any) => l.DetailType === "SalesItemLineDetail")
        .map((l: any) => ({
          description: l.Description || l.SalesItemLineDetail?.ItemRef?.name || "",
          qty:         l.SalesItemLineDetail?.Qty ?? 1,
          unitPrice:   l.SalesItemLineDetail?.UnitPrice ?? 0,
          amount:      parseFloat(l.Amount) || 0,
        }));

      const data = {
        orgId,
        customerId:    cust.id,
        projectId,
        estimateNumber: qe.DocNumber || `QBO-EST-${qe.Id}`,
        estimateDate:  qe.TxnDate || new Date().toISOString().slice(0, 10),
        expiryDate:    qe.ExpirationDate || null,
        currency:      qe.CurrencyRef?.value || "GBP",
        amount, taxAmount, total,
        status:        qe.TxnStatus || "Pending",
        billingEmail:  qe.BillEmail?.Address || null,
        notes:         qe.CustomerMemo?.value || null,
        lineItems,
        qboId:         qe.Id,
        qboCustomerId: qe.CustomerRef?.value || null,
        qboSyncedAt:   new Date(),
        source:        "qbo" as const,
      };

      const existingId = estByQboId.get(qe.Id);
      if (existingId) {
        toUpdate.push({ id: existingId, data: { ...data, updatedAt: new Date() } });
      } else {
        toInsert.push(data);
      }
    }

    for (let i = 0; i < toInsert.length; i += 100)
      await db.insert(estimates).values(toInsert.slice(i, i + 100));
    for (const { id, data } of toUpdate)
      await db.update(estimates).set(data).where(and(eq(estimates.id, id), eq(estimates.orgId, orgId)));

    (results as any).estimatesSynced = toInsert.length + toUpdate.length;
    (results as any).estimatesSkipped = estimatesSkipped;
  }

  // STEP 6: Open invoices
  results.qboTotalAR = openInvoices.reduce(
    (s: number, i: any) => s + (parseFloat(i.Balance) || 0),
    0
  );

  const classNames = await fetchClassNames(accessToken, realmId);
  const invsToInsert: any[] = [];
  const invsToUpdate: { id: string; data: any }[] = [];
  // Track ledger IDs that are reopened in this run so STEP 8 does not immediately re-close them.
  const reopenedInThisRun = new Set<string>();

  for (const qi of openInvoices) {
    const invoiceNumber = qi.DocNumber || `QBO-INV-${qi.Id}`;
    const tlId = topLevelId(qi.CustomerRef?.value, custMap);
    const cust = freshCustByQboId.get(tlId) || freshCustByCode.get(`QBO-${tlId}`);
    if (!cust) continue;

    let projectId: string | null = null;
    const directQboCust = custMap.get(qi.CustomerRef?.value);
    if (directQboCust?.ParentRef) {
      const proj =
        freshProjByQboId.get(qi.CustomerRef.value) ||
        freshProjByCode.get(`QBO-PROJ-${qi.CustomerRef.value}`);
      if (proj) projectId = proj.id;
    }

    const qboBalance = parseFloat(qi.Balance) || 0;
    const total = parseFloat(qi.TotalAmt) || 0;
    const taxAmount = parseFloat(qi.TxnTaxDetail?.TotalTax) || 0;
    const amount = Math.max(0, total - taxAmount); // Net ex tax
    const paid = Math.max(0, total - qboBalance);
    const lineItems = (qi.Line || [])
      .filter((l: any) => l.DetailType === "SalesItemLineDetail" && l.Amount > 0)
      .map((l: any) => ({
        description: l.Description || l.SalesItemLineDetail?.ItemRef?.name || "",
        qty: l.SalesItemLineDetail?.Qty ?? 1,
        unitPrice: l.SalesItemLineDetail?.UnitPrice ?? l.Amount,
        amount: l.Amount,
      }));
    // QBO Id is the unique source of truth — invoice numbers are display only
    const existing = ledgerInvByQboId.get(qi.Id);

    // QBO BillEmail.Address can contain multiple comma-separated addresses
    // Also pull BillEmailCc if present and combine all into one string
    const billingEmail = buildBillingEmails(qi);

    // Detect a reopened invoice: previously Paid/Closed in our ledger but
    // QBO now shows a positive balance (e.g. accountant reversed a misapplied payment).
    // When this happens we must reset collectionStage and clear paidAt so the
    // invoice surfaces again in the active AR view.
    const wasClosedOrPaid = existing && (
      existing.paymentStatus === "Paid" || existing.collectionStage === "Closed"
    );

    // Balance is the source of truth. A zero balance means fully paid — this
    // path can be reached for a just-paid invoice (e.g. a CDC/webhook change
    // event fetches it regardless of balance), so it MUST be able to emit
    // "Paid"; otherwise paid=total-0>0 wrongly reads as "Partially Paid".
    const fullyPaid = qboBalance <= 0.005;

    const syncData = {
      total,
      amount,      // Net ex tax
      taxAmount,   // Tax amount from QBO
      paid,
      qboId: qi.Id,
      qboBalance,
      qboCustomerId: qi.CustomerRef?.value,
      qboSyncedAt: new Date(),
      txnType: "Invoice",
      paymentStatus: (fullyPaid ? "Paid" : paid > 0 ? "Partially Paid" : "Unpaid") as any,
      billingEmail,
      updatedAt: new Date(),
      invoiceDate: qi.TxnDate || new Date().toISOString().slice(0, 10),
      dueDate:     qi.DueDate || qi.TxnDate || new Date().toISOString().slice(0, 10),
      lineItems,
      source: "qbo" as const,
      // Class / Location / custom fields, for Data points mapping (Settings -> Integrations).
      sourceTags: extractQboTags(qi, classNames),
      // Fully paid → close it so it drops out of the open-AR views.
      ...(fullyPaid ? { collectionStage: "Closed" } : {}),
      // Reopened (was paid/closed, now has an open balance again) → back to Open.
      ...(wasClosedOrPaid && !fullyPaid ? { collectionStage: "Open", paidAt: null } : {}),
    };

    if (existing) {
      if (wasClosedOrPaid && (parseFloat(qi.Balance) || 0) > 0) reopenedInThisRun.add(existing.id);
      invsToUpdate.push({ id: existing.id, data: syncData });
      results.invoicesUpdated++;
    } else {
      invsToInsert.push({
        orgId,
        invoiceNumber,
        customerId: cust.id,
        projectId,
        invoiceDate: qi.TxnDate || new Date().toISOString().slice(0, 10),
        dueDate: qi.DueDate || new Date().toISOString().slice(0, 10),
        currency: cust.currency || "EUR",
        paymentTerms: cust.paymentTerms || 30,
        collectionStage: "New",
        collectionOwnerId: userId,
        ...syncData,
      });
      results.invoicesCreated++;
    }
  }

  // ── Reconcile deletions (FULL sync only) ────────────────────────────────
  // QBO's change feed only reports recent deletions, so anything deleted before
  // we started tracking it stays behind forever — which is how a customer ended
  // up with hundreds of dead invoices cluttering their list. On a full sync
  // `allInvoicesForClose` IS every invoice in QBO, so anything we hold with a
  // qboId that isn't in it no longer exists there.
  //
  // This infers deletion from ABSENCE, so it is guarded hard: never on an
  // incremental sync (that fetch is date-filtered), never on an empty fetch (a
  // failed call would otherwise wipe the lot), and never when the result looks
  // implausible — a partial fetch should abort the sweep, not delete half the
  // ledger. Soft delete keeps even a bad call recoverable.
  if (!isIncremental && allInvoicesForClose.length > 0) {
    const liveQboIds = new Set(allInvoicesForClose.map((qi: any) => String(qi.Id)));
    const vanished = allLedgerInvoices.filter(i =>
      i.qboId && !i.qboId.startsWith("CM-") && !i.deletedAt && !liveQboIds.has(i.qboId)
    );
    const held = allLedgerInvoices.filter(i => i.qboId && !i.qboId.startsWith("CM-") && !i.deletedAt).length;
    if (vanished.length > 0 && vanished.length <= Math.max(25, held * 0.5)) {
      for (let i = 0; i < vanished.length; i += 50) {
        await db.update(invoices)
          .set({ deletedAt: new Date(), collectionStage: "Closed", updatedAt: new Date() })
          .where(and(eq(invoices.orgId, orgId), inArray(invoices.id, vanished.slice(i, i + 50).map(v => v.id))));
      }
      console.log(`[qbo-sync] soft-deleted ${vanished.length} invoice(s) no longer present in QuickBooks`);
    } else if (vanished.length > 0) {
      console.warn(`[qbo-sync] skipped deletion sweep: ${vanished.length} of ${held} invoices missing from QBO looks like a partial fetch, not real deletions`);
    }
  }

  if (invsToInsert.length > 0) {
    for (let i = 0; i < invsToInsert.length; i += 50)
      await db.insert(invoices).values(invsToInsert.slice(i, i + 50));
  }
  await runBatched(invsToUpdate, ({ id, data }) =>
    db.update(invoices).set(data).where(eq(invoices.id, id)));

  // STEP 7: Credit memos (all — applied and unapplied)
  // Data model (mirrors invoice logic but with negative values):
  //   total      = full face value (NEGATIVE, ex tax) — never changes
  //   qboBalance = unapplied portion (NEGATIVE)       — the "open balance"
  //   paid       = 0 (CMs don't have a "received" concept)
  // Display code uses qboBalance for CM open balance, total - paid for invoices.
  const creditsToInsert: any[] = [];
  const creditsToUpdate: Array<{ id: string; data: any }> = [];

  for (const cm of openCredits) {
    const creditNumber = `CM-${cm.DocNumber || cm.Id}`;
    const tlId = topLevelId(cm.CustomerRef?.value, custMap);
    const cust = freshCustByQboId.get(tlId) || freshCustByCode.get(`QBO-${tlId}`);
    if (!cust) continue;

    const totalAmt  = parseFloat(cm.TotalAmt) || 0;
    const balance   = parseFloat(cm.Balance)  || 0;
    const taxAmount = parseFloat(cm.TxnTaxDetail?.TotalTax) || 0;
    const netAmt    = Math.max(0, totalAmt - taxAmount); // ex-tax face value

    // Resolve project: same logic as invoices — if the CM's CustomerRef points to a
    // sub-customer (QBO project), capture that project ID.
    let cmProjectId: string | null = null;
    const cmDirectCust = custMap.get(cm.CustomerRef?.value);
    if (cmDirectCust?.ParentRef) {
      const proj =
        freshProjByQboId.get(cm.CustomerRef.value) ||
        freshProjByCode.get(`QBO-PROJ-${cm.CustomerRef.value}`);
      if (proj) cmProjectId = proj.id;
    }

    // Match invoice convention: amount = ex-tax, total + qboBalance = gross.
    // (Previously total/qboBalance were ex-tax, which under-counted CM open
    //  amounts by the VAT — caused AR Aging to differ from QBO by tax%.)
    //
    // paymentStatus mirrors QBO:
    //   balance === 0  → fully applied ("Applied" in QBO) → "Paid" in our schema
    //   balance  >  0  → unapplied / partially applied    → "Unpaid"
    const cmFields = {
      amount: -netAmt,         // negative ex-tax face value (for sales reporting)
      taxAmount: -taxAmount,   // negative tax amount
      total: -totalAmt,        // negative GROSS face value (matches QBO TotalAmt)
      paid: 0,                 // not applicable for credit memos
      qboBalance: -balance,    // negative GROSS unapplied balance (matches QBO.Balance)
      qboCustomerId: cm.CustomerRef?.value,
      qboSyncedAt: new Date(),
      updatedAt: new Date(),
      paymentStatus: (balance === 0 ? "Paid" : "Unpaid") as "Paid" | "Unpaid",
    };

    const existing = ledgerInvByNumber.get(creditNumber) || ledgerInvByQboId.get(`CM-${cm.Id}`);
    if (existing) {
      // Update existing — applies the gross-balance fix to historical CMs on next sync.
      creditsToUpdate.push({ id: existing.id, data: cmFields });
    } else {
      creditsToInsert.push({
        orgId,
        invoiceNumber: creditNumber,
        customerId: cust.id,
        projectId: cmProjectId,
        invoiceDate: cm.TxnDate || new Date().toISOString().slice(0, 10),
        dueDate: cm.TxnDate || new Date().toISOString().slice(0, 10),
        currency: cust.currency || "EUR",
        ...cmFields,       // includes paymentStatus derived from balance
        paymentTerms: 0,
        collectionStage: "Credit Memo",
        collectionOwnerId: userId,
        qboId: `CM-${cm.Id}`,
        txnType: "CreditMemo",
        notes: `Credit memo from QBO — ${cm.DocNumber || cm.Id}`,
      });
      results.creditsCreated++;
    }
  }
  if (creditsToInsert.length > 0) await db.insert(invoices).values(creditsToInsert);
  if (creditsToUpdate.length > 0) {
    for (let i = 0; i < creditsToUpdate.length; i += 50) {
      const chunk = creditsToUpdate.slice(i, i + 50);
      await Promise.all(chunk.map(({ id, data }) =>
        db.update(invoices).set(data).where(eq(invoices.id, id))
      ));
    }
  }

  // STEP 7b: Backfill paidAt on invoices settled via direct CM application.
  //
  // When a user applies a Credit Memo directly to an Invoice in QBO (without a
  // cash Payment entity), QBO records the link as a LinkedTxn entry on the CM.
  // Our payment sync (STEP E) only processes LinkedTxn on Payment objects, so
  // these direct CM applications produce no payment_applications row. The aging
  // engine then has no way to determine WHEN the invoice was settled for
  // historical AR reconstruction — it falls back to treating it as closed on
  // ALL historical dates (conservative, but imprecise).
  //
  // Fix: for every CM that is fully applied (balance === 0) and has a LinkedTxn
  // pointing to an Invoice, set paidAt = cm.TxnDate on the linked invoice if
  // paidAt is currently null. This gives the aging engine an accurate closure
  // date without requiring a schema change.
  {
    const cmPaidAtUpdates: Array<{ id: string; paidAt: string }> = [];
    for (const cm of openCredits) {
      if (!cm.LinkedTxn || !cm.TxnDate) continue;
      const balance = parseFloat(cm.Balance) || 0;
      if (balance > 0.005) continue; // CM still has unapplied balance — skip

      for (const lt of (cm.LinkedTxn as any[])) {
        if (lt.TxnType !== "Invoice" || !lt.TxnId) continue;
        const linkedInv = ledgerInvByQboId.get(lt.TxnId);
        if (!linkedInv) continue;
        if (linkedInv.paidAt) continue; // already has a closure date — don't overwrite
        if (linkedInv.paymentStatus !== "Paid") continue; // only touch definitively-paid invoices
        cmPaidAtUpdates.push({ id: linkedInv.id, paidAt: cm.TxnDate });
      }
    }
    if (cmPaidAtUpdates.length > 0) {
      await runBatched(cmPaidAtUpdates, ({ id, paidAt }) =>
          db.update(invoices)
            .set({ paidAt, updatedAt: new Date() })
            .where(and(eq(invoices.id, id), eq(invoices.orgId, orgId)))
      );
      console.log(`QBO sync: backfilled paidAt on ${cmPaidAtUpdates.length} CM-applied invoice(s) for org ${orgId}`);
    }
  }

  // STEP 7.5: Sync paid invoices (Balance = 0) for sales history and DSO calculation
  // allInvoicesForClose is already in memory — no extra QBO API calls needed
  const paidQboInvoices = allInvoicesForClose.filter((qi: any) => parseFloat(qi.Balance) === 0 && qi.Id);

  const paidToInsert: any[] = [];
  const paidToUpdate: { id: string; data: any }[] = [];

  for (const qi of paidQboInvoices) {
    const existing = ledgerInvByQboId.get(qi.Id);
    const paidTax   = parseFloat(qi.TxnTaxDetail?.TotalTax) || 0;
    const paidTotal = parseFloat(qi.TotalAmt) || 0;
    const paidNet   = Math.max(0, paidTotal - paidTax); // Net ex tax
    const invoiceNumber = qi.DocNumber || `QBO-INV-${qi.Id}`;
    const billingEmail  = buildBillingEmails(qi);

    // Prefer payment TxnDate; fall back to most recent LinkedTxn date on the
    // invoice itself (covers CM applications, JE write-offs, direct adjustments).
    const qboPaidAt = paymentDateByInvId.get(qi.Id)
      || linkedTxnDateByInvId.get(qi.Id)
      || null;

    const paidLineItems = (qi.Line || [])
      .filter((l: any) => l.DetailType === "SalesItemLineDetail" && l.Amount > 0)
      .map((l: any) => ({
        description: l.Description || l.SalesItemLineDetail?.ItemRef?.name || "",
        qty: l.SalesItemLineDetail?.Qty ?? 1,
        unitPrice: l.SalesItemLineDetail?.UnitPrice ?? l.Amount,
        amount: l.Amount,
      }));
    const paidData = {
      total:         paidTotal,
      amount:        paidNet,   // Net ex tax — used for DSO & sales reports
      taxAmount:     paidTax,
      paid:          paidTotal,
      qboBalance:    0,
      qboSyncedAt:   new Date(),
      paymentStatus: "Paid" as const,
      collectionStage: "Closed",
      billingEmail,
      lineItems:     paidLineItems,
      source:        "qbo" as const,
      updatedAt:     new Date(),
      ...(qboPaidAt ? { paidAt: qboPaidAt } : {}),
    };

    if (existing) {
      // Update financials if not yet paid, OR if paidAt is missing (backfill)
      const needsUpdate = existing.paymentStatus !== "Paid" || (!existing.paidAt && qboPaidAt);
      if (needsUpdate) {
        const updateData = existing.paymentStatus !== "Paid"
          ? paidData  // full update
          : { paidAt: qboPaidAt, updatedAt: new Date() }; // backfill paidAt only
        paidToUpdate.push({ id: existing.id, data: updateData });
        results.paidSynced++;
      }
    } else {
      // Brand-new paid invoice — insert it for sales history
      const tlId = topLevelId(qi.CustomerRef?.value, custMap);
      const cust = freshCustByQboId.get(tlId) || freshCustByCode.get(`QBO-${tlId}`);
      if (!cust) continue;

      let projectId: string | null = null;
      const directQboCust = custMap.get(qi.CustomerRef?.value);
      if (directQboCust?.ParentRef) {
        const proj = freshProjByQboId.get(qi.CustomerRef.value) || freshProjByCode.get(`QBO-PROJ-${qi.CustomerRef.value}`);
        if (proj) projectId = proj.id;
      }

      paidToInsert.push({
        orgId,
        invoiceNumber,
        customerId:        cust.id,
        projectId,
        invoiceDate:       qi.TxnDate || new Date().toISOString().slice(0, 10),
        dueDate:           qi.DueDate || qi.TxnDate || new Date().toISOString().slice(0, 10),
        currency:          cust.currency || "EUR",
        paymentTerms:      cust.paymentTerms || 30,
        collectionOwnerId: userId,
        qboId:             qi.Id,
        qboCustomerId:     qi.CustomerRef?.value,
        txnType:           "Invoice",
        ...paidData,
      });
      results.paidSynced++;
    }
  }

  if (paidToInsert.length > 0) {
    for (let i = 0; i < paidToInsert.length; i += 50)
      await db.insert(invoices).values(paidToInsert.slice(i, i + 50));
  }
  if (paidToUpdate.length > 0) {
    await runBatched(paidToUpdate, ({ id, data }) =>
      db.update(invoices).set(data).where(eq(invoices.id, id)));
  }

  // STEP 7.6: Persist Payments + Applications + Refund Receipts
  // (Phase 1 of event-sourced AR: store every transaction that hits AR
  // so historical AR aging and true DSO can be computed.)
  // FAIL-SOFT: any error here logs + sets a flag and continues — sync must not
  // be blocked by event-store failures (e.g. migration not yet applied).
  try {
    // Refresh ledger state for FK resolution (we may have just inserted new invoices)
    const freshCustomers = await db.select({ id: customers.id, qboId: customers.qboId })
      .from(customers).where(eq(customers.orgId, orgId));
    const freshInvoices = await db.select({ id: invoices.id, qboId: invoices.qboId })
      .from(invoices).where(eq(invoices.orgId, orgId));
    const custByQboId = new Map(freshCustomers.filter(c => c.qboId).map(c => [c.qboId!, c.id]));
    const invByQboId = new Map(freshInvoices.filter(i => i.qboId).map(i => [i.qboId!, i.id]));
    // Credit memos are stored in `invoices` with qboId prefixed `CM-`
    const cmByRawId = creditMemoIndex(freshInvoices);

    // ----- PAYMENTS -----
    let paymentsCreated = 0;
    let paymentsUpdated = 0;
    let appsCreated = 0;

    // Pre-load existing payments so we can do upsert manually
    const existingPayments = await db
      .select({ id: payments.id, qboId: payments.qboId })
      .from(payments)
      .where(eq(payments.orgId, orgId));
    const existingPayByQboId = new Map(
      existingPayments.filter(p => p.qboId).map(p => [p.qboId!, p.id])
    );

    let paymentsSkipped = 0;
    let zeroPaymentApps = 0; // count of applications skipped because payment.TotalAmt = 0
    const paymentErrors: Array<{ qboId: string; reason: string }> = [];

    // STEP A: Categorise payments into insert vs update — no DB calls in the loop
    const toInsert: any[] = [];
    const toUpdate: Array<{ id: string; data: any }> = [];

    for (const qpay of allQboPayments) {
      try {
        const mapped = paymentRowFromQbo(orgId, qpay, custByQboId);
        if (mapped.ok === false) { paymentsSkipped++; paymentErrors.push({ qboId: mapped.qboId, reason: mapped.reason }); continue; }
        const payload = mapped.row;

        const existingId = existingPayByQboId.get(qpay.Id);
        if (existingId) { toUpdate.push({ id: existingId, data: payload }); }
        else            { toInsert.push(payload); }
      } catch (e: any) {
        paymentsSkipped++;
        paymentErrors.push({ qboId: qpay.Id || "?", reason: e?.message || String(e) });
      }
    }

    // STEP B: Bulk insert new payments (chunks of 100)
    for (let i = 0; i < toInsert.length; i += 100) {
      try {
        await db.insert(payments).values(toInsert.slice(i, i + 100));
        paymentsCreated += Math.min(100, toInsert.length - i);
      } catch (e: any) {
        // Fall back to per-row insert so one bad row in the chunk doesn't lose 100
        for (const row of toInsert.slice(i, i + 100)) {
          try { await db.insert(payments).values(row); paymentsCreated++; }
          catch (err: any) {
            paymentsSkipped++;
            paymentErrors.push({ qboId: row.qboId, reason: err?.message || String(err) });
          }
        }
      }
    }

    // STEP C: Bulk update existing payments in parallel (with chunking to avoid connection pool exhaustion)
    for (let i = 0; i < toUpdate.length; i += 50) {
      const chunk = toUpdate.slice(i, i + 50);
      await Promise.all(chunk.map(({ id, data }) =>
        db.update(payments).set(data).where(eq(payments.id, id))
          .then(() => { paymentsUpdated++; })
          .catch((err: any) => {
            paymentsSkipped++;
            paymentErrors.push({ qboId: data.qboId, reason: err?.message || String(err) });
          })
      ));
    }

    // STEP D: Re-fetch all payments to get current IDs (for application FKs)
    const allPaymentsNow = await db
      .select({ id: payments.id, qboId: payments.qboId })
      .from(payments)
      .where(eq(payments.orgId, orgId));
    const paymentIdByQboId = new Map(allPaymentsNow.filter(p => p.qboId).map(p => [p.qboId!, p.id]));
    const allPaymentDbIds = allPaymentsNow.map(p => p.id);

    // STEP E: Build all applications across all payments — pure JS, no DB calls
    // The mapping (and why zero-amount payments keep their applications) is in
    // lib/qbo/payment-mapping.ts, shared with the webhook path.
    const allApps: any[] = [];
    for (const qpay of allQboPayments) {
      const paymentRowId = paymentIdByQboId.get(qpay.Id);
      if (!paymentRowId) continue;
      allApps.push(...applicationsFromQboPayment(orgId, paymentRowId, qpay, invByQboId, cmByRawId));
    }
    if (zeroPaymentApps > 0) {
      console.log(`QBO sync: skipped ${zeroPaymentApps} application(s) from JE-backed zero-amount payments (CM-backed zero-payments were retained)`);
    }

    // STEP F: Wipe and re-insert applications for these payments (idempotent).
    // IMPORTANT: always scope deletes to the current org via paymentId AND
    // orgId. Without the orgId guard a paymentId collision between orgs
    // (extremely unlikely but possible with UUIDs) could corrupt another org's
    // payment applications.
    if (allPaymentDbIds.length > 0) {
      // chunk the delete to avoid hitting parameter limits
      for (let i = 0; i < allPaymentDbIds.length; i += 500) {
        await db.delete(paymentApplications)
          .where(and(
            eq(paymentApplications.orgId, orgId),
            inArray(paymentApplications.paymentId, allPaymentDbIds.slice(i, i + 500)),
          ));
      }
    }
    for (let i = 0; i < allApps.length; i += 200) {
      try {
        await db.insert(paymentApplications).values(allApps.slice(i, i + 200));
        appsCreated += Math.min(200, allApps.length - i);
      } catch (e: any) {
        // Per-row fallback for app inserts
        for (const app of allApps.slice(i, i + 200)) {
          try { await db.insert(paymentApplications).values(app); appsCreated++; } catch {}
        }
      }
    }

    if (paymentsSkipped > 0) {
      console.warn(
        `QBO sync: skipped ${paymentsSkipped} payment(s). First 10 errors:`,
        paymentErrors.slice(0, 10)
      );
    }

    // ----- REFUND RECEIPTS -----
    let refundsCreated = 0;
    let refundsUpdated = 0;

    const existingRefunds = await db
      .select({ id: refundReceipts.id, qboId: refundReceipts.qboId })
      .from(refundReceipts)
      .where(eq(refundReceipts.orgId, orgId));
    const existingRefundByQboId = new Map(
      existingRefunds.filter(r => r.qboId).map(r => [r.qboId!, r.id])
    );

    let refundsSkipped = 0;
    const refundsToInsert: any[] = [];
    const refundsToUpdate: Array<{ id: string; data: any }> = [];

    for (const qref of allQboRefundReceipts) {
      try {
        if (!qref.Id || !qref.TxnDate) { refundsSkipped++; continue; }
        const qboCustId = qref.CustomerRef?.value as string | undefined;
        const customerId = qboCustId ? (custByQboId.get(qboCustId) ?? null) : null;
        const payload = {
          orgId,
          qboId:                  qref.Id,
          customerId,
          qboCustomerId:          qboCustId ?? null,
          txnDate:                qref.TxnDate,
          totalAmount:            parseFloat(qref.TotalAmt) || 0,
          currency:               qref.CurrencyRef?.value || "EUR",
          paymentMethod:          qref.PaymentMethodRef?.name || null,
          refundFromAccountId:    qref.DepositToAccountRef?.value || null,
          refundFromAccountName:  qref.DepositToAccountRef?.name || null,
          privateNote:            qref.PrivateNote || null,
          qboSyncedAt:            new Date(),
          updatedAt:              new Date(),
        };

        const existingId = existingRefundByQboId.get(qref.Id);
        if (existingId) refundsToUpdate.push({ id: existingId, data: payload });
        else            refundsToInsert.push(payload);
      } catch {
        refundsSkipped++;
      }
    }

    for (let i = 0; i < refundsToInsert.length; i += 100) {
      try {
        await db.insert(refundReceipts).values(refundsToInsert.slice(i, i + 100));
        refundsCreated += Math.min(100, refundsToInsert.length - i);
      } catch {
        for (const r of refundsToInsert.slice(i, i + 100)) {
          try { await db.insert(refundReceipts).values(r); refundsCreated++; } catch { refundsSkipped++; }
        }
      }
    }
    for (let i = 0; i < refundsToUpdate.length; i += 50) {
      await Promise.all(refundsToUpdate.slice(i, i + 50).map(({ id, data }) =>
        db.update(refundReceipts).set(data).where(eq(refundReceipts.id, id))
          .then(() => { refundsUpdated++; })
          .catch(() => { refundsSkipped++; })
      ));
    }

    // ----- JOURNAL ENTRY AR LINES -----
    // Walk every JournalEntry, extract lines posting to the AR account,
    // and persist as journal_entry_ar_lines. These are critical for accurate
    // customer AR aging (audit adjustments, write-offs, inter-co transfers).
    let jeLinesCreated = 0, jeLinesUpdated = 0, jeLinesSkipped = 0;
    if (arAccountIds.size > 0) {
      // Pre-load existing AR JE lines for upsert
      const existing = await db
        .select({ id: journalEntryArLines.id, qboJournalId: journalEntryArLines.qboJournalId, qboLineId: journalEntryArLines.qboLineId })
        .from(journalEntryArLines)
        .where(eq(journalEntryArLines.orgId, orgId));
      const existingKey = (jid: string, lid: string | null) => `${jid}|${lid ?? ""}`;
      const existingMap = new Map(existing.map(r => [existingKey(r.qboJournalId, r.qboLineId), r.id]));

      const toInsert: any[] = [];
      const toUpdate: Array<{ id: string; data: any }> = [];

      for (const je of allQboJournalEntries) {
        try {
          if (!je.Id || !je.TxnDate) { jeLinesSkipped++; continue; }
          for (const line of (je.Line || [])) {
            const detail = line.JournalEntryLineDetail;
            if (!detail) continue;
            const accountId = String(detail.AccountRef?.value || "");
            if (!arAccountIds.has(accountId)) continue; // not an AR line — skip

            const lineId = line.Id || null;
            const postingType = detail.PostingType as string; // 'Debit' or 'Credit'
            const rawAmount = parseFloat(line.Amount) || 0;
            // Signed amount: Debit AR = +ve (increases customer balance);
            // Credit AR = -ve (decreases / writes off)
            const signedAmount = postingType === "Credit" ? -rawAmount : rawAmount;

            // Customer reference (only AR lines should have an Entity, but be defensive)
            const entityRef = detail.Entity?.EntityRef;
            const qboCustId = entityRef?.value ? String(entityRef.value) : null;
            const customerId = qboCustId ? (custByQboId.get(qboCustId) ?? null) : null;

            const data = {
              orgId,
              qboJournalId: String(je.Id),
              qboLineId: lineId,
              docNumber: je.DocNumber || null,
              customerId,
              qboCustomerId: qboCustId,
              accountId,
              accountName: arAccountNameById.get(accountId) || null,
              txnDate: je.TxnDate,
              amount: signedAmount,
              currency: je.CurrencyRef?.value || "EUR",
              exchangeRate: je.ExchangeRate ? parseFloat(je.ExchangeRate) : null,
              description: line.Description || je.PrivateNote || null,
              voided: false,
              qboSyncedAt: new Date(),
              updatedAt: new Date(),
            };

            const existingId = existingMap.get(existingKey(data.qboJournalId, data.qboLineId));
            if (existingId) toUpdate.push({ id: existingId, data });
            else            toInsert.push(data);
          }
        } catch (e: any) {
          jeLinesSkipped++;
          console.warn(`JE ${je.Id || "?"}: ${e?.message || e}`);
        }
      }

      // Bulk insert
      for (let i = 0; i < toInsert.length; i += 100) {
        try {
          await db.insert(journalEntryArLines).values(toInsert.slice(i, i + 100));
          jeLinesCreated += Math.min(100, toInsert.length - i);
        } catch {
          for (const row of toInsert.slice(i, i + 100)) {
            try { await db.insert(journalEntryArLines).values(row); jeLinesCreated++; }
            catch { jeLinesSkipped++; }
          }
        }
      }
      // Parallel updates
      for (let i = 0; i < toUpdate.length; i += 50) {
        await Promise.all(toUpdate.slice(i, i + 50).map(({ id, data }) =>
          db.update(journalEntryArLines).set(data).where(eq(journalEntryArLines.id, id))
            .then(() => { jeLinesUpdated++; })
            .catch(() => { jeLinesSkipped++; })
        ));
      }
    }

    // ----- DEPOSITS (AR-affecting lines) -----
    // A QBO Deposit transaction can include lines that post directly to the
    // AR account for a customer — typical for recording overpayments or
    // funds received without a matching Payment. Mirror the JE pattern:
    // one row per Deposit.Line where AccountRef matches an AR account.
    let depositsCreated = 0, depositsUpdated = 0, depositsSkipped = 0;
    if (arAccountIds.size > 0) {
      const existingDeps = await db
        .select({ id: deposits.id, qboId: deposits.qboId, qboLineId: deposits.qboLineId })
        .from(deposits)
        .where(eq(deposits.orgId, orgId));
      const depKey = (jid: string, lid: string | null) => `${jid}|${lid ?? ""}`;
      const existingDepMap = new Map(existingDeps.map(r => [depKey(r.qboId, r.qboLineId), r.id]));

      const depsToInsert: any[] = [];
      const depsToUpdate: Array<{ id: string; data: any }> = [];

      for (const dep of allQboDeposits) {
        try {
          if (!dep.Id || !dep.TxnDate) { depositsSkipped++; continue; }
          for (const line of (dep.Line || [])) {
            const detail = line.DepositLineDetail;
            if (!detail) continue;
            const accountId = String(detail.AccountRef?.value || "");
            if (!arAccountIds.has(accountId)) continue; // not an AR line — skip

            const lineId = line.Id || null;
            // For a Deposit, the offset to the deposit-into account is a CREDIT
            // to whatever account is in DepositLineDetail.AccountRef. So a line
            // hitting AR is reducing AR — store as negative (customer credit).
            const rawAmount = parseFloat(line.Amount) || 0;
            const signedAmount = -Math.abs(rawAmount);

            // Customer reference on the deposit line
            const entityRef = detail.Entity;
            const qboCustId =
              entityRef?.value ? String(entityRef.value)
              : entityRef?.EntityRef?.value ? String(entityRef.EntityRef.value)
              : null;
            const customerId = qboCustId ? (custByQboId.get(qboCustId) ?? null) : null;

            const data = {
              orgId,
              qboId:         String(dep.Id),
              qboLineId:     lineId,
              customerId,
              qboCustomerId: qboCustId,
              accountId,
              accountName:   arAccountNameById.get(accountId) || null,
              txnDate:       dep.TxnDate,
              amount:        signedAmount,
              currency:      dep.CurrencyRef?.value || "EUR",
              txnSource:     "Deposit" as const,
              description:   line.Description || null,
              privateNote:   dep.PrivateNote || null,
              qboSyncedAt:   new Date(),
              updatedAt:     new Date(),
            };

            const existingId = existingDepMap.get(depKey(data.qboId, data.qboLineId));
            if (existingId) depsToUpdate.push({ id: existingId, data });
            else            depsToInsert.push(data);
          }
        } catch (e: any) {
          depositsSkipped++;
          console.warn(`Deposit ${dep.Id || "?"}: ${e?.message || e}`);
        }
      }

      for (let i = 0; i < depsToInsert.length; i += 100) {
        try {
          await db.insert(deposits).values(depsToInsert.slice(i, i + 100));
          depositsCreated += Math.min(100, depsToInsert.length - i);
        } catch {
          for (const row of depsToInsert.slice(i, i + 100)) {
            try { await db.insert(deposits).values(row); depositsCreated++; }
            catch { depositsSkipped++; }
          }
        }
      }
      for (let i = 0; i < depsToUpdate.length; i += 50) {
        await Promise.all(depsToUpdate.slice(i, i + 50).map(({ id, data }) =>
          db.update(deposits).set(data).where(eq(deposits.id, id))
            .then(() => { depositsUpdated++; })
            .catch(() => { depositsSkipped++; })
        ));
      }
    }
    (results as any).depositsCreated = depositsCreated;
    (results as any).depositsUpdated = depositsUpdated;
    (results as any).depositsSkipped = depositsSkipped;

    // ── Purchase (Cheque Expense) AR lines ────────────────────────────────
    // A Purchase line with AccountBasedExpenseLineDetail.AccountRef pointing at
    // an AR account is a DEBIT to AR — the opposite sign to a Deposit credit.
    // We store these in the same deposits table (which already handles signed
    // AR lines) with a POSITIVE amount so they correctly offset any Deposit
    // credits that landed on the same customer.
    let purchasesCreated = 0, purchasesUpdated = 0, purchasesSkipped = 0;
    if (arAccountIds.size > 0) {
      const purToInsert: any[] = [];
      const purToUpdate: Array<{ id: string; data: any }> = [];

      // Re-use the existing deposit map — Purchase.Id is distinct from Deposit.Id
      // so no collision with existing rows.
      const existingDepIds = await db
        .select({ id: deposits.id, qboId: deposits.qboId, qboLineId: deposits.qboLineId })
        .from(deposits)
        .where(eq(deposits.orgId, orgId));
      const existingPurMap = new Map(
        existingDepIds.map(r => [`${r.qboId}|${r.qboLineId ?? ""}`, r.id])
      );

      for (const pur of allQboPurchases) {
        try {
          if (!pur.Id || !pur.TxnDate) { purchasesSkipped++; continue; }
          for (const line of (pur.Line || [])) {
            if (line.DetailType !== "AccountBasedExpenseLineDetail") continue;
            const detail = line.AccountBasedExpenseLineDetail;
            if (!detail) continue;
            const accountId = String(detail.AccountRef?.value || "");
            if (!arAccountIds.has(accountId)) continue; // not an AR line

            const lineId  = line.Id || null;
            // Purchase debits AR → positive amount (increases customer balance /
            // clears a credit that a prior Deposit left on the account).
            const rawAmount    = parseFloat(line.Amount) || 0;
            const signedAmount = +Math.abs(rawAmount);

            const qboCustId  = detail.CustomerRef?.value ? String(detail.CustomerRef.value) : null;
            const customerId = qboCustId ? (custByQboId.get(qboCustId) ?? null) : null;

            const data = {
              orgId,
              qboId:         String(pur.Id),
              qboLineId:     lineId,
              customerId,
              qboCustomerId: qboCustId,
              accountId,
              accountName:   arAccountNameById.get(accountId) || null,
              txnDate:       pur.TxnDate,
              amount:        signedAmount,   // POSITIVE — debit to AR
              currency:      pur.CurrencyRef?.value || "EUR",
              txnSource:     "Purchase" as const,
              description:   line.Description || `Purchase AR line (${pur.PaymentType || "Check"})`,
              privateNote:   pur.PrivateNote || null,
              qboSyncedAt:   new Date(),
              updatedAt:     new Date(),
            };

            const key = `${data.qboId}|${data.qboLineId ?? ""}`;
            const existingId = existingPurMap.get(key);
            if (existingId) purToUpdate.push({ id: existingId, data });
            else            purToInsert.push(data);
          }
        } catch (e: any) {
          purchasesSkipped++;
          console.warn(`Purchase ${pur.Id || "?"}: ${e?.message || e}`);
        }
      }

      for (let i = 0; i < purToInsert.length; i += 100) {
        try {
          await db.insert(deposits).values(purToInsert.slice(i, i + 100));
          purchasesCreated += Math.min(100, purToInsert.length - i);
        } catch {
          for (const row of purToInsert.slice(i, i + 100)) {
            try { await db.insert(deposits).values(row); purchasesCreated++; }
            catch { purchasesSkipped++; }
          }
        }
      }
      await runBatched(purToUpdate, ({ id, data }) =>
        db.update(deposits).set(data).where(eq(deposits.id, id))
          .then(() => { purchasesUpdated++; })
          .catch(() => { purchasesSkipped++; }));
    }
    (results as any).purchasesCreated = purchasesCreated;
    (results as any).purchasesUpdated = purchasesUpdated;
    (results as any).purchasesSkipped = purchasesSkipped;

    (results as any).paymentsCreated = paymentsCreated;
    (results as any).paymentsUpdated = paymentsUpdated;
    (results as any).paymentApplicationsCreated = appsCreated;
    (results as any).paymentsSkipped = paymentsSkipped;
    (results as any).zeroPaymentAppsSkipped = zeroPaymentApps;
    (results as any).refundsCreated = refundsCreated;
    (results as any).refundsUpdated = refundsUpdated;
    (results as any).refundsSkipped = refundsSkipped;
    (results as any).jeArLinesCreated = jeLinesCreated;
    (results as any).jeArLinesUpdated = jeLinesUpdated;
    (results as any).jeArLinesSkipped = jeLinesSkipped;

    console.log(
      `QBO sync: persisted payments (${paymentsCreated} new, ${paymentsUpdated} updated, ${appsCreated} applications, ${paymentsSkipped} skipped), ` +
      `refunds (${refundsCreated} new, ${refundsUpdated} updated, ${refundsSkipped} skipped), ` +
      `JE AR lines (${jeLinesCreated} new, ${jeLinesUpdated} updated, ${jeLinesSkipped} skipped), ` +
      `purchase AR lines (${purchasesCreated} new, ${purchasesUpdated} updated, ${purchasesSkipped} skipped) for org ${orgId}`
    );
  } catch (e: any) {
    // Most likely cause: migration `db/migration-payments.sql` not yet applied.
    // Surface a clear warning but let the rest of the sync (invoices, customers,
    // aging, reconciliation) complete normally.
    const msg = e?.message || String(e);
    console.warn(`QBO sync STEP 7.6 (payments persistence) skipped due to error: ${msg}`);
    (results as any).paymentsCreated = 0;
    (results as any).paymentsUpdated = 0;
    (results as any).paymentApplicationsCreated = 0;
    (results as any).refundsCreated = 0;
    (results as any).refundsUpdated = 0;
    (results as any).paymentsPersistenceError = msg;
  }

  // STEP 8: Auto-close fully paid invoices
  const paidQboIds = new Set(
    allInvoicesForClose
      .filter((i: any) => parseFloat(i.Balance) === 0)
      .map((i: any) => i.Id)
  );

  const toClose = allLedgerInvoices.filter(
    (inv) =>
      inv.qboId &&
      !inv.qboId.startsWith("CM-") &&
      inv.paymentStatus !== "Paid" &&
      inv.collectionStage !== "Closed" &&
      paidQboIds.has(inv.qboId) &&
      // Never re-close an invoice that was just reopened in this same sync run
      !reopenedInThisRun.has(inv.id)
  );

  if (toClose.length > 0) {
    await runBatched(toClose, (inv) =>
      db
        .update(invoices)
        .set({
          paymentStatus: "Paid",
          collectionStage: "Closed",
          paid: inv.total,
          qboBalance: 0,
          qboSyncedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(invoices.id, inv.id)));
    results.invoicesClosed = toClose.length;
  }

  // STEP 8c: Self-heal historical mislabels — DB-only, no QBO calls.
  // Any invoice whose stored open balance is already zero but still isn't marked
  // Paid (e.g. settled by a credit note in the past and never re-fetched on an
  // incremental sync). Balance is the source of truth, so mark it Paid/Closed.
  // This makes even an incremental "Sync now" correct these records.
  {
    const healed = await db.update(invoices)
      .set({ paymentStatus: "Paid", collectionStage: "Closed", updatedAt: new Date() })
      .where(and(
        eq(invoices.orgId, orgId),
        ne(invoices.txnType, "CreditMemo"),
        ne(invoices.paymentStatus, "Paid"),
        lte(invoices.qboBalance, 0.005),   // NULL balances are excluded (SQL NULL <= x is false)
      ))
      .returning({ id: invoices.id });
    (results as any).invoicesHealed = healed.length;
  }

  // STEP 8b: Auto-mark customers and projects Inactive when they have no open AR
  // A customer/project with zero open invoices (and no unapplied CMs) has nothing
  // left to collect — mark Inactive so they drop out of the active collections view.
  {
    const allCurrentInvoices = await db.select({
      customerId: invoices.customerId,
      projectId: invoices.projectId,
      paymentStatus: invoices.paymentStatus,
      collectionStage: invoices.collectionStage,
      txnType: invoices.txnType,
      qboBalance: invoices.qboBalance,
    }).from(invoices).where(eq(invoices.orgId, orgId));

    // Build sets of customer/project IDs that still have open AR
    const activeCustomerIds = new Set<string>();
    const activeProjectIds  = new Set<string>();
    for (const inv of allCurrentInvoices) {
      const isOpen = inv.txnType !== "CreditMemo"
        ? inv.paymentStatus !== "Paid" && inv.collectionStage !== "Closed"
        : (inv.qboBalance ?? 0) < 0; // unapplied CM
      if (isOpen) {
        if (inv.customerId) activeCustomerIds.add(inv.customerId);
        if (inv.projectId)  activeProjectIds.add(inv.projectId);
      }
    }

    // Customers currently Active but with no open AR → Inactive
    const activeCustomers = await db.select({ id: customers.id })
      .from(customers)
      .where(eq(customers.orgId, orgId));
    const customersToDeactivate = activeCustomers
      .filter(c => c.id && !activeCustomerIds.has(c.id));
    if (customersToDeactivate.length > 0) {
      await db.update(customers)
        .set({ status: "Inactive", updatedAt: new Date() })
        .where(and(
          eq(customers.orgId, orgId),
          inArray(customers.id, customersToDeactivate.map(c => c.id)),
        ));
    }

    // Projects currently Active but with no open AR → Inactive
    const activeProjects = await db.select({ id: projects.id })
      .from(projects)
      .where(eq(projects.orgId, orgId));
    const projectsToDeactivate = activeProjects
      .filter(p => p.id && !activeProjectIds.has(p.id));
    if (projectsToDeactivate.length > 0) {
      await db.update(projects)
        .set({ status: "Inactive", updatedAt: new Date() })
        .where(and(
          eq(projects.orgId, orgId),
          inArray(projects.id, projectsToDeactivate.map(p => p.id)),
        ));
    }
  }

  // STEP 8c: Auto-backfill paidAt for historical paid invoices
  // The regular sync only updates paidAt on invoices it actively processes.
  // Historical paid invoices (already Paid in our ledger with paidAt = NULL)
  // are not re-fetched, so they stay un-backfilled. Run a small pass here
  // using the paymentDateByInvId map we already built earlier in this sync.
  {
    const unpopulated = await db
      .select({ id: invoices.id, qboId: invoices.qboId })
      .from(invoices)
      .where(and(
        eq(invoices.orgId, orgId),
        eq(invoices.paymentStatus, "Paid"),
        isNull(invoices.paidAt),
      ));

    let backfilled = 0;
    for (const inv of unpopulated) {
      const paidDate = inv.qboId
        ? (paymentDateByInvId.get(inv.qboId) || linkedTxnDateByInvId.get(inv.qboId))
        : undefined;
      if (!paidDate) continue;
      await db.update(invoices)
        .set({ paidAt: paidDate, updatedAt: new Date() })
        .where(and(eq(invoices.id, inv.id), eq(invoices.orgId, orgId)));
      backfilled++;
    }
    if (backfilled > 0) {
      console.log(`QBO sync: auto-backfilled paidAt on ${backfilled} historical invoice(s) for org ${orgId}`);
    }
    (results as any).paidAtBackfilled = backfilled;
  }

  // STEP 9: Reconciliation totals — scoped to THIS org only
  const currentInvoices = await db.select().from(invoices).where(eq(invoices.orgId, orgId));
  results.ledgerTotalAR = currentInvoices
    .filter(
      (i) =>
        i.txnType !== "CreditMemo" &&
        i.paymentStatus !== "Paid" &&
        i.collectionStage !== "Closed"
    )
    .reduce((s, i) => s + (i.total - (i.paid || 0)), 0);

  // On an INCREMENTAL run `openInvoices` is only what changed since the last sync,
  // so the STEP 6 sum was "balance of today's changes" — €0 to €872k against a
  // €2.9m ledger, a meaningless ~€2.9m "difference" in every daily log (reported
  // by EDC). The full-sync figure is the sum of QBO's open balances, which after
  // this sync is exactly what is mirrored in qbo_balance; use that instead, so
  // the log compares like with like on every run.
  if (isIncremental) {
    results.qboTotalAR = currentInvoices
      .filter((i) => i.txnType !== "CreditMemo" && !i.deletedAt && i.qboId && (i.qboBalance ?? 0) > 0)
      .reduce((s, i) => s + (i.qboBalance ?? 0), 0);
  }
  results.difference = Math.abs(results.qboTotalAR - results.ledgerTotalAR);

  // STEP 10: Write sync log
  await db.insert(qboSyncLog).values({
    userId,
    orgId,
    status: "success",
    qboTotalAR: results.qboTotalAR,
    ledgerTotalAR: results.ledgerTotalAR,
    difference: results.difference,
    customersCreated: results.customers,
    invoicesCreated: results.invoicesCreated,
    invoicesUpdated: results.invoicesUpdated,
    invoicesClosed: results.invoicesClosed,
    creditsCreated: results.creditsCreated,
    durationMs: Date.now() - startTime,
  });

  // Data points mapping: assign reps/regions from what this sync just captured. A no-op for an
  // organisation without a mapping, and it never fails the sync.
  await resolveOrgQuietly(orgId);

  return results;
}

// ============================================================
// TARGETED SYNC — webhook only, fast (fetches specific entities)
// ============================================================
export type QboEntityChange = {
  name: string;      // "Invoice" | "Payment" | "CreditMemo" | "Customer" | "RefundReceipt"
  id: string;        // QBO entity ID
  operation: string; // "Create" | "Update" | "Delete" | "Void" | "Merge"
  deletedId?: string; // Merge only — the QBO ID of the record that was absorbed/deleted
};

/**
 * Write the payments a webhook announced, and what each one settles, into
 * `payments` / `payment_applications`. Before this the webhook only refreshed
 * the invoices a payment paid, so the payment row itself appeared only at the
 * nightly sync. Same mapping as STEP 7.6 (lib/qbo/payment-mapping.ts).
 *
 * Fail-soft like STEP 7.6: the invoice refresh that ran before this is what
 * keeps AR right, and the nightly sync rewrites these rows anyway, so a failure
 * here is logged loudly rather than failing the whole webhook.
 */
async function persistWebhookPayments(orgId: string, qboPayments: any[]): Promise<void> {
  try {
    const rows = qboPayments.flatMap((p) => {
      const m = paymentRowFromQbo(orgId, p, new Map());
      if (m.ok === false) { console.warn(`QBO webhook: payment ${m.qboId} not stored: ${m.reason}`); return []; }
      return [{ qpay: p, row: m.row }];
    });
    if (rows.length === 0) return;

    // Only the customers and documents these payments name — not the whole org.
    const custQboIds = [...new Set(rows.map((r) => r.row.qboCustomerId).filter((x): x is string => !!x))];
    const custByQboId = new Map<string, string>();
    if (custQboIds.length > 0) {
      const cs = await db.select({ id: customers.id, qboId: customers.qboId }).from(customers)
        .where(and(eq(customers.orgId, orgId), inArray(customers.qboId, custQboIds)));
      for (const c of cs) if (c.qboId) custByQboId.set(c.qboId, c.id);
    }
    const targetQboIds = new Set<string>();
    for (const { qpay } of rows) for (const line of qpay.Line || []) for (const l of line.LinkedTxn || []) {
      if (l.TxnType === "Invoice") targetQboIds.add(String(l.TxnId));
      if (l.TxnType === "CreditMemo") targetQboIds.add(`CM-${l.TxnId}`);
    }
    const docs = targetQboIds.size === 0 ? [] : await db.select({ id: invoices.id, qboId: invoices.qboId }).from(invoices)
      .where(and(eq(invoices.orgId, orgId), inArray(invoices.qboId, [...targetQboIds])));
    const invByQboId = new Map(docs.filter((d) => d.qboId && !d.qboId.startsWith("CM-")).map((d) => [d.qboId!, d.id]));
    const cmByRawId = creditMemoIndex(docs);

    for (const { qpay, row } of rows) {
      const data = { ...row, customerId: row.qboCustomerId ? (custByQboId.get(row.qboCustomerId) ?? null) : null };
      // payments has a unique index on (org_id, qbo_id) WHERE qbo_id IS NOT NULL,
      // so a replayed or concurrent webhook updates the one row instead of adding
      // a second. The index is partial, so the conflict target must repeat its WHERE.
      const [saved] = await db.insert(payments).values(data)
        .onConflictDoUpdate({
          target: [payments.orgId, payments.qboId],
          targetWhere: sql`${payments.qboId} IS NOT NULL`,
          set: { ...data },
        })
        .returning({ id: payments.id });
      if (!saved) continue;
      const apps = applicationsFromQboPayment(orgId, saved.id, qpay, invByQboId, cmByRawId);
      await db.delete(paymentApplications)
        .where(and(eq(paymentApplications.orgId, orgId), eq(paymentApplications.paymentId, saved.id)));
      if (apps.length > 0) await db.insert(paymentApplications).values(apps);
    }
  } catch (e: any) {
    console.error(`QBO webhook: storing payments failed for org ${orgId} (the nightly sync will retry):`, e?.message || e);
  }
}

export async function syncTargetedEntities(
  orgId: string,
  userId: string,
  entityChanges: QboEntityChange[]
) {
  const token = await getValidToken(orgId);
  if (!token) return;
  const { accessToken, realmId } = token;

  // Categorise changes
  const invoiceIds = entityChanges
    .filter((e) => e.name === "Invoice" && !["Delete", "Void", "Merge"].includes(e.operation))
    .map((e) => e.id);
  const creditIds = entityChanges
    .filter((e) => e.name === "CreditMemo" && !["Delete", "Void"].includes(e.operation))
    .map((e) => e.id);
  const paymentIds = entityChanges
    .filter((e) => e.name === "Payment" && !["Delete", "Void"].includes(e.operation))
    .map((e) => e.id);
  const deletedPaymentQboIds = entityChanges
    .filter((e) => e.name === "Payment" && ["Delete", "Void"].includes(e.operation))
    .map((e) => e.id);
  const deletedInvoiceQboIds = entityChanges
    .filter((e) => e.name === "Invoice" && ["Delete", "Void"].includes(e.operation))
    .map((e) => e.id);
  const deletedCreditQboIds = entityChanges
    .filter((e) => e.name === "CreditMemo" && ["Delete", "Void"].includes(e.operation))
    .map((e) => `CM-${e.id}`);
  const customerIds = entityChanges
    .filter((e) => e.name === "Customer" && !["Delete", "Void", "Merge"].includes(e.operation))
    .map((e) => e.id);
  const refundIds = entityChanges
    .filter((e) => e.name === "RefundReceipt" && !["Delete", "Void"].includes(e.operation))
    .map((e) => e.id);
  const deletedRefundQboIds = entityChanges
    .filter((e) => e.name === "RefundReceipt" && ["Delete", "Void"].includes(e.operation))
    .map((e) => e.id);
  // Merge: the surviving record gets a regular Update; we need to clean up the deleted side
  const mergedInvoiceDeletedIds = entityChanges
    .filter((e) => e.name === "Invoice" && e.operation === "Merge" && e.deletedId)
    .map((e) => e.deletedId!);
  const mergedCustomerDeletedIds = entityChanges
    .filter((e) => e.name === "Customer" && e.operation === "Merge" && e.deletedId)
    .map((e) => e.deletedId!);

  // Load current ledger state for this org
  const [allLedgerInvoices, allLedgerCustomers, allLedgerProjects] = await Promise.all([
    db.select().from(invoices).where(eq(invoices.orgId, orgId)),
    db.select().from(customers).where(eq(customers.orgId, orgId)),
    db.select().from(projects).where(eq(projects.orgId, orgId)),
  ]);

  const ledgerInvByQboId = new Map(
    allLedgerInvoices.filter((i) => i.qboId).map((i) => [i.qboId!, i])
  );
  const ledgerCustByQboId = new Map(
    allLedgerCustomers.filter((c) => c.qboId).map((c) => [c.qboId!, c])
  );
  const ledgerCustByCode = new Map(allLedgerCustomers.map((c) => [c.code, c]));
  const ledgerProjByQboId = new Map(
    allLedgerProjects.filter((p) => p.qboId).map((p) => [p.qboId!, p])
  );
  const ledgerProjByCode = new Map(allLedgerProjects.map((p) => [p.code, p]));

  let custMap: Map<string, any> | null = null; // lazy-loaded only for new invoices

  const updatePromises: Promise<any>[] = [];
  const invsToInsert: any[] = [];

  // --- Customer: update existing, CREATE brand-new parent customers ---
  // Runs BEFORE Invoice/CreditMemo processing below (GAP-11): QBO's webhook
  // payload for a brand-new customer's first invoice contains BOTH a
  // Customer change and an Invoice change in the same call. This used to run
  // strictly *after* invoice processing, and even then only ever updated a
  // customer already in our ledger ("full sync will pick it up") — so a
  // first-time customer's first invoice was silently dropped in real time,
  // only appearing after the next nightly/manual full sync. Sub-customers
  // (QBO Jobs) still defer to the full sync, matching its existing
  // parent-vs-sub-customer split (lines ~296-298 above) — a Job becomes a
  // Project, not a customers row, and replicating that whole pipeline here
  // is out of scope for this real-time path.
  if (customerIds.length > 0) {
    const qboCustomersChanged = await Promise.all(
      customerIds.map((id) =>
        qboApiGet(accessToken, realmId, `customer/${id}`)
          .then((r) => r.Customer)
          .catch(() => null)
      )
    );
    for (const qc of qboCustomersChanged.filter(Boolean)) {
      if (qc.Job || qc.ParentRef) continue; // sub-customer/Job — full sync handles Projects
      const existing = ledgerCustByQboId.get(qc.Id) || ledgerCustByCode.get(`QBO-${qc.Id}`);
      const isActive = qc.Active !== false; // QBO sets Active=false when deactivated
      if (existing) {
        updatePromises.push(
          db
            .update(customers)
            .set({
              name:      qc.FullyQualifiedName || qc.DisplayName || existing.name,
              email:     qc.PrimaryEmailAddr?.Address || existing.email,
              phone:     qc.PrimaryPhone?.FreeFormNumber || existing.phone,
              status:    isActive ? existing.status : "Inactive",
              updatedAt: new Date(),
            })
            .where(eq(customers.id, existing.id))
        );
      } else {
        const [inserted] = await db.insert(customers).values({
          orgId,
          name: qc.CompanyName || qc.DisplayName || qc.FullyQualifiedName,
          code: `QBO-${qc.Id}`,
          qboId: qc.Id,
          country: qc.BillAddr?.Country || "Ireland",
          currency: qc.CurrencyRef?.value || "EUR",
          paymentTerms: 30,
          taxNumber: qc.BusinessNumber || "",
          riskRating: "Low" as const,
          status: (isActive ? "Active" : "Inactive") as "Active" | "Inactive",
          creditLimit: qc.CreditLimit || null,
          accountOwnerId: userId,
          collectionOwnerId: userId,
          notes: qc.Notes || "",
          phone: qc.PrimaryPhone?.FreeFormNumber || "",
          email: qc.PrimaryEmailAddr?.Address || "",
          companyName: qc.CompanyName || "",
          addressStreet: qc.BillAddr?.Line1 || "",
          addressCity: qc.BillAddr?.City || "",
          addressPostcode: qc.BillAddr?.PostalCode || "",
        }).returning();
        // Register immediately so the Invoice/CreditMemo processing below
        // (same webhook call) can find this brand-new customer.
        ledgerCustByQboId.set(qc.Id, inserted);
        ledgerCustByCode.set(inserted.code, inserted);
      }
    }
  }

  // --- Helper: where does this QBO CustomerRef belong locally? ---
  // Returns the customer/project fields to write, or {} when nothing changed or
  // the target can't be resolved (never blanks a customer on a failed lookup).
  // A customer we have never seen is fetched from QBO and created first.
  async function resolveInvoicePlacement(
    refValue: string | undefined,
    existing: { qboCustomerId: string | null; customerId: string | null; projectId?: string | null },
  ): Promise<Record<string, any>> {
    if (!refValue) return {};
    // Skip only when the invoice is ALREADY where QBO says. Comparing the stored
    // qboCustomerId alone is not enough: that id can match while customerId is
    // stale, which would leave the invoice stuck under the old customer.
    const alreadyThere =
      ledgerCustByQboId.get(refValue)?.id === existing.customerId && !existing.projectId
      || (!!ledgerProjByQboId.get(refValue) && ledgerProjByQboId.get(refValue)!.id === existing.projectId
          && ledgerProjByQboId.get(refValue)!.customerId === existing.customerId);
    if (alreadyThere) return {};
    try {
      if (!custMap) {
        const allQboCusts = await qboFetchAllSafe(accessToken, realmId, "Customer", "Active = true");
        custMap = new Map(allQboCusts.map((c: any) => [c.Id, c]));
      }
      // An inactive customer is absent from the Active-only map; fetch it directly.
      if (!custMap.has(refValue)) {
        const one = await qboApiGet(accessToken, realmId, `customer/${refValue}`).then((r) => r.Customer).catch(() => null);
        if (one) custMap.set(refValue, one);
      }
      const tlId = topLevelId(refValue, custMap);
      let cust = ledgerCustByQboId.get(tlId) || ledgerCustByCode.get(`QBO-${tlId}`);
      if (!cust) {
        const qc = custMap.get(tlId)
          ?? await qboApiGet(accessToken, realmId, `customer/${tlId}`).then((r) => r.Customer).catch(() => null);
        if (!qc) { console.warn(`QBO webhook: customer ${tlId} not found; invoice stays on its old customer`); return {}; }
        const active = qc.Active !== false;
        const [inserted] = await db.insert(customers).values({
          orgId,
          name: qc.CompanyName || qc.DisplayName || qc.FullyQualifiedName,
          code: `QBO-${qc.Id}`, qboId: qc.Id,
          country: qc.BillAddr?.Country || "Ireland",
          currency: qc.CurrencyRef?.value || "EUR",
          paymentTerms: 30, taxNumber: qc.BusinessNumber || "",
          riskRating: "Low" as const,
          status: (active ? "Active" : "Inactive") as "Active" | "Inactive",
          creditLimit: qc.CreditLimit || null,
          accountOwnerId: userId, collectionOwnerId: userId,
          notes: qc.Notes || "", phone: qc.PrimaryPhone?.FreeFormNumber || "",
          email: qc.PrimaryEmailAddr?.Address || "", companyName: qc.CompanyName || "",
          addressStreet: qc.BillAddr?.Line1 || "", addressCity: qc.BillAddr?.City || "",
          addressPostcode: qc.BillAddr?.PostalCode || "",
        }).returning();
        ledgerCustByQboId.set(qc.Id, inserted);
        ledgerCustByCode.set(inserted.code, inserted);
        cust = inserted;
      }
      let projectId: string | null = null;
      const direct = custMap.get(refValue);
      if (direct?.ParentRef) {
        let proj = ledgerProjByQboId.get(refValue) || ledgerProjByCode.get(`QBO-PROJ-${refValue}`);
        if (!proj) {
          // A project that is new (or was never mirrored) is created now rather
          // than leaving the invoice with no project until the next full sync.
          const [createdProj] = await db.insert(projects).values({
            orgId,
            customerId: cust.id,
            name: direct.DisplayName || direct.FullyQualifiedName,
            code: `QBO-PROJ-${refValue}`,
            qboId: refValue,
            ownerId: userId,
            status: (direct.Active === false ? "Inactive" : "Active") as "Active" | "Inactive",
          }).returning();
          ledgerProjByQboId.set(refValue, createdProj);
          ledgerProjByCode.set(createdProj.code, createdProj);
          proj = createdProj;
        }
        projectId = proj.id;
      }
      return { customerId: cust.id, projectId, qboCustomerId: refValue };
    } catch (e: any) {
      // Raise it: swallowing this left the event showing a green tick while the
      // invoice sat under the old customer. A thrown error is recorded on the
      // event row and retried by the replay cron.
      throw new Error(`could not re-point invoice to QBO customer ${refValue}: ${e?.message || e}`);
    }
  }

  // --- Helper: apply QBO invoice data to ledger ---
  let classNamesCache: Map<string, string> | null = null;
  async function processQboInvoice(qi: any, paymentDate?: string) {
    if (!qi) return;
    // Fetched once per webhook batch, and only when an invoice actually changed.
    if (!classNamesCache) classNamesCache = await fetchClassNames(accessToken, realmId);
    const tags = extractQboTags(qi, classNamesCache);
    const qboBalance = parseFloat(qi.Balance) || 0;
    const total      = parseFloat(qi.TotalAmt) || 0;
    const taxAmount  = parseFloat(qi.TxnTaxDetail?.TotalTax) || 0;
    const amount     = Math.max(0, total - taxAmount); // Net ex tax
    const paid       = Math.max(0, total - qboBalance);
    const isPaid     = qboBalance < 0.005; // < 0.005 tolerates $0.01 rounding remainders
    const invoiceNumber = qi.DocNumber || `QBO-INV-${qi.Id}`;

    const existing     = ledgerInvByQboId.get(qi.Id);
    const billingEmail = buildBillingEmails(qi);

    // Payment date comes from the caller (Payment.TxnDate passed by the webhook handler).
    const qboPaidAt = isPaid ? (paymentDate || null) : null;

    if (existing) {
      // The customer may have been changed in QBO. Re-resolve it whenever the
      // CustomerRef differs from what we hold — otherwise the invoice stays
      // under the old customer (and in the old customer's balance, ageing and
      // reminders) until a full sync. Leaves the row alone if it can't resolve.
      const placement = await resolveInvoicePlacement(qi.CustomerRef?.value, existing);

      updatePromises.push(
        db.update(invoices).set({
          ...placement,
          // Financial fields
          total,
          amount,     // Net ex tax
          taxAmount,
          paid,
          qboId: qi.Id,
          qboBalance,
          billingEmail,
          paymentStatus: isPaid ? "Paid" : paid > 0 ? ("Partially Paid" as any) : "Unpaid",
          // Invoice metadata — sync any edits the accountant made in QBO
          invoiceNumber: qi.DocNumber || existing.invoiceNumber,
          invoiceDate:   qi.TxnDate   || existing.invoiceDate,
          dueDate:       qi.DueDate   || existing.dueDate,
          sourceTags:    tags,
          qboSyncedAt: new Date(),
          updatedAt: new Date(),
          // Close when paid; reopen (reset stage + clear paidAt) when a previously
          // paid/closed invoice regains a positive balance (e.g. reversed payment).
          ...(isPaid
            ? { collectionStage: "Closed" }
            : (existing.paymentStatus === "Paid" || existing.collectionStage === "Closed")
              ? { collectionStage: "Open", paidAt: null }
              : {}),
          // Only set paidAt once — don't overwrite a previously recorded date
          ...(isPaid && !existing.paidAt && qboPaidAt ? { paidAt: qboPaidAt } : {}),
        }).where(eq(invoices.id, existing.id))
      );
    } else {
      // New invoice — need customer hierarchy (lazy load custMap once)
      if (!custMap) {
        const allQboCusts = await qboFetchAllSafe(accessToken, realmId, "Customer", "Active = true");
        custMap = new Map(allQboCusts.map((c: any) => [c.Id, c]));
      }
      const tlId = topLevelId(qi.CustomerRef?.value, custMap!);
      const cust = ledgerCustByQboId.get(tlId) || ledgerCustByCode.get(`QBO-${tlId}`);
      if (!cust) return;

      let projectId: string | null = null;
      const directQboCust = custMap!.get(qi.CustomerRef?.value);
      if (directQboCust?.ParentRef) {
        const proj =
          ledgerProjByQboId.get(qi.CustomerRef.value) ||
          ledgerProjByCode.get(`QBO-PROJ-${qi.CustomerRef.value}`);
        if (proj) projectId = proj.id;
      }

      invsToInsert.push({
        orgId,
        invoiceNumber,
        customerId: cust.id,
        projectId,
        invoiceDate: qi.TxnDate || new Date().toISOString().slice(0, 10),
        dueDate: qi.DueDate || new Date().toISOString().slice(0, 10),
        currency: cust.currency || "EUR",
        amount,       // Net ex tax
        taxAmount,
        total,
        paid,
        paymentTerms: cust.paymentTerms || 30,
        paymentStatus: isPaid ? "Paid" : paid > 0 ? ("Partially Paid" as any) : "Unpaid",
        collectionStage: isPaid ? "Closed" : "New",
        collectionOwnerId: userId,
        billingEmail,
        qboId: qi.Id,
        qboBalance,
        qboCustomerId: qi.CustomerRef?.value,
        qboSyncedAt: new Date(),
        txnType: "Invoice",
        sourceTags: tags,
        ...(isPaid && qboPaidAt ? { paidAt: qboPaidAt } : {}),
      });
    }
  }

  // --- Fetch and process changed invoices ---
  if (invoiceIds.length > 0) {
    const qboInvoices = await Promise.all(
      invoiceIds.map((id) =>
        qboApiGet(accessToken, realmId, `invoice/${id}`)
          .then((r) => r.Invoice)
          .catch((e) => { console.warn(`QBO webhook: failed to fetch Invoice ${id}:`, e?.message); return null; })
      )
    );
    for (const qi of qboInvoices.filter(Boolean)) await processQboInvoice(qi);
  }

  // --- Payments: find linked invoices and refresh them with accurate payment date ---
  if (paymentIds.length > 0) {
    const qboPayments = await Promise.all(
      paymentIds.map((id) =>
        qboApiGet(accessToken, realmId, `payment/${id}`)
          .then((r) => r.Payment)
          .catch((e) => { console.warn(`QBO webhook: failed to fetch Payment ${id}:`, e?.message); return null; })
      )
    );

    // Build a local map: invoiceQboId → paymentTxnDate (from this webhook batch)
    const webhookPaymentDate = new Map<string, string>();
    for (const pay of qboPayments.filter(Boolean)) {
      const txnDate: string = pay.TxnDate;
      if (!txnDate) continue;
      for (const line of (pay.Line || [])) {
        for (const linked of (line.LinkedTxn || [])) {
          if (linked.TxnType === "Invoice") {
            const existing = webhookPaymentDate.get(linked.TxnId);
            if (!existing || txnDate > existing) webhookPaymentDate.set(linked.TxnId, txnDate);
          }
        }
      }
    }

    if (webhookPaymentDate.size > 0) {
      // Also re-fetch any invoice that was PREVIOUSLY linked to these payments
      // in our local paymentApplications table but is no longer in the current
      // LinkedTxn (i.e. the payment was moved to a different invoice). Without
      // this, the de-linked invoice stays Paid/Closed even after the reversal.
      const localPmts = await db
        .select({ id: payments.id, qboId: payments.qboId })
        .from(payments)
        .where(and(eq(payments.orgId, orgId), inArray(payments.qboId, paymentIds)));
      if (localPmts.length > 0) {
        const prevApps = await db
          .select({ targetQboId: paymentApplications.targetQboId })
          .from(paymentApplications)
          .where(and(
            inArray(paymentApplications.paymentId, localPmts.map((p) => p.id)),
            eq(paymentApplications.targetType, "Invoice"),
          ));
        for (const { targetQboId } of prevApps) {
          // Only add invoices NOT already in the current LinkedTxn — those are the
          // de-linked ones that need a balance refresh to detect reopening.
          if (targetQboId && !webhookPaymentDate.has(targetQboId)) {
            webhookPaymentDate.set(targetQboId, "");
          }
        }
      }

      const linkedQboInvoices = await Promise.all(
        Array.from(webhookPaymentDate.keys()).map((id) =>
          qboApiGet(accessToken, realmId, `invoice/${id}`)
            .then((r) => r.Invoice)
            .catch((e) => { console.warn(`QBO webhook: failed to fetch Invoice ${id}:`, e?.message); return null; })
        )
      );
      for (const qi of linkedQboInvoices.filter(Boolean)) {
        // Pass the actual payment date from the Payment object (empty string = no date override)
        const pd = webhookPaymentDate.get(qi.Id);
        await processQboInvoice(qi, pd || undefined);
      }
    } else {
      // Fallback: Payment had no LinkedTxn pointing to invoices (e.g. undeposited
      // funds flow, open-balance payment, or partial QBO API response).
      // Use CustomerRef from the payment objects to find affected customers, then
      // re-fetch all their open invoices from QBO to pick up balance changes.
      const affectedQboCustomerIds = new Set<string>(
        qboPayments
          .filter(Boolean)
          .map((p: any) => p.CustomerRef?.value)
          .filter(Boolean)
      );
      if (affectedQboCustomerIds.size > 0) {
        console.warn(
          `QBO webhook: Payment(s) [${paymentIds.join(", ")}] had no LinkedTxn — falling back to customer-level refresh for ${affectedQboCustomerIds.size} customer(s)`
        );
        const openForCustomers = allLedgerInvoices.filter(
          (inv) =>
            inv.qboId &&
            inv.qboCustomerId &&
            affectedQboCustomerIds.has(inv.qboCustomerId)
        );
        const refreshed = await Promise.all(
          openForCustomers.map((inv) =>
            qboApiGet(accessToken, realmId, `invoice/${inv.qboId!}`)
              .then((r) => r.Invoice)
              .catch((e) => { console.warn(`QBO webhook: fallback invoice fetch failed for qboId ${inv.qboId}:`, e?.message); return null; })
          )
        );
        for (const qi of refreshed.filter(Boolean)) {
          await processQboInvoice(qi);
        }
      }
    }

    // Store the payments themselves. Deliberately AFTER the block above: it reads
    // the payments' previous applications to find invoices a payment was moved
    // off, and rewriting them first would hide exactly those invoices.
    await persistWebhookPayments(orgId, qboPayments.filter(Boolean));
  }

  // --- Credit memos ---
  if (creditIds.length > 0) {
    const qboCredits = await Promise.all(
      creditIds.map((id) =>
        qboApiGet(accessToken, realmId, `creditmemo/${id}`)
          .then((r) => r.CreditMemo)
          .catch(() => null)
      )
    );
    for (const cm of qboCredits.filter(Boolean)) {
      const existing = ledgerInvByQboId.get(`CM-${cm.Id}`);
      const totalAmt  = parseFloat(cm.TotalAmt) || 0;
      const balance   = parseFloat(cm.Balance)  || 0;
      const taxAmt    = parseFloat(cm.TxnTaxDetail?.TotalTax) || 0;
      const netAmt    = Math.max(0, totalAmt - taxAmt);
      // Match invoice convention: total + qboBalance = GROSS; amount = ex-tax.
      const cmFields = {
        total:         -totalAmt, // negative GROSS face value (matches QBO TotalAmt)
        amount:        -netAmt,   // negative ex-tax (for sales reporting)
        taxAmount:     -taxAmt,
        paid:          0,         // not applicable for CMs
        qboBalance:    -balance,  // negative GROSS unapplied balance (matches QBO.Balance)
        qboSyncedAt:   new Date(),
        updatedAt:     new Date(),
        paymentStatus: (balance === 0 ? "Paid" : "Unpaid") as any,
      };

      if (existing) {
        const placement = await resolveInvoicePlacement(cm.CustomerRef?.value, existing);
        updatePromises.push(
          db.update(invoices).set({ ...placement, ...cmFields }).where(eq(invoices.id, existing.id))
        );
      } else {
        // New credit memo — insert it (same pattern as new invoices above).
        // Need customer lookup; reuse custMap if already loaded.
        if (!custMap) {
          const allQboCusts = await qboFetchAllSafe(accessToken, realmId, "Customer", "Active = true");
          custMap = new Map(allQboCusts.map((c: any) => [c.Id, c]));
        }
        const tlId = topLevelId(cm.CustomerRef?.value, custMap!);
        const cust = ledgerCustByQboId.get(tlId) || ledgerCustByCode.get(`QBO-${tlId}`);
        if (!cust) continue; // customer not yet synced — nightly cron will catch it
        invsToInsert.push({
          orgId,
          invoiceNumber: `CM-${cm.DocNumber || cm.Id}`,
          customerId: cust.id,
          projectId: null,
          invoiceDate: cm.TxnDate || new Date().toISOString().slice(0, 10),
          dueDate:     cm.TxnDate || new Date().toISOString().slice(0, 10),
          currency:    cust.currency || "EUR",
          paymentTerms: 0,
          collectionStage: "Credit Memo",
          collectionOwnerId: userId,
          qboId: `CM-${cm.Id}`,
          qboCustomerId: cm.CustomerRef?.value ?? null,
          txnType: "CreditMemo",
          ...cmFields,
        });
      }
    }
  }

  // --- Deleted / Voided Invoices & Credit Memos ---
  const allDeletedQboIds = [
    ...deletedInvoiceQboIds,
    ...deletedCreditQboIds,
  ];
  // Deleted in QBO → soft-delete, so it disappears from every list rather than
  // sitting there as "Written Off". That status is a real AR concept (debt
  // pursued and given up on); a deleted invoice never existed, and labelling
  // deletions that way both cluttered the list and polluted the status — a
  // customer reported exactly this ("invoices show written off which are
  // deleted from quickbooks... we don't need them to show up").
  for (const qboId of allDeletedQboIds) {
    const existing = ledgerInvByQboId.get(qboId);
    if (!existing) continue;
    updatePromises.push(
      db
        .update(invoices)
        .set({ deletedAt: new Date(), collectionStage: "Closed", updatedAt: new Date() })
        .where(eq(invoices.id, existing.id))
    );
  }

  // --- Payment Delete / Void: reopen linked invoices ---
  // A deleted/voided payment no longer reduces the invoice balance — re-fetch
  // the affected invoices from QBO so their balance/status reflect the reversal.
  if (deletedPaymentQboIds.length > 0) {
    // Find the local payment records by QBO ID so we can look up their applications
    const localPayments = await db
      .select({ id: payments.id })
      .from(payments)
      .where(and(eq(payments.orgId, orgId), inArray(payments.qboId, deletedPaymentQboIds)));

    if (localPayments.length > 0) {
      const localPaymentIds = localPayments.map((p) => p.id);
      // Find every invoice that was paid (at least partially) by these payments
      const apps = await db
        .select({ targetQboId: paymentApplications.targetQboId, targetType: paymentApplications.targetType })
        .from(paymentApplications)
        .where(
          and(
            inArray(paymentApplications.paymentId, localPaymentIds),
            eq(paymentApplications.targetType, "Invoice"),
          )
        );

      const linkedInvoiceQboIds = [...new Set(apps.map((a) => a.targetQboId))];
      if (linkedInvoiceQboIds.length > 0) {
        // Re-fetch each invoice from QBO — balance will now reflect the reversal
        const refreshed = await Promise.all(
          linkedInvoiceQboIds.map((id) =>
            qboApiGet(accessToken, realmId, `invoice/${id}`)
              .then((r) => r.Invoice)
              .catch(() => null)
          )
        );
        for (const qi of refreshed.filter(Boolean)) await processQboInvoice(qi);
      }

      // Mark the deleted payments as removed in our local payments table
      if (localPayments.length > 0) {
        updatePromises.push(
          db
            .delete(payments)
            .where(and(eq(payments.orgId, orgId), inArray(payments.qboId, deletedPaymentQboIds)))
        );
      }
    }
  }

  // --- RefundReceipt: upsert ---
  // Declared at this scope so the "refresh linked invoices" block below can also use it.
  let qboRefunds: any[] = [];
  if (refundIds.length > 0) {
    qboRefunds = await Promise.all(
      refundIds.map((id) =>
        qboApiGet(accessToken, realmId, `refundreceipt/${id}`)
          .then((r) => r.RefundReceipt)
          .catch(() => null)
      )
    );
    for (const rr of qboRefunds.filter(Boolean)) {
      const qboCustomerId: string | undefined = rr.CustomerRef?.value;
      const localCustomer = qboCustomerId ? ledgerCustByQboId.get(qboCustomerId) : undefined;

      // Check if we already have this refund
      const existingRefunds = await db
        .select({ id: refundReceipts.id })
        .from(refundReceipts)
        .where(and(eq(refundReceipts.orgId, orgId), eq(refundReceipts.qboId, rr.Id)))
        .limit(1);

      const refundFields = {
        orgId,
        qboId:                  rr.Id,
        customerId:             localCustomer?.id ?? null,
        qboCustomerId:          qboCustomerId ?? null,
        txnDate:                rr.TxnDate || new Date().toISOString().slice(0, 10),
        totalAmount:            parseFloat(rr.TotalAmt) || 0,
        currency:               rr.CurrencyRef?.value || "EUR",
        paymentMethod:          rr.PaymentMethodRef?.name || null,
        refundFromAccountId:    rr.DepositToAccountRef?.value || null,
        refundFromAccountName:  rr.DepositToAccountRef?.name || null,
        privateNote:            rr.PrivateNote || null,
        qboSyncedAt:            new Date(),
        updatedAt:              new Date(),
      };

      if (existingRefunds.length > 0) {
        updatePromises.push(
          db.update(refundReceipts).set(refundFields).where(eq(refundReceipts.id, existingRefunds[0].id))
        );
      } else {
        updatePromises.push(
          db.insert(refundReceipts).values(refundFields).onConflictDoNothing()
        );
      }
    }
  }

  // --- RefundReceipt: refresh linked invoices (GAP-10) ---
  // A RefundReceipt reduces customer AR. If it references specific invoices via
  // LinkedTxn, re-fetch those to pick up the balance change. If there's no explicit
  // link (e.g. overpayment refund), fall back to refreshing all open invoices for
  // the affected customer so our AR balance stays accurate.
  if (qboRefunds.filter(Boolean).length > 0) {
    const linkedQboInvIds = new Set<string>();
    for (const rr of qboRefunds.filter(Boolean)) {
      for (const txn of (rr.LinkedTxn ?? [])) {
        if (txn.TxnType === "Invoice") linkedQboInvIds.add(txn.TxnId);
      }
      for (const line of (rr.Line ?? [])) {
        for (const txn of (line.LinkedTxn ?? [])) {
          if (txn.TxnType === "Invoice") linkedQboInvIds.add(txn.TxnId);
        }
      }
    }
    if (linkedQboInvIds.size === 0) {
      // No explicit invoice link — fall back to customer-level open-invoice refresh
      const affectedCustIds = new Set(
        qboRefunds.filter(Boolean).map((rr: any) => rr.CustomerRef?.value).filter(Boolean)
      );
      for (const inv of allLedgerInvoices) {
        if (inv.qboId && inv.qboCustomerId && affectedCustIds.has(inv.qboCustomerId) && inv.paymentStatus !== "Paid") {
          linkedQboInvIds.add(inv.qboId);
        }
      }
    }
    if (linkedQboInvIds.size > 0) {
      const refreshed = await Promise.all(
        Array.from(linkedQboInvIds).map(id =>
          qboApiGet(accessToken, realmId, `invoice/${id}`)
            .then((r: any) => r.Invoice)
            .catch(() => null)
        )
      );
      for (const qi of refreshed.filter(Boolean)) await processQboInvoice(qi);
    }
  }

  // --- RefundReceipt deleted/voided: remove local record ---
  if (deletedRefundQboIds.length > 0) {
    updatePromises.push(
      db
        .delete(refundReceipts)
        .where(and(eq(refundReceipts.orgId, orgId), inArray(refundReceipts.qboId, deletedRefundQboIds)))
    );
  }

  // --- Merge: clean up the absorbed (deleted) side ---
  // The surviving record is handled by a companion Update event (normal flow above).
  // The absorbed record no longer exists in QuickBooks, so it is soft-deleted
  // exactly like a deleted invoice. It used to be marked "Written Off" — a real
  // AR outcome it never was — which left it live with its old balance, counted
  // by the sync log's QuickBooks total and by /api/qbo/verify (EDC, 2026-11-04).
  if (mergedInvoiceDeletedIds.length > 0) {
    for (const deletedQboId of mergedInvoiceDeletedIds) {
      const existing = ledgerInvByQboId.get(deletedQboId);
      if (!existing) continue;
      updatePromises.push(
        db
          .update(invoices)
          .set({ deletedAt: new Date(), collectionStage: "Closed", updatedAt: new Date() })
          .where(eq(invoices.id, existing.id))
      );
    }
  }
  if (mergedCustomerDeletedIds.length > 0) {
    for (const deletedQboId of mergedCustomerDeletedIds) {
      const existing = ledgerCustByQboId.get(deletedQboId);
      if (!existing) continue;
      // Mark as inactive — the surviving customer absorbs all their invoices in QBO.
      // A subsequent full sync will re-parent the invoices to the surviving customer.
      updatePromises.push(
        db
          .update(customers)
          .set({ status: "Inactive", updatedAt: new Date() })
          .where(eq(customers.id, existing.id))
      );
    }
  }

  // --- Execute ---
  if (invsToInsert.length > 0) await db.insert(invoices).values(invsToInsert);
  // Batched for the same reason as runBatched above — drizzle query builders
  // are lazy, so slicing bounds how many fire at once.
  for (let i = 0; i < updatePromises.length; i += 25) {
    await Promise.all(updatePromises.slice(i, i + 25));
  }
  // A webhook can change an invoice's class, location or custom field: keep the rep/region in step.
  await resolveOrgQuietly(orgId);
}
