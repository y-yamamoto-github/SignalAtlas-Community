#!/bin/sh
# Builds the self-contained desktop app using the macOS Command Line Tools.
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
dist="$root/dist"
target="$dist/Signal Atlas.app"
mkdir -p "$dist"
stage=$(/usr/bin/mktemp -d "$dist/.signal-atlas.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM

app="$stage/Signal Atlas.app"
contents="$app/Contents"
resources="$contents/Resources"
macos="$contents/MacOS"
iconset="$stage/SignalAtlas.iconset"
mkdir -p "$macos" "$resources" "$iconset"
/bin/cp "$root/desktop/Info.plist" "$contents/Info.plist"
/usr/bin/plutil -lint "$contents/Info.plist"
/usr/bin/ditto --norsrc --noextattr --noacl "$root/static" "$resources/static"

# The square artwork includes its transparent margin. Resize directly from the original.
icon_source="$root/desktop/SignalAtlas.png"
for size in 16 32 128 256 512; do
    /usr/bin/sips -z "$size" "$size" "$icon_source" --out "$iconset/icon_${size}x${size}.png" >/dev/null
    doubled=$((size * 2))
    /usr/bin/sips -z "$doubled" "$doubled" "$icon_source" --out "$iconset/icon_${size}x${size}@2x.png" >/dev/null
done
/usr/bin/iconutil -c icns "$iconset" -o "$resources/SignalAtlas.icns"

minimum=$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$contents/Info.plist")
sdk=$(/usr/bin/xcrun --sdk macosx --show-sdk-path)
if /usr/bin/grep -q kCWPHYMode11be "$sdk/System/Library/Frameworks/CoreWLAN.framework/Headers/CoreWLANTypes.h"; then
    phy_config=SIGNAL_ATLAS_COREWLAN_11BE
else
    phy_config=SIGNAL_ATLAS_LEGACY_COREWLAN
fi
helpers="$contents/Helpers"
"$root/scripts/build_iperf.sh" "$helpers" "$resources/Licenses" "$minimum"
/usr/bin/xcrun clang -O2 -Wall -Wextra -Werror -Wno-deprecated-declarations \
    -arch arm64 -arch x86_64 "-mmacosx-version-min=$minimum" "$root/desktop/http_measure.c" -lcurl -o "$helpers/atlas-http"
for helper in "$helpers/iperf3" "$helpers/atlas-http"; do
    /usr/bin/codesign --force --sign - --timestamp=none --options runtime "$helper"
    /usr/bin/codesign --verify --strict --all-architectures "$helper"
done
for arch in arm64 x86_64; do
    /usr/bin/xcrun --sdk macosx swiftc -swift-version 5 -O -D "$phy_config" -module-name SignalAtlas \
        -target "${arch}-apple-macosx${minimum}" "$root/desktop/main.swift" "$root/desktop/Performance.swift" -o "$stage/SignalAtlas-$arch"
done
/usr/bin/lipo -create "$stage/SignalAtlas-arm64" "$stage/SignalAtlas-x86_64" -output "$macos/SignalAtlas"
/bin/chmod 755 "$macos/SignalAtlas"
/usr/bin/lipo "$macos/SignalAtlas" -verify_arch arm64
/usr/bin/lipo "$macos/SignalAtlas" -verify_arch x86_64
test -s "$resources/static/index.html"
test -s "$resources/static/mark.png"
test -s "$resources/SignalAtlas.icns"
/usr/bin/codesign --force --sign - --timestamp=none --options runtime "$app"
/usr/bin/codesign --verify --strict --all-architectures "$app"

# Publish in one filesystem operation. Failed builds leave the last bundle intact.
/usr/bin/xcrun swift - "$app" "$target" <<'SWIFT'
import Darwin
import Foundation

let staging = CommandLine.arguments[1]
let output = CommandLine.arguments[2]
if renamex_np(staging, output, UInt32(RENAME_EXCL)) == 0 {
    exit(EXIT_SUCCESS)
}
guard errno == EEXIST else {
    perror("Signal Atlas.app")
    exit(EXIT_FAILURE)
}
guard Bundle(path: output)?.bundleIdentifier == Bundle(path: staging)?.bundleIdentifier,
      (try? FileManager.default.attributesOfItem(atPath: output)[.type] as? FileAttributeType) == .typeDirectory else {
    fputs("出力先に別のファイルがあります。既存ファイルを保持しました。\n", stderr)
    exit(EXIT_FAILURE)
}
guard renamex_np(staging, output, UInt32(RENAME_SWAP)) == 0 else {
    perror("Signal Atlas.app")
    exit(EXIT_FAILURE)
}
SWIFT

printf '作成しました: %s\n' "$target"
