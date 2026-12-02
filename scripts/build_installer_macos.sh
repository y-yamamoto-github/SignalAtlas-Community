#!/bin/sh
# Package the self-contained app for installation in /Applications.
set -eu

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
dist="$root/dist"
app="$dist/Signal Atlas.app"
info="$app/Contents/Info.plist"

notarize=false
if [ "$#" -eq 1 ] && [ "$1" = "--notarize" ]; then
    notarize=true
elif [ "$#" -ne 0 ]; then
    printf '使い方: %s [--notarize]\n' "$0" >&2
    exit 1
fi

developer_identity() {
    kind=$1
    requested=$2
    identities=$(/usr/bin/sed -n "s/^[[:space:]]*[0-9]*) [[:xdigit:]]* \"\($kind: .*\)\"$/\1/p")
    if [ -n "$requested" ]; then
        printf '%s\n' "$identities" | /usr/bin/grep -Fx -- "$requested"
    elif [ -n "$identities" ] && [ "$(printf '%s\n' "$identities" | /usr/bin/wc -l)" -eq 1 ]; then
        printf '%s\n' "$identities"
    else
        return 1
    fi
}

if "$notarize"; then
    app_id=$(/usr/bin/security find-identity -v -p codesigning |
        developer_identity "Developer ID Application" "${SIGNAL_ATLAS_APP_IDENTITY:-}") || app_id=
    installer_id=$(/usr/bin/security find-identity -v |
        developer_identity "Developer ID Installer" "${SIGNAL_ATLAS_INSTALLER_IDENTITY:-}") || installer_id=
    if [ -z "$app_id" ] || [ -z "$installer_id" ]; then
        printf '%s\n' 'キーチェーンで有効な Developer ID Application と Developer ID Installer を選べません。証明書と対応する秘密鍵を確認してください。' >&2
        exit 1
    fi
    if [ -z "${SIGNAL_ATLAS_NOTARY_PROFILE:-}" ]; then
        printf '%s\n' 'SIGNAL_ATLAS_NOTARY_PROFILE に、notarytool で作成したキーチェーンプロファイル名を指定してください。' >&2
        exit 1
    fi
fi

if ! test -f "$info"; then
    "$root/scripts/build_macos.sh"
fi

version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$info")
minimum=$(/usr/libexec/PlistBuddy -c 'Print :LSMinimumSystemVersion' "$info")
bundle_id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$info")
package_id="$bundle_id.pkg"
output="$dist/SignalAtlas-$version-macOS-universal-unsigned.pkg"
if "$notarize"; then
    output="$dist/SignalAtlas-$version-macOS-universal.pkg"
fi
executable=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$info")

# Keep the package tied to the current web UI and refuse a damaged app.
/usr/bin/diff -qr "$root/static" "$app/Contents/Resources/static"
/usr/bin/codesign --verify --deep --strict --all-architectures "$app"
for arch in arm64 x86_64; do
    /usr/bin/lipo "$app/Contents/MacOS/$executable" -verify_arch "$arch"
done

stage=$(/usr/bin/mktemp -d "$dist/.signal-atlas-pkg.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM

payload="$stage/payload"
mkdir -p "$payload"
payload_app="$payload/Signal Atlas.app"
/usr/bin/ditto --norsrc --noextattr --noacl "$app" "$payload_app"
if "$notarize"; then
    for helper in "$payload_app/Contents/Helpers/iperf3" "$payload_app/Contents/Helpers/atlas-http"; do
        /usr/bin/codesign --force --sign "$app_id" --timestamp --options runtime "$helper"
        /usr/bin/codesign --verify --strict --all-architectures "$helper"
    done
    /usr/bin/codesign --force --sign "$app_id" --timestamp --options runtime "$payload_app"
    /usr/bin/codesign --verify --deep --strict --all-architectures "$payload_app"
fi

cat > "$stage/components.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<array>
  <dict>
    <key>RootRelativeBundlePath</key><string>Signal Atlas.app</string>
    <key>BundleIsRelocatable</key><false/>
    <key>BundleIsVersionChecked</key><true/>
    <key>BundleHasStrictIdentifier</key><true/>
    <key>BundleOverwriteAction</key><string>upgrade</string>
  </dict>
</array>
</plist>
PLIST
/usr/bin/pkgbuild --root "$payload" --component-plist "$stage/components.plist" \
    --identifier "$package_id" --version "$version" --install-location /Applications \
    "$stage/SignalAtlas.pkg"

cat > "$stage/Distribution.xml" <<XML
<?xml version="1.0" encoding="UTF-8"?>
<installer-gui-script minSpecVersion="2">
  <title>Signal Atlas</title>
  <options customize="never" require-scripts="false" hostArchitectures="arm64,x86_64"/>
  <domains enable_anywhere="false" enable_currentUserHome="false" enable_localSystem="true"/>
  <volume-check>
    <allowed-os-versions><os-version min="$minimum"/></allowed-os-versions>
  </volume-check>
  <choices-outline><line choice="signal-atlas"/></choices-outline>
  <choice id="signal-atlas" title="Signal Atlas" visible="false">
    <pkg-ref id="$package_id"/>
  </choice>
  <pkg-ref id="$package_id" version="$version">SignalAtlas.pkg</pkg-ref>
  <pkg-ref id="$package_id"><must-close><app id="$bundle_id"/></must-close></pkg-ref>
</installer-gui-script>
XML
set -- --distribution "$stage/Distribution.xml" --package-path "$stage"
if "$notarize"; then
    set -- "$@" --sign "$installer_id"
fi
/usr/bin/productbuild "$@" "$stage/product.pkg"

/usr/sbin/pkgutil --expand-full "$stage/product.pkg" "$stage/expanded"
/usr/bin/xmllint --xpath 'string(/pkg-info/@install-location)' \
    "$stage/expanded/SignalAtlas.pkg/PackageInfo" | /usr/bin/grep -Fxq /Applications
expanded_app="$stage/expanded/SignalAtlas.pkg/Payload/Signal Atlas.app"
/usr/bin/diff -qr "$payload_app" "$expanded_app"
/usr/bin/codesign --verify --deep --strict --all-architectures "$expanded_app"
if "$notarize"; then
    /usr/sbin/pkgutil --check-signature "$stage/product.pkg"
    notary_status=0
    /usr/bin/xcrun notarytool submit "$stage/product.pkg" \
        --keychain-profile "$SIGNAL_ATLAS_NOTARY_PROFILE" --wait --output-format json \
        > "$stage/notary.json" || notary_status=$?
    status=$(/usr/bin/plutil -extract status raw -o - "$stage/notary.json" 2>/dev/null) || status=
    if [ "$notary_status" -ne 0 ] || [ "$status" != "Accepted" ]; then
        /bin/cat "$stage/notary.json" >&2
        printf '%s\n' 'Appleによる公証が完了しませんでした。' >&2
        exit 1
    fi
    /usr/bin/xcrun stapler staple "$stage/product.pkg"
    /usr/bin/xcrun stapler validate "$stage/product.pkg"
    /usr/sbin/spctl --assess --type install --verbose=4 "$stage/product.pkg"
fi
/bin/mv -f "$stage/product.pkg" "$output"
printf '作成しました: %s\n' "$output"
/usr/bin/shasum -a 256 "$output"
