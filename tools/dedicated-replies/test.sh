#!/bin/sh
# Temporary fake roots only. The signed fixture refuses all invocations.
set -eu
cd "$(dirname "$0")"
umask 077
temp="$(mktemp -d "${TMPDIR:-/tmp}/replies-check.XXXXXXXX")"
trap 'rm -rf "$temp"' EXIT
export TMPDIR="$temp" CLANG_MODULE_CACHE_PATH="$temp/clang"
if SIGN_IDENTITY=- ./build.sh "$temp/unsigned" 2>/dev/null; then exit 1; fi
./build.sh --fixture "$temp/build"
app="$temp/build/Theseus Replies.app"
/usr/bin/codesign --display --verbose=2 "$app" 2>&1 | grep '^Identifier=local.theseus.replies$'
set -- -swift-version 5 -target "$(uname -m)-apple-macos13.0" -warnings-as-errors \
    -module-cache-path "$temp/theseus-replies-swift" Files.swift Database.swift Text.swift Images.swift Messages.swift Spool.swift Reader.swift
/usr/bin/xcrun swiftc "$@" -typecheck main.swift
/usr/bin/xcrun swiftc "$@" -DOFFLINE tests/Fixture.swift -o "$temp/fixture"
/usr/bin/xcrun clang -fobjc-arc -Wall -Wextra -Werror -Wno-deprecated-declarations -mmacosx-version-min=13.0 \
    -framework Foundation tests/Archive.m -o "$temp/archive"
"$temp/archive" > "$temp/streams"
/usr/bin/python3 -I -B -S tests/test_reader.py "$temp" -v
