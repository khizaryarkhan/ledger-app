#!/bin/sh
# Restore a gateway backup into a folder you can inspect. It NEVER overwrites the live volumes: putting data back is
# a deliberate step you do by hand (printed at the end), because restoring over a running gateway can destroy newer files.
#
#   restore.sh <archive.tar.enc> [target-dir]      target-dir defaults to ./gateway-restore-<name>
#   restore.sh --list <archive.tar.enc>            just show what the archive holds
set -eu
PASSFILE="${BACKUP_PASSFILE:-/root/.gateway-backup-pass}"
[ -r "$PASSFILE" ] || { echo "No passphrase file at $PASSFILE. Set BACKUP_PASSFILE to the file that holds the backup passphrase."; exit 2; }

dec() { openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$PASSFILE" -in "$1"; }

if [ "${1:-}" = "--list" ]; then dec "${2:?archive}" | tar -tf -; exit 0; fi
archive="${1:?usage: restore.sh <archive.tar.enc> [target-dir]}"
target="${2:-./gateway-restore-$(basename "$archive" .tar.enc)}"
[ ! -e "$target" ] || { echo "$target already exists; choose an empty folder."; exit 2; }
if [ -r "$archive.sha256" ]; then (cd "$(dirname "$archive")" && sha256sum -c "$(basename "$archive").sha256") || { echo "Checksum mismatch: the archive is damaged."; exit 1; }; fi

mkdir -p "$target"; chmod 700 "$target"
dec "$archive" | tar -C "$target" -xf -
for f in "$target"/*.tgz; do mkdir -p "${f%.tgz}"; tar -C "${f%.tgz}" -xzf "$f"; rm -f "$f"; done
echo "Restored into $target:"; ls "$target"
cat <<EOF

To put a volume back (gateway stopped first, and only when you are sure):
  cd /opt/gateway && docker compose down
  docker run --rm -v gateway_<volume>:/v -v "\$PWD/$target/<volume>":/b alpine sh -c 'rm -rf /v/* /v/.[!.]* 2>/dev/null; cp -a /b/. /v/'
  docker compose up -d
Volumes: sftpgo-state openas2-config openas2-data gateway-data caddy-data. The server config (.env, courier.json,
Caddyfile, docker-compose.yml, secrets/) is in $target/server-config.
EOF
