#!/usr/bin/env bash
# Builds vm-helper and signs it with the virtualization entitlement.
# `swift build` produces an unsigned binary, and macOS refuses to start a VM
# from a process without com.apple.security.virtualization, so sign after every build.
set -euo pipefail

cd "$(dirname "$0")"

swift build
codesign --force --sign - --entitlements vm-helper.entitlements .build/debug/vm-helper

echo "Built and signed: $(pwd)/.build/debug/vm-helper"
