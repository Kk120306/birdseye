#!/usr/bin/env bash
# Downloads a pinned Ubuntu 24.04 arm64 kernel and initrd into images/out/.
#
# Pinned, not "latest": the release and checksums below only change when we choose to upgrade.
# The checksums come from that release's SHA256SUMS file.
set -euo pipefail

RELEASE="release-20261017"
BASE="https://cloud-images.ubuntu.com/releases/noble/${RELEASE}/unpacked"
KERNEL_NAME="ubuntu-24.04-server-cloudimg-arm64-vmlinuz-generic"
INITRD_NAME="ubuntu-24.04-server-cloudimg-arm64-initrd-generic"
KERNEL_SHA256="353bab8eeaad9caf931dd85fd7a7bf8800d2669d759c0369ffaba7abc03a7aff"
INITRD_SHA256="86e1b682fc0655e7b6d455c44f8ea2d7f0d35a8ff097e292da6ee46a206041fd"

OUT="$(cd "$(dirname "$0")" && pwd)/out"
mkdir -p "$OUT"

fetch() {
  local name="$1" sha="$2" dest="$3"
  echo "Downloading ${name}"
  curl --fail --location --progress-bar "${BASE}/${name}" -o "${dest}"
  echo "${sha}  ${dest}" | shasum -a 256 --check --quiet
}

fetch "$KERNEL_NAME" "$KERNEL_SHA256" "$OUT/vmlinuz.download"
fetch "$INITRD_NAME" "$INITRD_SHA256" "$OUT/initrd"

# On Apple Silicon, VZLinuxBootLoader needs an uncompressed arm64 kernel Image.
# Ubuntu ships it gzip-compressed, which starts with the bytes 1f 8b.
if [[ "$(head -c 2 "$OUT/vmlinuz.download" | xxd -p)" == "1f8b" ]]; then
  gunzip --stdout "$OUT/vmlinuz.download" > "$OUT/vmlinuz"
  rm "$OUT/vmlinuz.download"
else
  mv "$OUT/vmlinuz.download" "$OUT/vmlinuz"
fi

echo
file "$OUT/vmlinuz" "$OUT/initrd"
