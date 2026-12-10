# EDI gateway (runs on the server)

One small server carries SFTP and AS2 files for every organisation. The app stays the source of truth
(partners, control numbers, translation, acknowledgements). This folder is only the courier and its setup.

```
partner ──SFTP──▶ SFTPGo ──▶ /data/inbound/<org>/<partner>/ ──▶ courier ──▶ app  /api/public/edi-gateway/inbound
partner ──AS2───▶ OpenAS2 ─▶ (same folder)                    ┘
app  /outbound ──▶ courier ──SFTP──▶ partner
                          └─▶ /data/as2/<org>/<partner>/outbox ──▶ OpenAS2 ──AS2──▶ partner
```

## Set up one organisation

1. In the app, turn the `edi` module on for the org, then create a gateway credential as an org admin with
   `POST /api/edi/gateways` (there is no screen for it yet). The secret (`egw_...`) is shown **once**; put it in
   `.env` as `ACME_GATEWAY_TOKEN=...`.
2. On each trading partner in the app, set Delivery to SFTP or AS2 and a **Gateway reference** (letters, digits, `.`, `_`, `-`).
3. Copy `courier.example.json` to `courier.json` and list the org and each partner by that same reference.
   Outbound SFTP partners need their host and a key file in `./secrets/`. AS2 partners only need `"transport": "as2"`.
4. Partners that push to you: create an SFTPGo user whose home is `/srv/sftpgo/data/inbound/<org>/<reference>`.
5. AS2 partners: add the partner in OpenAS2 so it reads `/data/as2/<org>/<reference>/outbox`, moves delivered files to
   `sent` and failed ones to `error`, and writes received files to `/data/inbound/<org>/<reference>`.

## Run

```
cp courier.example.json courier.json   # edit
nano .env                              # tokens
docker compose up -d --build
docker compose logs -f courier
```

## Check before first start (not yet verified)

- The OpenAS2 image name/tag and its config layout: confirm in the OpenAS2 documentation, then adjust `docker-compose.yml`.
- OpenAS2 partner XML for the sent/error folder behaviour used by `deliverAs2` in `courier/courier.mjs`.
- AS2 receive needs TLS in front (Caddy or nginx) before a real partner connects.
- Firewall: allow only SSH (22), partner SFTP (2022), AS2 (4080 or 443 via the proxy). The SFTPGo admin UI is bound to localhost.
- The courier has been unit-tested for its path and config rules only; it has not yet run against the app or a partner.

## Safety rules the courier keeps

- One credential per organisation; a file is only handled under the org whose credential fetched or received it.
- Path names from config and the app are reduced to plain segments, so no file can land outside its own folder.
- A delivery failure report echoes the attempt number the claim gave, so a late report cannot free a newer claim.
- Inbound files stay put on a temporary failure (network, 5xx, 429, 401/403) and move to `inbound-done/<org>/rejected` only when the app definitively refuses them.
- Known gap: if an AS2 receipt arrives after the courier's wait, the file may be sent again. Use the shortest wait that fits the partner.
