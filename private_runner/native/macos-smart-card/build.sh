#!/bin/bash
set -euo pipefail
umask 077
cd "$(dirname "$0")"
case "${1:-}" in
    --check) [[ $# == 1 ]] || exit 2; identity=- ;;
    --identity)
        if [[ $# != 2 || ! "$2" =~ ^(Apple\ Development|Developer\ ID\ Application):\ .+ ]]; then
            echo 'Specify the full Apple Development or Developer ID Application identity' >&2
            exit 2
        fi
        identity=$2 ;;
    *) echo 'Usage: ./build.sh --check | --identity "SIGNING IDENTITY"' >&2; exit 2 ;;
esac

temp="$(mktemp -d "${TMPDIR:-/tmp}/BittyCard.XXXXXXXX")"
trap 'rm -rf "$temp"' EXIT
app="$temp/Bitty Smart Card.app"
ext="$app/Contents/PlugIns/BittyToken.appex"
mkdir -p "$ext/Contents/MacOS" "$app/Contents/MacOS"
plutil -lint Info.plist TokenInfo.plist Token.entitlements
cp Info.plist "$app/Contents/Info.plist"
cp TokenInfo.plist "$ext/Contents/Info.plist"
flags=(-target arm64-apple-macosx15.0 -swift-version 6 -warnings-as-errors -module-cache-path "$temp/cache")
xcrun swiftc "${flags[@]}" -module-name BittyToken -parse-as-library -application-extension \
    -Xlinker -e -Xlinker _NSExtensionMain Card.swift TokenDriver.swift -o "$ext/Contents/MacOS/BittyToken"
xcrun swiftc "${flags[@]}" Card.swift Certificate.swift Manager.swift -o "$app/Contents/MacOS/BittySmartCard"
codesign --sign "$identity" --options runtime --timestamp=none --entitlements Token.entitlements "$ext"
codesign --sign "$identity" --options runtime --timestamp=none "$app"
codesign --verify --strict --deep --verbose=2 "$app"

if [[ $identity == - ]]; then
    xcrun swiftc "${flags[@]}" Card.swift Certificate.swift Checks.swift -o "$temp/Checks"
    "$temp/Checks"
else
    mkdir -p ../../.native-build
    out="$(mktemp -d ../../.native-build/card.XXXXXXXX)"
    mv "$app" "$out/"
    printf 'Built only: %s/Bitty Smart Card.app\n' "$out"
fi
