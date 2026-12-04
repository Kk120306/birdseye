#!/usr/bin/env bash
# Downloads a pinned static arm64 busybox into images/out/busybox.
#
# busybox is one program that acts as ls, cat, sh, uname, and about 300 other basic commands.
# It gives the VM standard tools until M6 replaces the initrd with a full Linux system.
#
# Pinned, not "latest": the version and checksum below only change when we choose to upgrade.
# Debian's static build has no shared library dependencies, so it runs in our bare initrd.
set -euo pipefail

BUSYBOX_VERSION="1.37.0-6+b10"
DEB_NAME="busybox-static_${BUSYBOX_VERSION}_arm64.deb"
DEB_URL="https://deb.debian.org/debian/pool/main/b/busybox/${DEB_NAME}"
# deb.debian.org drops a version once a newer one replaces it.
# snapshot.debian.org keeps every version forever, addressed by the file's SHA-1.
DEB_SNAPSHOT_URL="https://snapshot.debian.org/file/b2b9059c9d3f821f8c696ba490ea3ca5fb5244e4"
DEB_SHA256="f907596aa4d8756d0cf26295b59cdbed56b30710ebab4b98bca3fa4e793ca19c"

OUT="$(cd "$(dirname "$0")" && pwd)/out"
mkdir -p "$OUT"
# Work in a temporary folder inside out/, so the final mv is atomic and an interrupted
# download never leaves a half-written busybox behind.
WORK="$(mktemp -d "$OUT/.fetch-busybox.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

echo "Downloading ${DEB_NAME}"
curl --fail --location --progress-bar "$DEB_URL" -o "$WORK/busybox.deb" || {
  echo "Not on deb.debian.org anymore, downloading from snapshot.debian.org"
  curl --fail --location --progress-bar "$DEB_SNAPSHOT_URL" -o "$WORK/busybox.deb"
}
echo "${DEB_SHA256}  $WORK/busybox.deb" | shasum -a 256 --check --quiet

# A .deb is an ar archive holding data.tar.xz, which holds the files it installs.
# bsdtar reads both formats.
bsdtar -xf "$WORK/busybox.deb" -C "$WORK" data.tar.xz
bsdtar -xf "$WORK/data.tar.xz" -C "$WORK" ./usr/bin/busybox

mv "$WORK/usr/bin/busybox" "$OUT/busybox"

echo
file "$OUT/busybox"
