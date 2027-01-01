#!/bin/sh
# Build only. No loading, installation, enrollment or permission changes.
set -eu
cd "$(dirname "$0")"
if [ "$#" = 2 ] && [ "$1" = --fixture ]; then
    shift
    signing=-
    define=-DFIXTURE_APP
else
    signing=${SIGN_IDENTITY:-}
    case "$signing" in
        *[!0-9a-fA-F]*|'') echo 'A stable signing certificate fingerprint is required.' >&2; exit 64 ;;
    esac
    [ "${#signing}" = 40 ] || exit 64
    define=
fi
[ "$#" = 1 ] && [ "${1#/}" != "$1" ] || exit 64
app="$1/Theseus Replies.app"
mkdir -p "$1"
mkdir "$app"
mkdir -p "$app/Contents/MacOS"
/usr/bin/plutil -lint Info.plist local.theseus.replies.plist
/bin/cp Info.plist "$app/Contents/Info.plist"
/usr/bin/xcrun swiftc -swift-version 5 -target "$(uname -m)-apple-macos13.0" -O -warnings-as-errors \
    -module-cache-path "${TMPDIR:-/tmp}/theseus-replies-swift" $define \
    Files.swift Database.swift Text.swift Images.swift Messages.swift Spool.swift Reader.swift main.swift \
    -o "$app/Contents/MacOS/TheseusReplies"
/usr/bin/codesign --sign "$signing" --options runtime --timestamp=none "$app"
/usr/bin/codesign --verify --strict --verbose=2 "$app"
