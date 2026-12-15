---
id: edi-gateway-and-operations
title: EDI gateway, courier and operations
modules: [edi]
code: [gateway/**, lib/edi/gateway-auth.ts, lib/edi/gateway-server.ts, lib/edi/gateway-health.ts, lib/edi/gateway-watch-server.ts, inngest/functions/edi-gateway-watchdog.ts, app/api/public/edi-gateway, app/api/edi/gateways]
---
# EDI gateway, courier and operations

## What this is
The app runs on Vercel and cannot listen for SFTP or AS2 connections. So each organisation can have a **gateway**: a small server running SFTPGo (partners push files by SFTP), OpenAS2 (AS2 in and out) and a **courier** program that moves files between those and the app. The gateway is only a courier. Partner profiles, control numbers, translation to and from X12, and acknowledgements all stay in the app. Gateway use is optional: a partner on `manual` transport needs no gateway.

## Vocabulary
- **Gateway credential**: a secret `egw_...` (256 random bits) that identifies one organisation to the app. Stored only as a SHA-256 hash plus the last four characters.
- **Courier**: the Node program in `gateway/courier/`, polling every 30 seconds by default.
- **Claim**: when the courier takes an outbound file; sets `claimed_at` and counts an attempt.
- **Gateway reference** (`gatewayRef`): the partner's name in `courier.json`. Must match the partner profile in the app.
- **MDN**: AS2 delivery receipt. **Host key**: an SFTP server's fingerprint, pinned per partner.
- **Silent**: the app has not heard from the courier for 15 minutes.
- **Watchdog**: the app's five-minute job that judges gateway health and alerts admins.

## How it works
### Setup (one organisation)
1. Org admin turns on `edi`, then creates a credential: `POST /api/edi/gateways {name}`. The secret is returned ONCE in that response and never again. (There is no screen for this; it is API only.) At most 10 active credentials per organisation. The gateway routes under `/api/public/edi-gateway` are refused to AI connections because `/api/public` is on the AI deny-list (`lib/mcp/policy.ts`); `/api/edi` is on it too.
2. On each partner in the app set transport `sftp` or `as2` and a gateway reference.
3. On the server: put the secret in `.env` as an environment variable named in `courier.json` (`tokenEnv`), list the org and each partner under the same gateway reference, create SFTPGo users and/or OpenAS2 partnerships (README steps in `gateway/README.md`).
4. Start with `docker compose up -d --build`. Four services: `courier`, `sftpgo`, `openas2` (an image built on the server from OpenAS2 v4.15.0, no published image exists), `caddy` (TLS in front of AS2).

### Outbound
1. The courier calls `GET /api/public/edi-gateway/outbound?limit=10` with `Authorization: Bearer egw_...`.
2. The app **claims** up to 25 files in one atomic `UPDATE ... FOR UPDATE SKIP LOCKED` statement, so two pollers can never receive the same file. Eligible: direction `out`, status `generated`, partner enabled, transport not `manual`, gateway reference set, fewer than 5 attempts, and either unclaimed or claimed more than 10 minutes ago (stale).
3. Per file the courier delivers: **SFTP** (connects only if the server's SHA256 host key equals the pinned `hostKey`, uploads the file to the partner's `remoteDir`) or **AS2** (writes the file into OpenAS2's `outbox/<partner AS2 id>/`, then waits up to `as2WaitSeconds` (default 150) for it to appear in `sent/<id>/`; an error folder means refused).
4. The courier reports `POST /api/public/edi-gateway/outbound/[id] {delivered, detail, attempt}`. Delivered: the file is marked sent exactly as a person's "Mark sent" does it (and the PO/SO `sent_at` is stamped). Failed: the claim is released with the reason in `delivery_error`; the next poll offers it again until 5 attempts are used, after which it waits for a person.

### Inbound
- SFTP partners push into `/data/inbound/<org>/<partner reference>/`; OpenAS2 puts received AS2 files in `<their id>-<our id>/inbox/`.
- The courier posts each file (after it has been still for 3 seconds) to `POST /api/public/edi-gateway/inbound {fileName, content}`. The app runs `receiveEdiFile`, exactly as for a person's upload. The file name is only a label; characters other than letters, digits, `.`, `_`, `-` become `_`.
- Courier outcome handling: HTTP 2xx -> moved to `inbound-done/<org>/processed`; 429, 5xx, 401, 403 -> left in place and retried next cycle; any other refusal (for example no matching partner, bad envelope) -> moved to `inbound-done/<org>/rejected`. Files over 2 MB are rejected locally.

### Monitoring
- Every five minutes the courier posts `{diskFreePct, certDaysLeft, backupAgeHours}` to `POST /api/public/edi-gateway/status` (body at most 2,000 bytes; values must be plain bounded numbers).
- The Inngest job `edi-gateway-watchdog` (every five minutes) judges each live credential and alerts the organisation's active admins (`company_admin`, `super_admin`) by an in-app notification of kind `gateway_problem` and an email.
- Problems and thresholds (lib/edi/gateway-health.ts): `silent` (no courier call for more than 15 minutes, only once the credential has ever been used), `disk_low` (below 15% free), `cert_expiring` (under 14 days, or expired), `cert_unchecked` (courier could not read the certificate), `backup_stale` (older than 30 hours, or never), `files_stuck` (outbound files that used all 5 attempts). Host measurements count only while the report is under 30 minutes old.
- Alerts repeat at most every 6 hours while the problem remains (the notification table is the idempotency record; the email is sent only when a new notification was just created). The email needs `SYSTEM_SMTP_*` configured in the app environment.

### Backups
`gateway/ops/backup.sh`, nightly at 02:30 by cron on the server: pauses the services that write databases for the seconds their volume copies, archives every volume plus `.env`, `courier.json`, `Caddyfile`, `docker-compose.yml`, `secrets/`, encrypts with AES-256 using the passphrase file (`/root/.gateway-backup-pass`, mode 600), reads the archive back to prove it is readable, optionally copies it off the server (`OFFSITE_CMD`), keeps 14 days, and only then touches `backups/LAST_OK`. The courier reports that marker's age. `restore.sh` unpacks into a folder after checking the checksum and never overwrites live volumes.

## Rules the system enforces
- The organisation is whatever the credential belongs to. No gateway route reads an org id from a request body or URL; every query carries the credential's org. (lib/edi/gateway-server.ts)
- Credential format: `Authorization: Bearer egw_` plus exactly 43 base64url characters; anything else is 401. Revoked or unknown is 401. (lib/edi/gateway-auth.ts)
- The `edi` module must be on for the credential's organisation, else 403. Rate limits: 600 calls per minute per client IP (checked BEFORE the database lookup) and 1,200 per minute per credential, else 429. (lib/edi/gateway-server.ts)
- Delivered is refused unless the file was actually claimed (409); a voided file cannot be reported delivered (409); reporting a file already sent returns success without change. (lib/edi/gateway-server.ts)
- A failure report must carry the attempt number the claim handed out; a late report from an overtaken courier does not free the newer holder's claim (it answers `stale`). (lib/edi/gateway-server.ts)
- Only files of partners that are enabled, with transport sftp/as2 and a gateway reference, are ever offered. Manual-transport files are never claimed. (lib/edi/gateway-server.ts)
- Credential secrets are never returned again after creation, listed only by name, last four characters, last used and revoked time. Create and revoke are audited (`edi_gateway_created`, `edi_gateway_revoked`). Revoking takes effect on the next call. (lib/edi/gateway-server.ts)
- Credential management is admin-only; gateway routes are under `/api/public/...` (no login cookie) and AI connections cannot reach them. (app/api/edi/_shared.ts, lib/mcp/policy.ts)
- All gateway routes export `fetchCache = "force-no-store"` and `revalidate = 0`; without this Next 14 cached the database fetches inside the polled GET, replaying an empty answer and letting a revoked credential keep working. Any new polled route reading the database needs the same. (app/api/public/edi-gateway/*)
- Inbound body limit about 2.5 MB checked on the bytes actually read, not only the header. (app/api/public/edi-gateway/inbound/route.ts)
- Courier config: HTTPS base URL only; tenant, partner reference and AS2 ID names must be plain segments; an SFTP partner must have a `hostKey` (SHA256 form or 64 hex digits) and a key file or password variable; one AS2 partner ID may be used by only one partner across all organisations. A path from the app or config is reduced to a plain file name so nothing lands outside its folder. (gateway/courier/lib.mjs)
- Courier refuses delivery if the partner's transport in `courier.json` differs from the app's profile. (gateway/courier/courier.mjs)

## What it reads and writes
`edi_gateways` (credential hash, last used, revoked, `status` jsonb, `status_at`); `edi_messages` (`claimed_at`, `delivery_attempts`, `delivery_error`, plus the usual); `edi_partners` (`transport`, `gateway_ref`); `notifications`, `audit` events; reads `organisations`, `user_organisations`, `users` for admin alerts. On the server: Docker volumes `gateway-data`, `sftpgo-state`, `openas2-config`, `openas2-data`, `caddy-data`.

## Screens and routes
- App routes: `GET,POST /api/edi/gateways`, `DELETE /api/edi/gateways/[id]` (admin). Public: `POST /api/public/edi-gateway/inbound`, `GET /api/public/edi-gateway/outbound`, `POST /api/public/edi-gateway/outbound/[id]`, `POST /api/public/edi-gateway/status`.
- Gateway/health shows in `/supply-chain/edi`; there is no gateway credential screen and no transport field in the partner drawer.
- Server: `gateway/README.md` is the operating guide; `gateway/courier.example.json` is the config template.

## Ask the user when...
- The user wants a new gateway credential or to revoke one: confirm the name and that the old server will be updated; the secret can only be shown once.
- A file is "stuck" (5 failed attempts): ask whether to fix the partner's delivery settings and re-offer, or void and regenerate. Do not assume.
- An alert says silent/disk/certificate/backup: ask who administers the server; the agent cannot fix the server.
- A partner changed its SFTP server key: the pinned `hostKey` must be re-confirmed with the partner by a person.
- Before any go-live: certificates must be the organisation's own (the shipped sample certificates and the `testas2` keystore password are public test values).

## Never do / the system refuses
- Never reveal, log or ask for a gateway secret in chat; if one leaks, revoke it and create a new one.
- Never mark a file delivered unless the courier reports it; do not report delivery by hand to clear a stuck file.
- Do not reduce SFTP safety (host key pinning) or AS2 signing/encryption to make a partner connect.
- A file voided after it was claimed can still be delivered by the courier; do not void a file that a gateway may be holding.
- Backups hold partner credentials and private keys: the passphrase must be kept OFF the server; a backup kept only on its own server does not survive losing it.

## Known gaps, not built
- Proven only against production's Test Organization with FAKE partners: an SFTP round trip and AS2 loopback round trips (real signing, AES-256 encryption with SHA-256, a 2048-bit RSA certificate, asynchronous MDN through Caddy). NOT proven: a real partner, a certificate exchange with someone else's key, large files.
- No off-site backup is configured (`OFFSITE_CMD` unset). Backup/restore were tested on the server; the monitoring email has not been seen firing in production.
- The provisioning job that renders partner configuration from the database does not exist: `courier.json`, SFTPGo users and OpenAS2 partnerships are edited by hand.
- Known and accepted: a courier that stalls past the 10-minute stale window and is overtaken can deliver a file the new holder also delivers (use a short delivery timeout); an AS2 receipt that arrives after the courier's wait can cause a resend; not checked whether the gateway keeps working for a suspended or cancelled organisation.
- Docker's published ports bypass `ufw`: a service is public only if it has a `ports:` entry (SFTP 2022, Caddy 80/443; the SFTPGo admin UI is bound to localhost).
- The test server named in CLAUDE.md is a small Hetzner machine in Helsinki used as the test gateway; production gateways and a production domain are not set up here.

## Discrepancies
- CLAUDE.md (2026-12-09) says the gateway is "not yet rented or built" and costs about 18 EUR a month; the later entry (2026-12-10) says it was built and run on a EUR 5.99 test server. Code and `gateway/` exist and work in test; the 18 EUR figure was the plan.
- CLAUDE.md lists the rate limit as 1,200 calls a minute per credential only. Code also limits 600 per minute per IP before the lookup.
- CLAUDE.md says the status report happens "every 5 minutes" and silence is "15 minutes": confirmed in code. It says a file is offered at most 5 times: confirmed (`MAX_DELIVERY_ATTEMPTS = 5`, stale claim 10 minutes).
- CLAUDE.md claims "Monitoring ... Not verified end to end against production": still true; and the courier's host report requires `GATEWAY_HOST` and the backup marker, otherwise the values are null (certificate unchecked alert).
