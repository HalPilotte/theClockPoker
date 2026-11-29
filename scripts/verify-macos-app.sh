#!/bin/bash
# Mount a dmg and verify theClockPoker.app. stapler is never pointed at the dmg.
set -euo pipefail

if [ "$#" -ne 2 ]; then
  echo "usage: verify-macos-app.sh <dmg> <darwin-arch>" >&2
  exit 1
fi

dmg=$1
arch=$2
mount_dir=$(mktemp -d)
cleanup() {
  hdiutil detach "$mount_dir" >/dev/null 2>&1 || true
  rm -rf "$mount_dir"
}
trap cleanup EXIT

hdiutil attach "$dmg" -nobrowse -readonly -mountpoint "$mount_dir"
APP="$mount_dir/theClockPoker.app"
if [ ! -d "$APP" ]; then
  echo "theClockPoker.app was not at the dmg root" >&2
  exit 1
fi

codesign --verify --deep --strict --verbose=2 "$APP"
spctl --assess --type execute --verbose "$APP"
xcrun stapler validate "$APP"
node scripts/verify-macos-details.mjs "$APP" "$arch"
