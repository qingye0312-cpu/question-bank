#!/bin/sh
# Pull the Let's Encrypt certificate from the Aliyun HTTP-01 issuer and
# atomically switch OrangePi's Caddy certificate when it changes.
set -eu

QBANK_ROOT="${QBANK_ROOT:-$HOME/qbank}"
CERT_ROOT="$QBANK_ROOT/certs/qbank.acharrystar.top"
VERSIONS="$CERT_ROOT/versions"
TMP="$QBANK_ROOT/tmp/qbank-cert-pull.$$"
LOG="$QBANK_ROOT/logs/qbank-cert-pull.log"
SSH_KEY="$QBANK_ROOT/ssh/qbank-cert-pull"
KNOWN_HOSTS="$QBANK_ROOT/ssh/known_hosts"
REMOTE="${QBANK_CERT_REMOTE:-root@8.141.124.97}"

mkdir -p "$VERSIONS" "$TMP" "$(dirname "$LOG")"
chmod 700 "$QBANK_ROOT/ssh" 2>/dev/null || true

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$LOG"
}

cleanup() {
  rm -rf "$TMP"
}
trap cleanup EXIT HUP INT TERM

fail() {
  log "FAILED: $*"
  exit 1
}

[ -s "$SSH_KEY" ] || fail "missing SSH key: $SSH_KEY"
[ -s "$KNOWN_HOSTS" ] || fail "missing known_hosts: $KNOWN_HOSTS"

# The Aliyun authorized_keys entry forces qbank-cert-export, which streams a
# tar containing fullchain.pem and privkey.pem. A normal shell is not available.
if ! ssh -i "$SSH_KEY" -o IdentitiesOnly=yes -o BatchMode=yes \
  -o UserKnownHostsFile="$KNOWN_HOSTS" -o StrictHostKeyChecking=yes \
  -T -o ConnectTimeout=20 "$REMOTE" > "$TMP/cert.tar"; then
  fail "certificate export over SSH failed"
fi

tar -C "$TMP" -xf "$TMP/cert.tar" || fail "certificate tar is invalid"
[ -s "$TMP/fullchain.pem" ] || fail "fullchain.pem is empty"
[ -s "$TMP/privkey.pem" ] || fail "privkey.pem is empty"

openssl x509 -in "$TMP/fullchain.pem" -noout -checkend 86400 >/dev/null 2>&1 \
  || fail "certificate expires within 24 hours"
openssl x509 -in "$TMP/fullchain.pem" -noout -ext subjectAltName 2>/dev/null \
  | grep -q 'DNS:qbank\.acharrystar\.top' \
  || fail "certificate SAN does not contain qbank.acharrystar.top"

cert_pub=$(openssl x509 -in "$TMP/fullchain.pem" -pubkey -noout \
  | openssl pkey -pubin -outform DER 2>/dev/null | sha256sum | awk '{print $1}')
key_pub=$(openssl pkey -in "$TMP/privkey.pem" -pubout -outform DER 2>/dev/null \
  | sha256sum | awk '{print $1}')
[ -n "$cert_pub" ] && [ "$cert_pub" = "$key_pub" ] || fail "certificate and key do not match"

if [ -s "$CERT_ROOT/current/fullchain.pem" ] && [ -s "$CERT_ROOT/current/key.pem" ] \
  && cmp -s "$TMP/fullchain.pem" "$CERT_ROOT/current/fullchain.pem" \
  && cmp -s "$TMP/privkey.pem" "$CERT_ROOT/current/key.pem"; then
  log "certificate unchanged; restart skipped"
  exit 0
fi

previous=""
if [ -L "$CERT_ROOT/current" ]; then
  previous=$(readlink -f "$CERT_ROOT/current" 2>/dev/null || true)
fi

version="$VERSIONS/$(date -u +%Y%m%dT%H%M%SZ)-certbot"
mkdir -p "$version"
cp "$TMP/fullchain.pem" "$version/fullchain.pem"
cp "$TMP/privkey.pem" "$version/key.pem"
chmod 755 "$version"
chmod 644 "$version/fullchain.pem"
chmod 600 "$version/key.pem"

ln -sfn "versions/$(basename "$version")" "$CERT_ROOT/current.new"
mv -Tf "$CERT_ROOT/current.new" "$CERT_ROOT/current"

# Caddy caches certificates loaded through the tls directive; a plain
# `caddy reload` can keep serving the previous certificate until restart.
systemctl --user restart qbank-caddy.service >>"$LOG" 2>&1 || true
sleep 2
if ! systemctl --user is-active --quiet qbank-caddy.service; then
  log "caddy failed after certificate switch; rolling back"
  if [ -n "$previous" ] && [ -d "$previous" ]; then
    ln -sfn "versions/$(basename "$previous")" "$CERT_ROOT/current.new"
    mv -Tf "$CERT_ROOT/current.new" "$CERT_ROOT/current"
    systemctl --user restart qbank-caddy.service >>"$LOG" 2>&1 || true
  fi
  fail "caddy restart failed"
fi

# Keep the newest five certificate versions for quick rollback.
ls -1dt "$VERSIONS"/* 2>/dev/null | tail -n +6 | while IFS= read -r old; do
  case "$old" in
    "$CERT_ROOT/current") ;;
    *) rm -rf "$old" ;;
  esac
done

log "certificate updated: $version; caddy restarted"
