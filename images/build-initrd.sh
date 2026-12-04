#!/usr/bin/env bash
# Cross-compiles the Go supervisor for Linux and packs it into images/out/initrd-birdseye.
#
# An initrd is a cpio archive. The kernel unpacks it into memory and runs /init as PID 1.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="$ROOT/images/out"
STAGING="$OUT/staging"
mkdir -p "$STAGING"

[ -f "$OUT/busybox" ] || { echo "Missing $OUT/busybox: run images/fetch-busybox.sh first" >&2; exit 1; }

# GOOS/GOARCH: build for Linux on arm64, not for macOS.
# CGO_ENABLED=0: fully static binary. The initrd has no shared libraries for it to load.
echo "Building supervisor"
(cd "$ROOT/supervisor" && GOOS=linux GOARCH=arm64 CGO_ENABLED=0 \
  go build -trimpath -ldflags="-s -w" -o "$STAGING/init" .)

# The kernel connects /init's stdin, stdout, and stderr to /dev/console before running it.
# If /dev/console is missing from the archive, everything the supervisor prints goes nowhere.
# Creating a device file normally needs root, so describe the archive in an mtree spec
# and let bsdtar write the device entry (char 5,1) straight into the cpio.
cat > "$STAGING/spec.mtree" <<EOF
#mtree
./init type=file uid=0 gid=0 mode=0755 contents=$STAGING/init
./bin type=dir uid=0 gid=0 mode=0755
./bin/busybox type=file uid=0 gid=0 mode=0755 contents=$OUT/busybox
./dev type=dir uid=0 gid=0 mode=0755
./dev/console type=char uid=0 gid=0 mode=0600 device=native,5,1
./proc type=dir uid=0 gid=0 mode=0755
./sys type=dir uid=0 gid=0 mode=0755
EOF

bsdtar --format newc -cf "$OUT/initrd-birdseye" "@$STAGING/spec.mtree"

echo
bsdtar -tvf "$OUT/initrd-birdseye"
echo "Packed: $OUT/initrd-birdseye"
