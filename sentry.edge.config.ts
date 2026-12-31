// Sentry — Edge runtime (middleware, edge routes). Inert unless SENTRY_DSN is set.
import * as Sentry from "@sentry/nextjs";
import { withoutPrivateLinks } from "@/lib/sentry-scrub";

const dsn = process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN;

Sentry.init({
  dsn,
  enabled: !!dsn,
  environment: process.env.VERCEL_ENV || process.env.NODE_ENV,
  tracesSampleRate: 0.1,
  beforeSend: event => withoutPrivateLinks(event),
  beforeSendTransaction: event => withoutPrivateLinks(event),
});
