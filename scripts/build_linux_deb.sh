#!/bin/sh
# Build on Kali/Debian with python3 and dpkg-deb. All payload files are platform independent.
set -eu
umask 022
export LC_ALL=C
export SOURCE_DATE_EPOCH="${SOURCE_DATE_EPOCH:-0}"

root=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd)
dist="$root/dist"
version=$(python3 -c 'import plistlib, sys; print(plistlib.load(open(sys.argv[1], "rb"))["CFBundleShortVersionString"])' "$root/desktop/Info.plist")-1
mkdir -p "$dist"
stage=$(mktemp -d "$dist/.signal-atlas-deb.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP
package="$stage/pkg"
app="$package/usr/share/signal-atlas"
ui="$app/static"
install -d "$package/DEBIAN" "$package/usr/bin" "$app/desktop/linux" "$ui" \
    "$package/usr/share/applications" "$package/usr/share/icons/hicolor/128x128/apps" \
    "$package/usr/share/doc/signal-atlas"

install -m 644 "$root/app.py" "$root/wifi_radio.py" "$app/"
for file in signal_atlas.py local_server.py smoke_test.py; do
    install -m 644 "$root/desktop/linux/$file" "$app/desktop/linux/"
done
# Only application assets belong in the package, even when the working copy also has site maps or exports.
for file in index.html graph-window.html mark.png \
    style.css radio-charts.css map-view.css ssid-signal.css \
    app.js icons.js storage.js exports.js table-sort.js survey-map.js \
    map-camera.js map-gestures.js decay-picker.js map-metrics.js map-view.js \
    graph-host.js graph-window.js radio-charts.js radio-change.js radio-panel.js point-tests.js \
    signal-timeline.js ssid-signal.js; do
    install -m 644 "$root/static/$file" "$ui/"
done

# Some older source trees request a bundled background for a survey without an uploaded plan.
# Give those canvases their original aspect ratio with an empty transparent image.
if grep -q '/office-blueprint.png' "$ui/app.js" || grep -q '/office.png' "$ui/exports.js"; then
    python3 - "$ui" <<'PY'
import struct
import sys
import zlib
from pathlib import Path

def chunk(kind, data):
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

width, height = 1500, 800
header = struct.pack(">2I5B", width, height, 1, 0, 0, 0, 0)
pixels = bytes((1 + (width + 7) // 8) * height)
png = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"tRNS", b"\x00\x00")
       + chunk(b"IDAT", zlib.compress(pixels, 9)) + chunk(b"IEND", b""))
for name in ("office-blueprint.png", "office.png"):
    (Path(sys.argv[1]) / name).write_bytes(png)
PY
fi

install -m 644 "$root/desktop/linux/io.github.signalatlas.Desktop.desktop" "$package/usr/share/applications/"
install -m 644 "$ui/mark.png" "$package/usr/share/icons/hicolor/128x128/apps/signal-atlas.png"
cat > "$package/usr/bin/signal-atlas" <<'SH'
#!/bin/sh
exec /usr/bin/python3 -B /usr/share/signal-atlas/desktop/linux/signal_atlas.py "$@"
SH
chmod 755 "$package/usr/bin/signal-atlas"

if test -f "$root/LICENSE"; then
    install -m 644 "$root/LICENSE" "$package/usr/share/doc/signal-atlas/copyright"
else
    cat > "$package/usr/share/doc/signal-atlas/copyright" <<'NOTICE'
Signal Atlas
Upstream: https://github.com/y-yamamoto-github/SignalAtlas-Community
The project has not selected a license for its own source code at this time.
System dependencies are supplied separately under their respective licenses.
NOTICE
fi
cat > "$package/DEBIAN/control" <<EOF
Package: signal-atlas
Version: $version
Section: net
Priority: optional
Architecture: all
Maintainer: Signal Atlas <65648288+y-yamamoto-github@users.noreply.github.com>
Depends: python3 (>= 3.9), python3-gi, gir1.2-gtk-3.0, gir1.2-webkit2-4.1, network-manager, iw, systemd
Recommends: fonts-noto-cjk | fonts-ipafont-gothic
Homepage: https://github.com/y-yamamoto-github/SignalAtlas-Community
Description: Desktop Wi-Fi surveys and signal heatmaps
 Record measurements on a floor plan, compare access points and visualize
 channel occupancy using a Wi-Fi adapter and a local desktop window.
EOF

name="signal-atlas_${version}_all.deb"
dpkg-deb --root-owner-group -Zxz --build "$package" "$stage/$name"
mv -f -- "$stage/$name" "$dist/$name"
printf '%s\n' "$dist/$name"
