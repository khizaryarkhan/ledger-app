/**
 * Microsoft OAuth integration — status check and OAuth redirect.
 *
 * GET ?status=1  → { connected: boolean, email?: string }
 * GET            → redirect to Microsoft login
 *
 * Azure app registration required:
 *   Redirect URI: MICROSOFT_REDIRECT_URI
 *   Delegated permissions: Mail.ReadWrite, Mail.Send, User.Read, offline_access
 *   (see lib/email-scopes.ts; add Mail.ReadWrite under API permissions in Azure)
 *   Account type: Accounts in any organizational directory + personal Microsoft accounts
 *
 * Env vars required:
 *   MICROSOFT_CLIENT_ID
 *   MICROSOFT_REDIRECT_URI
 */

import { NextResponse } from "next/server";
import { db } from "@/db";
import { oauthConnections } from "@/db/schema";
import { and, eq } from "drizzle-orm";
import { requireOrg, isOrgAdminRole } from "@/lib/api";
import { signOAuthState } from "@/lib/oauth-state";
import { microsoftScopeParam } from "@/lib/email-scopes";

export async function GET(req: Request) {
  const { error, session, orgId, role } = await requireOrg();
  if (error) return error;

  const { searchParams } = new URL(req.url);

  // Status check — by ORG, not user. Any user in the org sees the same answer.
  if (searchParams.get("status") === "1") {
    const [token] = await db
      .select()
      .from(oauthConnections)
      .where(and(eq(oauthConnections.orgId, orgId!), eq(oauthConnections.provider, "microsoft")))
      .limit(1);
    if (!token) return NextResponse.json({ connected: false });
    return NextResponse.json({
      connected:   true,
      email:       token.email,
      connectedBy: token.userId,
    });
  }

  // Connecting replaces the organisation's one shared mailbox, so admins only.
  if (!isOrgAdminRole(role)) return NextResponse.json({ error: "Only company admins can connect Microsoft" }, { status: 403 });

  // OAuth redirect
  const clientId    = process.env.MICROSOFT_CLIENT_ID;
  const redirectUri = process.env.MICROSOFT_REDIRECT_URI;
  if (!clientId || !redirectUri) {
    return NextResponse.json(
      { error: "MICROSOFT_CLIENT_ID and MICROSOFT_REDIRECT_URI must be set in Vercel environment variables" },
      { status: 500 },
    );
  }

  const userId = (session!.user as any).id;
  const state  = signOAuthState(orgId!, userId);
  const url =
    `https://login.microsoftonline.com/common/oauth2/v2.0/authorize` +
    `?client_id=${encodeURIComponent(clientId)}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&response_type=code` +
    `&response_mode=query` +
    `&scope=${encodeURIComponent(microsoftScopeParam())}` +
    `&state=${encodeURIComponent(state)}`;

  return NextResponse.redirect(url);
}
