#!/bin/sh
# Build as an ordinary user in a fresh directory. Never install or open an app.
set -eu
cd "$(dirname "$0")"
out=${1:-"$PWD/build"}
mkdir -p "$out"
app="$out/Theseus Messages.app"
mkdir "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
/usr/bin/plutil -lint Info.plist Entitlements.plist
/bin/cp Info.plist "$app/Contents/Info.plist"
/usr/bin/osacompile -o "$app/Contents/Resources/Deliver.scpt" Deliver.applescript
/usr/bin/xcrun clang -O2 -fobjc-arc -Wall -Wextra -Werror -mmacosx-version-min=13.0 \
    -framework Cocoa -framework Carbon -framework Security Sender.m -o "$app/Contents/MacOS/TheseusMessages"
/usr/bin/codesign --sign "${SIGN_IDENTITY:--}" --options runtime --timestamp=none \
    --entitlements Entitlements.plist "$app"
/usr/bin/codesign --verify --strict --verbose=2 "$app"
