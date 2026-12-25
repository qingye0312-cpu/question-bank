#!/bin/sh
# Daily on-host backup of the mutable qbank data. This protects against
# accidental deletion or partial corruption; it is not an off-site backup.
set -eu

QBANK_ROOT="${QBANK_ROOT:-$HOME/qbank}"
DEST="$QBANK_ROOT/backups/data"
LOG="$QBANK_ROOT/logs/qbank-backup.log"
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
ARCHIVE="$DEST/qbank-$STAMP.tar.gz"
TMP="$DEST/.qbank-$STAMP.tar.gz.tmp"

mkdir -p "$DEST" "$(dirname "$LOG")"
chmod 700 "$QBANK_ROOT/backups" "$DEST" 2>/dev/null || true

cleanup() {
  rm -f "$TMP"
}
trap cleanup EXIT HUP INT TERM

tar -czf "$TMP" --exclude="._*" --exclude="*/._*" --exclude=".DS_Store" --exclude="*/.DS_Store" \
  -C "$QBANK_ROOT/data" qbank-auth dormitory-rotation qbank-homework-timer \
  -C "$QBANK_ROOT/desktop-updates" latest.json
tar -tzf "$TMP" >/dev/null
mv "$TMP" "$ARCHIVE"
chmod 600 "$ARCHIVE"

SIZE=$(du -h "$ARCHIVE" | awk '{print $1}')
printf '%s backup %s (%s)\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$ARCHIVE" "$SIZE" >>"$LOG"

# Keep the newest 14 daily archives.
ls -1t "$DEST"/qbank-*.tar.gz 2>/dev/null | tail -n +15 | while IFS= read -r old; do
  rm -f "$old"
done
