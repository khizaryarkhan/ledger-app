import { requireOrg, ok } from "@/lib/api";
import { getSmtpConfig } from "@/lib/mailer";
import { getValidGmailToken } from "@/lib/gmail";
import { getValidMicrosoftToken } from "@/lib/microsoft";

/**
 * Can this organisation send email at all, and through what?
 *
 * Must agree with `hasEmailTransport` / `sendEmail` in lib/mailer.ts, which try
 * Gmail, then Microsoft, then SMTP. This route used to check SMTP only, so an
 * organisation connected through Gmail or Microsoft was told "Email is not
 * configured" while its mail was in fact sending.
 *
 * Returns the source only, never a token or a password.
 */
export async function GET() {
  const { error, orgId } = await requireOrg();
  if (error) return error;

  const gmail = await getValidGmailToken(orgId!).catch(() => null);
  if (gmail) return ok({ configured: true, source: "gmail" as const });

  const microsoft = await getValidMicrosoftToken(orgId!).catch(() => null);
  if (microsoft) return ok({ configured: true, source: "microsoft" as const });

  const smtp = await getSmtpConfig(orgId!).catch(() => null);
  if (smtp) return ok({ configured: true, source: "smtp" as const, from: smtp.from });

  // Each org must configure its own transport — no global env var fallback.
  return ok({ configured: false, source: "none" as const });
}
