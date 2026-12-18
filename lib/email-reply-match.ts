/**
 * Matching a customer's reply to the email we sent.
 *
 * The primary anchor is the reply's In-Reply-To header against the Message-ID
 * we stored when sending. That fails for mail sent through Microsoft Graph,
 * which issues its own Message-ID, so the reference we print in the subject
 * ("Ref AR-261006-GOMK", see lib/email-ref.ts) is the second anchor. Replies
 * keep the original subject ("Re: ... Ref AR-261006-GOMK"), so it survives.
 */

// Same shape genEmailRef() makes: AR-YYMMDD-XXXX (4 base-36 chars, tolerate 3-6).
const REF_PATTERN = /\bAR-\d{6}-[A-Z0-9]{3,6}\b/i;

/** The first outbound reference found in a subject, upper-cased, or null. */
export function extractEmailRef(subject: string | null | undefined): string | null {
  if (!subject) return null;
  const m = REF_PATTERN.exec(subject);
  return m ? m[0].toUpperCase() : null;
}

/** Read one header (case-insensitive) from a Graph internetMessageHeaders list. */
export function headerValue(
  headers: ReadonlyArray<{ name?: string; value?: string }> | null | undefined,
  name: string,
): string | null {
  if (!headers) return null;
  const want = name.toLowerCase();
  const h = headers.find((x) => (x.name ?? "").toLowerCase() === want);
  return h?.value?.trim() || null;
}
