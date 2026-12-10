# EDI gateway (runs on the server)

One small server carries SFTP and AS2 files for every organisation. The app stays the source of truth
(partners, control numbers, translation, acknowledgements). This folder is only the courier and its setup.

```
partner ──SFTP──▶ SFTPGo ──▶ /data/inbound/<org>/<partner>/ ──▶ courier ──▶ app  /api/public/edi-gateway/inbound
partner ──AS2───▶ OpenAS2 ─▶ <their id>-<our id>/inbox/ ──────┘
app  /outbound ──▶ courier ──SFTP──▶ partner
                          └─▶ outbox/<partner id>/ (OpenAS2's data folder) ──▶ OpenAS2 ──AS2──▶ partner
```

## Set up one organisation

1. In the app, turn the `edi` module on for the org, then create a gateway credential as an org admin with
   `POST /api/edi/gateways` (there is no screen for it yet). The secret (`egw_...`) is shown **once**; put it in
   `.env` as `ACME_GATEWAY_TOKEN=...`.
2. On each trading partner in the app, set Delivery to SFTP or AS2 and a **Gateway reference** (letters, digits, `.`, `_`, `-`).
3. Copy `courier.example.json` to `courier.json` and list the org and each partner by that same reference.
   Outbound SFTP partners need their host, a key file in `./secrets/` and **`hostKey`**, the server's SHA256 fingerprint. The courier refuses
   any server whose key differs, before sending a login or a file. Get it from the partner (or check it with them), e.g.
   `ssh-keyscan -t ed25519 sftp.partner.com | ssh-keygen -lf -`. AS2 partners need the two AS2 IDs (step 5).
