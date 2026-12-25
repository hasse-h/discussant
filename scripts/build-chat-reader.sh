#!/bin/sh
# Builds src/assets/MeetingChatReader (arm64 macOS) from src/native/MeetingChatReader.swift.
set -eu
cd "$(dirname "$0")/.."
mkdir -p src/assets
out=src/assets/MeetingChatReader
rm -f "$out"
set -- -O -target arm64-apple-macos12 src/native/MeetingChatReader.swift -o "$out"
# Some Command Line Tools installs ship a stale usr/include/swift/module.modulemap next to
# bridging.modulemap, which fails every AppKit/Vision import with "redefinition of module 'SwiftBridging'".
# Hide the stale copy for this build only.
inc="$(xcode-select -p)/usr/include/swift"
if [ -f "$inc/module.modulemap" ] && [ -f "$inc/bridging.modulemap" ]; then
    tmp="$(mktemp -d)"
    trap 'rm -rf "$tmp"' EXIT
    : >"$tmp/empty.modulemap"
    printf '{"version":0,"roots":[{"type":"file","name":"%s","external-contents":"%s"}]}\n' "$inc/module.modulemap" "$tmp/empty.modulemap" >"$tmp/overlay.yaml"
    set -- "$@" -vfsoverlay "$tmp/overlay.yaml" -Xcc -ivfsoverlay -Xcc "$tmp/overlay.yaml"
fi
swiftc "$@"
echo "Built $out"
