#!/usr/bin/env bash
# Downloads a pinned Kata Containers arm64 guest kernel into images/out/vmlinuz.
#
# Why Kata's kernel and not a distro kernel: distro kernels ship vsock and VirtioFS as loadable
# modules, and our initrd has no way to load them. Kata builds its kernel for microVMs, with
# everything BirdsEye needs built in and module loading turned off.
#
# Pinned, not "latest": the version and checksum below only change when we choose to upgrade.
# Kata only publishes the kernel inside its full release bundle, so download the bundle,
# keep the kernel, and delete the rest.
set -euo pipefail

KATA_VERSION="4.3.1"
KERNEL_VERSION="6.18.56-208"
BUNDLE_NAME="kata-static-${KATA_VERSION}-arm64.tar.zst"
BUNDLE_URL="https://github.com/kata-containers/kata-containers/releases/download/${KATA_VERSION}/${BUNDLE_NAME}"
# The digest GitHub lists for this release asset.
BUNDLE_SHA256="2c5bf7cde334ad5307d482f45cceda496f91c9b6b96f5278c47f4f4eac1bbae6"
KERNEL_IN_BUNDLE="./opt/kata/share/kata-containers/vmlinux-${KERNEL_VERSION}"

# macOS's bsdtar is built without zstd support, so the bundle is decompressed with zstd.
command -v zstd > /dev/null || { echo "zstd is required: brew install zstd" >&2; exit 1; }

OUT="$(cd "$(dirname "$0")" && pwd)/out"
mkdir -p "$OUT"
# Work in a temporary folder inside out/, so the final mv is atomic and an interrupted
# download never leaves a half-written vmlinuz behind.
WORK="$(mktemp -d "$OUT/.fetch-kernel.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

echo "Downloading ${BUNDLE_NAME} (about 650 MB, only the 19 MB kernel is kept)"
curl --fail --location --progress-bar "$BUNDLE_URL" -o "$WORK/bundle.tar.zst"
echo "${BUNDLE_SHA256}  $WORK/bundle.tar.zst" | shasum -a 256 --check --quiet

zstd --decompress --stdout --quiet "$WORK/bundle.tar.zst" | bsdtar -xf - -C "$WORK" "$KERNEL_IN_BUNDLE"

# VZLinuxBootLoader needs an uncompressed arm64 Image, which Kata's vmlinux already is.
mv "$WORK/$KERNEL_IN_BUNDLE" "$OUT/vmlinuz"

echo
file "$OUT/vmlinuz"