4. Partners that push to you: create an SFTPGo user whose home is `/srv/sftpgo/data/inbound/<org>/<reference>`.
5. AS2 partners: build the OpenAS2 image once on the server (below), add the partner and its certificate in OpenAS2, and list it in
   `courier.json` as `{"transport":"as2","as2Id":"<their AS2 ID>","ownAs2Id":"<our AS2 ID>"}` under its gateway reference. Each
   partner AS2 ID may be used by only one partner across all organisations (OpenAS2 keeps one outbox per partner ID), and both IDs
   must be plain names (letters, digits, `.`, `_`, `-`). OpenAS2 settings the courier relies on, all in its `config` volume:
   - `config.xml`: a `pollerConfigBase.sentdir` property (`$properties.storageBaseDir$/sent/$partnership.receiver.as2_id$`) **and**
     `sentdir="$properties.pollerConfigBase.sentdir$"` on the `<pollerConfigBase>` element. Without both, OpenAS2 deletes a sent file
     and the courier cannot tell it was delivered.
   - `partnerships.xml`: every partnership we send on needs `<pollerConfig enabled="true"/>`, or its outbox is never read.
   - Received files are expected in `<their id>-<our id>/inbox/` (OpenAS2's default).
   OpenAS2 renames what it moves (`<time>-<n>-<sender>_<receiver>_<name>`); the courier matches on the original name at the end.

### Build OpenAS2 (once per server)

OpenAS2 publishes no ready-made Docker image; it is built from its own Dockerfile (pinned release):

```
git clone --depth 1 --branch v4.15.0 https://github.com/OpenAS2/OpenAs2App /opt/openas2-src
cd /opt/openas2-src && docker build -t openas2:v4.15.0 .      # about 10 minutes: it runs the project's tests
```

## Run

```
cp courier.example.json courier.json   # edit
nano .env                              # tokens
docker compose up -d --build
docker compose logs -f courier
```

## Check before first start (not yet verified)

- The sample certificates and the keystore password (`testas2`) are public test values. Before a real partner: generate your own
  2048-bit key, change the keystore password in `config.xml`, send the partner your public certificate, and import theirs (below).
- AS2 receive is HTTPS through Caddy (`Caddyfile`): set `GATEWAY_HOST` in `.env` to a name that resolves to the server. Use your own
  domain for production; the provider's default hostname was used for the test. OpenAS2 itself publishes no port.
- Firewall: allow only SSH (22), partner SFTP (2022), and 80 and 443 for Caddy. Docker's published ports bypass `ufw`, so a service is
  public if and only if it has a `ports:` entry. The SFTPGo admin UI is bound to localhost. SSH password login is off (keys only).
- SFTP host keys are pinned per partner (`hostKey`); a partner that changes its server key must be re-confirmed by hand.
- Proven so far: an SFTP round trip and AS2 loopback round trips (real signing, encryption and receipts) against the Test Organization
  on production, including **AES-256 encryption with SHA-256 signing, a 2048-bit RSA certificate and an asynchronous receipt (MDN)**
  returned through Caddy. Not proven: a real partner, a real certificate exchange with someone else's key, or large files.

## AS2 algorithms, certificates and receipts

- Per partnership in `partnerships.xml`: `encrypt` is `3des`, `aes128`, `aes192` or `aes256` (OpenAS2's own spelling; `AES256_CBC` is
  refused), `sign` is `SHA-256` (or SHA-1/-384/-512). Walmart-style partners ask for a 2048-bit RSA certificate, SHA-256 and AES.
- **Asynchronous receipt**: add `<attribute name="as2_receipt_option" value="https://<GATEWAY_HOST>/mdn"/>`. Caddy forwards `/mdn` to
  OpenAS2's receipt listener (port 10081, not published). Reload Caddy after editing its file (see the Caddyfile).
- A test identity pair (`ACME2048` / `PEER2048`, partnership `ACME2048-to-PEER2048`, AES-256 + async receipt) stays configured as a
  self-test: drop a file in `outbox/PEER2048_OID/` and expect it in `sent/PEER2048_OID/` and `ACME2048_OID-PEER2048_OID/inbox/`.
- **Certificate exchange** (inside the openas2 container, keystore `/opt/openas2/config/as2_certs.p12`):
  ```
  keytool -genkeypair -alias <ours> -keyalg RSA -keysize 2048 -sigalg SHA256withRSA -validity 730 -dname "CN=<our as2 id>,O=<company>" -keystore as2_certs.p12 -storetype PKCS12
  keytool -exportcert -rfc -alias <ours> -keystore as2_certs.p12 -file ours-public.pem     # send this PUBLIC file to the partner
  keytool -importcert -noprompt -alias <their alias> -file theirs-public.pem -keystore as2_certs.p12   # theirs, as they sent it
  ```
  The alias must equal the partner's `x509_alias` in `partnerships.xml`. Never send the keystore itself.

## Monitoring

The courier measures its host every five minutes (disk free, days left on the TLS certificate, age of the last good backup) and posts
it to the app (`POST /api/public/edi-gateway/status`). The app judges it and tells the organisation's admins by email and an in-app
notification (`gateway_problem`), at most every six hours while a problem remains. Rules: `lib/edi/gateway-health.ts`; job:
`inngest/functions/edi-gateway-watchdog.ts` (every five minutes).
- **Silent gateway** (no call for 15 minutes) is judged by the app, since a server that is down cannot report it. A credential that has
  never been used is not reported.
- Disk below 15% free, certificate under 14 days, a backup older than 30 hours (or none), and outbound files the courier gave up on after
  five attempts.

## Backups

`ops/backup.sh` runs nightly at 02:30 (`/etc/cron.d/gateway-backup`). It archives the SFTPGo, OpenAS2, courier and Caddy volumes plus
`.env`, `courier.json`, `Caddyfile`, `docker-compose.yml` and `secrets/`, encrypts the archive (AES-256) with the passphrase in
`/root/.gateway-backup-pass`, reads it back to prove it is readable, and only then touches `backups/LAST_OK`. 14 days are kept.
- **Copy the passphrase somewhere safe that is NOT this server** (a password manager). Without it a backup cannot be opened, and a
  backup kept only on the server it protects does not survive losing the server.
- **Off-site copy**: set `OFFSITE_CMD` in the cron line (for example `scp` or `rclone copy` to storage you own). When set, a backup is
  counted as good only after that copy succeeded, so a broken off-site copy raises the same alert.
- **Restore**: `ops/restore.sh <archive> [folder]` unpacks into a folder, verifying the checksum first; `--list` shows the contents.
  It never overwrites live volumes; it prints the commands to do that by hand.
- Tested: a backup was restored into a scratch folder and matched the live keystore and config; a tampered archive and a wrong
  passphrase were both refused.

## Safety rules the courier keeps

- One credential per organisation; a file is only handled under the org whose credential fetched or received it.
- Path names from config and the app are reduced to plain segments, so no file can land outside its own folder.
- A delivery failure report echoes the attempt number the claim gave, so a late report cannot free a newer claim.
- Inbound files stay put on a temporary failure (network, 5xx, 429, 401/403) and move to `inbound-done/<org>/rejected` only when the app definitively refuses them.
- Known gap: if an AS2 receipt arrives after the courier's wait, the file may be sent again. Use the shortest wait that fits the partner.
