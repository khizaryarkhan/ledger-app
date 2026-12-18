/**
 * OAuth scopes requested when an organisation connects a mailbox.
 *
 * One place, so the consent redirect, the token exchange and the refresh can
 * never disagree. Read access exists so mail sent to a dedicated mailbox
 * (supplier bills, customer orders) can be processed, and so customer replies
 * reach the Customer Inbox. Processing only PROPOSES records; a person still
 * approves. See the privacy page for the user-facing disclosure.
 *
 * Deliberately NOT requested: Gmail's full `mail.google.com` scope (it permits
 * permanent deletion) and Microsoft's `Mail.ReadWrite.Shared` / `Mail.Read.All`.
 *
 * Connections made before this change hold send-only grants. They keep sending;
 * they simply cannot read until the org reconnects (see `hasReadAccess`).
 */

export const GMAIL_SCOPES: readonly string[] = [
  // Read messages and attachments, apply labels, mark read. No permanent delete.
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/userinfo.email",
];

export const MICROSOFT_SCOPES: readonly string[] = [
  "https://graph.microsoft.com/Mail.ReadWrite",
  "https://graph.microsoft.com/Mail.Send",
  "https://graph.microsoft.com/User.Read",
  "offline_access",
];

export const gmailScopeParam = (): string => GMAIL_SCOPES.join(" ");
export const microsoftScopeParam = (): string => MICROSOFT_SCOPES.join(" ");

const GMAIL_READ_SCOPES: readonly string[] = [
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.readonly",
];
const MICROSOFT_READ_SCOPES: readonly string[] = ["mail.read", "mail.readwrite"];

/**
 * True when the space-separated scope string a provider returned at consent
 * includes a read scope. Used to tell a legacy send-only connection from one
 * that can receive mail.
 */
export function hasReadAccess(provider: "gmail" | "microsoft", granted: string | null | undefined): boolean {
  if (!granted) return false;
  const have = granted.toLowerCase().split(/\s+/);
  if (provider === "gmail") {
    return GMAIL_READ_SCOPES.some((s) => have.includes(s.toLowerCase()));
  }
  return have.some((s) => MICROSOFT_READ_SCOPES.includes(s.replace("https://graph.microsoft.com/", "")));
}
