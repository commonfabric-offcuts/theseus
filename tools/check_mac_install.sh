#!/bin/bash
# Inspect the toolchain before an instance or its Python runtime is installed.
set -u
export LC_ALL=C

usage() {
    printf '%s\n' 'Usage: tools/check_mac_install.sh [--chrome ABSOLUTE_PATH] [--codex-executable ABSOLUTE_PATH]'
}

chrome=
codex=
while (( $# )); do
    case $1 in
        --help|-h) usage; exit 0 ;;
        --chrome|--codex-executable)
            if (( $# < 2 )) || [[ $2 != /* ]]; then
                printf '%s needs an absolute executable path\n' "$1" >&2
                exit 2
            fi
            case $1 in
                --chrome) chrome=$2 ;;
                --codex-executable) codex=$2 ;;
            esac
            shift 2
            ;;
        *) usage >&2; exit 2 ;;
    esac
done

repo=$(CDPATH= cd -- "$(/usr/bin/dirname -- "$0")/.." && pwd -P) || exit 2
# Read the checked-out policy without importing Python or running Codex.
chrome_pin=$(/usr/bin/sed -nE "s/^[[:space:]]*CHROME_VERSION:[[:space:]]*['\"]?([0-9.]+)['\"]?[[:space:]]*(#.*)?$/\1/p" "$repo/.github/workflows/checks.yml") || exit 2
codex_pin=$(/usr/bin/sed -nE "s/^VERSION = ['\"]([0-9A-Za-z.-]+)['\"]$/\1/p" "$repo/aim_next/codex_broker.py") || exit 2
chrome_version='^[0-9]+(\.[0-9]+){3}$'
plain_version='[0-9]{1,3}\.[0-9]+\.[0-9]+'
codex_version="^$plain_version(-[0-9A-Za-z.-]+)?$"
if ! [[ $chrome_pin =~ $chrome_version && $codex_pin =~ $codex_version ]]; then
    printf '%s\n' 'Could not read the Chrome or Codex pin from this checkout.' >&2
    exit 2
fi

failed=0
report() {
    printf '%-20s %-14s %s\n' "$1" "$2" "$3"
    [[ $2 == present ]] || failed=1
}

check_executable() {
    local name=$1 executable=$2 pattern=$3 required=$4 mode=$5 output version expected
    expected=$required
    [[ $mode != minimum ]] || expected="$required or later"
    if [[ ! -f $executable || ! -x $executable ]]; then
        report "$name" missing "expected $expected. ${executable:-No executable selected.}"
        return
    fi
    if ! output=$("$executable" --version 2>/dev/null); then
        report "$name" missing "could not run $executable (expected $expected)"
        return
    fi
    if ! [[ $output =~ $pattern ]]; then
        report "$name" 'wrong version' "unrecognized version from $executable (expected $expected)"
        return
    fi
    version=${BASH_REMATCH[1]}
    case $mode in
        exact) [[ $version == "$required" ]] ;;
        series) [[ $version == "$required".* ]] ;;
        minimum) (( 10#${version%%.*} >= required )) ;;
    esac
    if (( $? == 0 )); then
        report "$name" present "$version at $executable"
    else
        report "$name" 'wrong version' "$version at $executable (expected $expected)"
    fi
}

check_chrome() {
    local suffix='/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'
    local cache="${HOME:-}/Library/Caches/aim-chrome-for-testing/chrome"
    local candidate plist version identifier
    local -a found=()
    chrome=${chrome:-${AIM_CHROME_FOR_TESTING:-}}
    if [[ -z $chrome ]]; then
        for candidate in "$cache"/*/chrome-mac-arm64"$suffix"; do
            [[ ! -f $candidate ]] || found+=("$candidate")
        done
        if (( ${#found[@]} != 1 )); then
            report 'Chrome for Testing' missing "select one $chrome_pin executable with --chrome or AIM_CHROME_FOR_TESTING (${#found[@]} cache matches)"
            return
        fi
        chrome=${found[0]}
    fi
    if [[ $chrome != /*"$suffix" || ! -f $chrome || ! -x $chrome ]]; then
        report 'Chrome for Testing' missing "expected an absolute Chrome for Testing executable at $chrome"
        return
    fi
    # Read the bundle instead of launching a browser to ask its version.
    plist="${chrome%/MacOS/*}/Info.plist"
    if ! identifier=$(plutil -extract CFBundleIdentifier raw -o - "$plist" 2>/dev/null) ||
        [[ $identifier != com.google.chrome.for.testing ]] ||
        ! version=$(plutil -extract CFBundleShortVersionString raw -o - "$plist" 2>/dev/null) ||
        ! [[ $version =~ $chrome_version ]]; then
        report 'Chrome for Testing' 'wrong version' "could not verify the Chrome for Testing bundle at $chrome (expected $chrome_pin)"
    elif [[ $version == "$chrome_pin" ]]; then
        report 'Chrome for Testing' present "$version at $chrome"
    else
        report 'Chrome for Testing' 'wrong version' "$version at $chrome (expected $chrome_pin)"
    fi
}

# The /usr/bin/python3 shim may prompt to install developer tools on a bare Mac.
# Use the executable from the selected developer directory instead.
developer=$(xcode-select --print-path 2>/dev/null) || developer=
python=
if [[ $developer == /* ]]; then
    python="$developer/usr/bin/python3"
fi
if [[ -z $codex ]]; then
    codex=$(type -P codex) || codex=
fi

check_executable 'Xcode Python' "$python" "^Python ($plain_version)$" 3.9 series
check_executable Node "$(type -P node)" "^v($plain_version)$" 22 minimum
check_chrome
check_executable gh "$(type -P gh)" "^gh version ($plain_version)([[:space:]]|$)" 2 minimum
check_executable Codex "$codex" "^codex-cli ($plain_version(-[0-9A-Za-z.-]+)?)$" "$codex_pin" exact
exit "$failed"
