#!/bin/sh
# Nightly encrypted backup of everything on the gateway that cannot be rebuilt from git:
#   SFTPGo users and keys, OpenAS2 certificates and its message archive, the courier's state, Caddy's certificates,
#   and the server's own config and secrets (.env, courier.json, secrets/).
# The archive is encrypted (AES-256, key derived from a passphrase file) BEFORE it leaves this script, because it
# contains partner credentials and private keys. A backup counts as good only after it has been decrypted again and
# read back, and (if OFFSITE_CMD is set) copied off this machine; only then is the LAST_OK marker touched. The courier
# reports the marker's age to the app, which alerts the organisation's admins when it goes stale.
#
# Configure with environment variables (all optional):
#   GATEWAY_DIR=/opt/gateway   BACKUP_DIR=$GATEWAY_DIR/backups   KEEP_DAYS=14   BACKUP_PASSFILE=/root/.gateway-backup-pass
#   OFFSITE_CMD='scp -i /root/.ssh/backup_key "$FILE" user@host:gateway-backups/'   (runs with $FILE set to the encrypted archive)
set -eu

GW="${GATEWAY_DIR:-/opt/gateway}"
OUT="${BACKUP_DIR:-$GW/backups}"
KEEP="${KEEP_DAYS:-14}"
PASSFILE="${BACKUP_PASSFILE:-/root/.gateway-backup-pass}"
PROJECT="${COMPOSE_PROJECT:-gateway}"
VOLUMES="sftpgo-state openas2-config openas2-data gateway-data caddy-data"

log() { echo "$(date -u +%FT%TZ) backup: $*"; }
[ -r "$PASSFILE" ] || { log "no passphrase file at $PASSFILE (create it first, see gateway/README.md)"; exit 2; }
[ "$(stat -c %a "$PASSFILE")" = "600" ] || { log "$PASSFILE must be mode 600"; exit 2; }
# The folder is world-readable so the unprivileged courier can see LAST_OK; every archive in it is mode 600 and encrypted.
mkdir -p "$OUT"; chmod 755 "$OUT"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
work="$(mktemp -d)"
paused=""
cleanup() {
  [ -n "$paused" ] && (cd "$GW" && docker compose unpause $paused >/dev/null 2>&1 || true)
  rm -rf "$work"
}
trap cleanup EXIT

# A database file copied while it is being written can be unreadable, so the two services that write to their
# volumes are frozen (not stopped: connections wait, none drop) just for the seconds their volume takes to copy.
service_of() { case "$1" in sftpgo-state) echo sftpgo;; openas2-config|openas2-data) echo openas2;; *) echo "";; esac; }
for v in $VOLUMES; do
  svc="$(service_of "$v")"
  if [ -n "$svc" ]; then (cd "$GW" && docker compose pause "$svc" >/dev/null); paused="$paused $svc"; fi
  docker run --rm -v "${PROJECT}_${v}":/v:ro -v "$work":/b alpine tar -C /v -czf "/b/${v}.tgz" .
  if [ -n "$svc" ]; then (cd "$GW" && docker compose unpause "$svc" >/dev/null); paused="$(echo "$paused" | sed "s/ $svc//")"; fi
done

files=""
for f in .env courier.json Caddyfile docker-compose.yml secrets; do [ -e "$GW/$f" ] && files="$files $f"; done
tar -C "$GW" -czf "$work/server-config.tgz" $files

archive="$OUT/gateway-$stamp.tar.enc"
tar -C "$work" -cf - . | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$PASSFILE" -out "$archive.partial"
mv "$archive.partial" "$archive"
chmod 600 "$archive"

# Read it back: a backup nobody has proved readable is a hope, not a backup.
listing="$(openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$PASSFILE" -in "$archive" | tar -tf -)"
for need in $(for v in $VOLUMES; do echo "./$v.tgz"; done) ./server-config.tgz; do
  echo "$listing" | grep -qx "$need" || { log "verification failed: $need missing from $archive"; rm -f "$archive"; exit 1; }
done
(cd "$OUT" && sha256sum "$(basename "$archive")" > "$(basename "$archive").sha256")
size="$(du -h "$archive" | cut -f1)"

if [ -n "${OFFSITE_CMD:-}" ]; then
  FILE="$archive" sh -c "$OFFSITE_CMD" || { log "off-site copy FAILED; the local backup exists but is not counted as good"; exit 3; }
  log "copied off-site"
fi

find "$OUT" -name 'gateway-*.tar.enc*' -mtime +"$KEEP" -delete
touch "$OUT/LAST_OK"; chmod 644 "$OUT/LAST_OK"
log "ok $archive ($size, verified readable)"
