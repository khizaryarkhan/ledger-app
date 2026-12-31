import { auth } from "@/auth.config";
import { NextResponse } from "next/server";
import { APP_METHOD_HEADER, APP_PATH_HEADER } from "@/lib/modules";
import { FLOOR_HOME, FLOOR_ROLE, isFloorPage } from "@/lib/floor";

export default auth((req) => {
  const isAuth = !!req.auth;
  const path = req.nextUrl.pathname;
  const role = (req.auth?.user as any)?.role;

  const host = req.headers.get("host") || "";

  // ── admin.primeaccountax.com → admin portal subdomain ───────────────────────
  // Clean URLs: admin.primeaccountax.com/leads → internal /admin/leads.
  // Unauthenticated users get a dedicated admin login page (not the main app login).
  if (host === "admin.primeaccountax.com" && !path.startsWith("/api/") && !path.startsWith("/_next/")) {
    // Allow the admin login page itself (don't auth-gate it)
    if (path === "/login" || path === "/admin-login") {
      const url = req.nextUrl.clone();
      url.pathname = "/admin-login";
      return NextResponse.rewrite(url);
    }
    if (!isAuth) {
      return NextResponse.redirect(new URL("/login", "https://admin.primeaccountax.com"));
    }
    if (role !== "platform_admin" && role !== "super_admin") {
      // Non-admin authenticated users: show a clear rejection page
      return NextResponse.redirect(new URL("/login", "https://admin.primeaccountax.com"));
    }
    // / → /admin, /leads → /admin/leads, /admin/leads stays as-is
    const url = req.nextUrl.clone();
    url.pathname = path === "/"
      ? "/admin"
      : path.startsWith("/admin") ? path : `/admin${path}`;
    return NextResponse.rewrite(url);
  }

  // ── *.vercel.app → "under development in Foodready" placeholder ─────────────
  // The auto-generated Vercel URL shows a coming-soon page so the app isn't
  // browsable there. The real domain (primeaccountax.com) serves the app
  // normally. /api/* is left alone so webhooks, cron, and OAuth callbacks work.
  if (
    process.env.VERCEL_ENV === "production" &&
    host.endsWith(".vercel.app") &&
    !path.startsWith("/api/")
  ) {
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>Foodready — Coming soon</title><style>
      *{box-sizing:border-box;margin:0;padding:0}
      body{font-family:-apple-system,Segoe UI,Roboto,Arial,sans-serif;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0c0a09;color:#fafaf9;padding:24px}
      .card{max-width:520px;text-align:center}
      .badge{display:inline-block;font-size:12px;letter-spacing:.12em;text-transform:uppercase;color:#a8a29e;border:1px solid #292524;border-radius:999px;padding:6px 14px;margin-bottom:28px}
      h1{font-size:30px;font-weight:700;line-height:1.25;margin-bottom:14px}
      p{font-size:16px;line-height:1.6;color:#d6d3d1}
      .brand{color:#34d399;font-weight:600}
      .foot{margin-top:32px;font-size:13px;color:#78716c}
    </style></head><body><div class="card">
      <span class="badge">Coming soon</span>
      <h1>Receivable flows are now under development in <span class="brand">Foodready</span></h1>
      <p>This module is being built into the Foodready platform. Check back soon.</p>
      <div class="foot">Foodready</div>
    </div></body></html>`;
    return new NextResponse(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } });
  }

  // Public token-authenticated portals — no login required
  const isPortal = path.startsWith("/portal/") || path.startsWith("/api/portal/")
    || path.startsWith("/owner-portal/") || path.startsWith("/api/owner-portal/")
    || path.startsWith("/supplier-portal/") || path.startsWith("/api/supplier-portal/")
    || path.startsWith("/customer-window/") || path.startsWith("/api/customer-window/")
    || path.startsWith("/approver/") || path.startsWith("/api/approver/");
  const isLegal = path === "/privacy" || path === "/terms";
  // MCP server (AI clients). Each of these authenticates itself: /api/mcp checks
  // its own bearer token (so it can answer 401 with the OAuth discovery header),
  // the OAuth endpoints are public by definition (PKCE-protected), the discovery
  // documents are public, and /oauth/authorize + /api/mcp/connections check the
  // user's session themselves. None of them may depend on the cookie-or-bearer
  // gate below, which only knows the mobile JWT format.
  const isMcp = path === "/api/mcp" || path.startsWith("/api/mcp/") || path.startsWith("/.well-known/") || path === "/oauth/authorize";
  const isHome = path === "/"; // public marketing landing (Google verification needs this)
  // Public SEO / marketing pages (solution landing pages + blog)
  const MARKETING_PATHS = new Set([
    "/accounts-receivable-software-for-quickbooks",
    "/accounts-receivable-software-for-xero",
    "/credit-control-software",
    "/automated-invoice-reminders",
    "/customer-payment-portal",
  ]);
  const isMarketing =
    path === "/blog" ||
    path.startsWith("/blog/") ||
    path === "/alternatives" ||
    path.endsWith("-alternative") ||
    MARKETING_PATHS.has(path);
  const isPublic = isHome || isMarketing || path === "/login" || path === "/admin-login" || path === "/forgot-password" || path === "/reset-password" || path === "/register" || path === "/register/success" || path.startsWith("/api/register") || path.startsWith("/api/auth") || path.startsWith("/api/mobile/auth") || path.startsWith("/api/public/") || path === "/api/qbo/callback" || path === "/api/xero/callback" || path === "/api/gmail/callback" || path === "/api/microsoft/callback" || path === "/api/debug-auth" || path === "/api/interest" || path === "/api/health" || isPortal || isLegal || isMcp;
  // Cron/webhook paths bypass session auth (they authenticate via CRON_SECRET /
  // signed payloads instead). The sequence processor lives under /api/admin for
  // historical reasons but is a Vercel cron — let it through so it actually runs.
  // /api/inngest authenticates every request itself via HMAC signature
  // verification against INNGEST_SIGNING_KEY (built into the Inngest SDK's
  // serve() handler) — it was never supposed to need our session cookie at
  // all. Without this bypass, every request Inngest's servers made (both the
  // app-sync/introspection call and every actual function invocation) hit
  // this middleware first and got a blanket 401 before Inngest's own auth
  // ever ran. Confirmed live 2026-09-06: Inngest's dashboard showed dozens of
  // failed sync attempts going back to at least 9/3, all with "We could not
  // reach your URL" — meaning self-chained background processing has
  // effectively never worked in production; every job that ever completed
  // did so only via a manual nudge or the client-side fallback poke, not
  // real self-healing.
  const isCron = path.startsWith("/api/cron") || path.startsWith("/api/webhooks") || path === "/api/admin/sequences/process" || path === "/api/inngest";
  const isApi = path.startsWith("/api/");
  const isRepPortal = path === "/rep-portal" || path.startsWith("/rep-portal/");
  const isAdmin = path === "/admin" || path.startsWith("/admin/") || path.startsWith("/api/admin/");

  // "Sign in as" is READ-ONLY (lib/impersonation.ts): no request that could
  // change anything (API route or a future server action) runs under someone else's name.
  // It runs BEFORE the public/cron early returns: /api/mcp/oauth/approve is a
  // "public" path that still reads the cookie session, so a later check let an
  // impersonated session mint a long-lived MCP write token (security review). NextAuth's own /api/auth/*
  // stays open — that is how "Return to my account" is sent.
  // Only NextAuth's own session/sign-out/csrf endpoints stay open — NOT every
  // /api/auth/* route: /api/auth/switch-org is a custom POST that reads auth()
  // directly, and letting it through moved an impersonated session into another
  // organisation (and overwrote the admin's own org cookie).
  const impersonating = !!(req.auth?.user as any)?.impersonatedBy;
  const nextAuthOwn = path === "/api/auth/session" || path === "/api/auth/signout" || path === "/api/auth/csrf";
  if (impersonating && !nextAuthOwn && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    return NextResponse.json({ error: "Read-only: you are signed in as another user. Return to your own account to make changes." }, { status: 403 });
  }

  // The cron/public branches never stamp x-app-path, so drop any value the
  // client sent rather than let it reach a handler that reads the header.
  const withoutPathHeader = () => {
    const h = new Headers(req.headers);
    h.delete(APP_PATH_HEADER);
    h.delete(APP_METHOD_HEADER);
    return NextResponse.next({ request: { headers: h } });
  };
  if (isCron) return withoutPathHeader();

  if (isPublic) {
    if (isAuth) {
      // Logged-in users skip the login page and go straight to the app.
      // ("/" is the public marketing site — everyone can view it.)
      if (path === "/login" || path === "/register") {
        const dest = role === "rep" ? "/rep-portal" : role === "employee" ? "/my-time/dashboard" : role === FLOOR_ROLE ? FLOOR_HOME : "/dashboard";
        return NextResponse.redirect(new URL(dest, req.nextUrl));
      }
    }
    // ── White-label Phase 1: <subdomain>.primeaccountax.com ────────────────
    // Pure string parsing only — auth.config.ts (what this file's `auth()`
    // wrapper runs on) is deliberately Edge-safe with NO Node/DB imports, so
    // the actual org lookup happens downstream in the Node-runtime page
    // itself (app/login/page.tsx), keyed off this header. A miss (no
    // subdomain, reserved word, or org just doesn't have one set) means the
    // header is simply absent — zero behavior change from before this existed.
    const BRANDABLE_PATHS = new Set(["/login", "/register/success", "/forgot-password", "/reset-password"]);
    if (BRANDABLE_PATHS.has(path)) {
      const RESERVED_SUBDOMAINS = new Set(["app", "admin", "www", "api", "mail", "static", "assets"]);
      const m = host.match(/^([a-z0-9-]+)\.primeaccountax\.com$/i);
      const sub = m?.[1]?.toLowerCase();
      if (sub && !RESERVED_SUBDOMAINS.has(sub)) {
        const headers = new Headers(req.headers);
        headers.set("x-org-subdomain", sub);
        headers.delete(APP_PATH_HEADER);
        headers.delete(APP_METHOD_HEADER);
        return NextResponse.next({ request: { headers } });
      }
    }
    return withoutPathHeader();
  }

  // The mobile app authenticates via `Authorization: Bearer <token>` instead
  // of the session cookie (`req.auth` only ever sees the cookie), so it never
  // satisfies isAuth here. Let any bearer-carrying API request through to its
  // route handler — requireOrg()/requireAuth() in lib/api.ts do the real,
  // DB-backed verification of that token. An invalid/expired bearer token
  // still gets rejected, just by the route itself instead of by this blanket
  // check, matching what already happens for cookie sessions.
  const hasBearerAuth = isApi && /^Bearer\s+/i.test(req.headers.get("authorization") || "");

  if (!isAuth && !hasBearerAuth) {
    if (isApi) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const login = new URL("/login", req.nextUrl);
    // A scanned approval card comes back to the card after signing in. Nothing else does: the login page checks the same shape.
    if (/^\/supply-chain\/approval-card\/[0-9a-f]{32}$/.test(path)) login.searchParams.set("next", path);
    return NextResponse.redirect(login);
  }

  // Every authenticated request carries its real path to the route handler, so
  // requireOrg() can refuse an API route whose module the org doesn't have
  // (lib/modules.ts API_OWNERS). Always SET, never passed through: a value the
  // client sent is overwritten here, so it can't be used to dodge the check.
  const pass = () => {
    const headers = new Headers(req.headers);
    headers.set(APP_PATH_HEADER, path);
    headers.set(APP_METHOD_HEADER, req.method);
    return NextResponse.next({ request: { headers } });
  };

  // Admin panel — platform_admin and super_admin only
  if (isAdmin) {
    if (role !== "platform_admin" && role !== "super_admin") {
      if (isApi) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      return NextResponse.redirect(new URL("/dashboard", req.nextUrl));
    }
    return pass();
  }

  // Rep users can only access /rep-portal and /api routes
  if (role === "rep") {
    if (!isRepPortal && !isApi) {
      return NextResponse.redirect(new URL("/rep-portal", req.nextUrl));
    }
    return pass();
  }

  // Employee logins exist to fill the owner's own timesheet and read their own
  // reports. Pages: /my-time only. APIs: requireOrg() confines the role to
  // /api/resources/me/** (lib/api.ts), so this only has to keep them off the app shell.
  if (role === "employee") {
    const isMyTime = path === "/my-time" || path.startsWith("/my-time/");
    if (!isMyTime && !isApi) {
      return NextResponse.redirect(new URL("/my-time/dashboard", req.nextUrl));
    }
    return pass();
  }

  // Floor logins see the floor station and nothing else; requireOrg() is the control on the API side.
  if (role === FLOOR_ROLE) {
    if (!isFloorPage(path) && !isApi) {
      return NextResponse.redirect(new URL(FLOOR_HOME, req.nextUrl));
    }
    return pass();
  }

  // Non-rep admin/users cannot access rep portal
  if (isRepPortal && role !== "rep") {
    return NextResponse.redirect(new URL("/dashboard", req.nextUrl));
  }

  // "/" is the public landing page — let it render even for logged-in users.
  // They can click "Open dashboard" from there.
  return pass();
});

export const config = {
  // Exclude assets that must be served raw (never auth-redirected):
  //  - kill-switch service worker scripts (real JavaScript)
  //  - SEO files: robots.txt, sitemap.xml, and the generated OG image
  //  - Google site-verification files (public/googleXXXX.html)
  //
  // The verification files matter more than they look. Google fetches
  // https://primeaccountax.com/google<token>.html anonymously and expects the
  // file's contents back. Without this exclusion the request falls through to
  // the catch-all below, is treated as an authenticated page, and is redirected
  // to /login — so Google sees a login page instead of the token and
  // verification fails, with nothing in our logs to explain why. That in turn
  // blocks the OAuth consent-screen review, which is the only thing standing
  // between us and Gmail sending.
  //
  // Same class of failure as the portal links behind Vercel Deployment
  // Protection: the request never reaches the file, so the file looks wrong.
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|sw.js|service-worker.js|robots.txt|sitemap.xml|opengraph-image|google[0-9a-f]+\.html).*)",
  ],
};
