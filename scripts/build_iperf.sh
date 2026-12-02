#!/bin/sh
# Build the pinned ESnet release as a universal, standalone client.
set -eu
helpers=$1
licenses=$2
minimum=$3
version=3.22.1
digest=de018b5252e2a7068c89fac8b35a295d83334f2b7814aa9532a2a8107b04a4a9
cache="${XDG_CACHE_HOME:-$HOME/Library/Caches}/SignalAtlas-build"
archive="$cache/iperf-$version.tar.gz"
build=$(mktemp -d /tmp/atlas-iperf.XXXXXXXX)
pending_cache=
trap 'rm -rf -- "$build"; if test -n "$pending_cache"; then rm -f -- "$pending_cache"; fi' EXIT
trap 'exit 130' INT
trap 'exit 143' HUP TERM
mkdir -p "$cache" "$helpers" "$licenses"
valid() { test -f "$1" && test "$(/usr/bin/shasum -a 256 "$1" | cut -d' ' -f1)" = "$digest"; }
if ! valid "$archive"; then
    pending_cache=$(mktemp "$cache/.iperf-source.XXXXXXXX")
    /usr/bin/curl -fsSL --proto '=https' --proto-redir '=https' --max-time 90 \
        "https://downloads.es.net/pub/iperf/iperf-$version.tar.gz" -o "$pending_cache"
    valid "$pending_cache" || { echo 'iPerf3 archive checksum mismatch' >&2; exit 1; }
    /bin/mv -f "$pending_cache" "$archive"
    pending_cache=
fi
/usr/bin/tar -xzf "$archive" -C "$build"
source_dir="$build/iperf-$version"
for arch in arm64 x86_64; do
    mkdir "$build/$arch"
    (
        cd "$build/$arch"
        CC=/usr/bin/clang CFLAGS="-O2 -arch $arch -mmacosx-version-min=$minimum" \
        LDFLAGS="-arch $arch -mmacosx-version-min=$minimum" \
            "$source_dir/configure" --host="$arch-apple-darwin" --disable-shared --enable-static \
                --without-openssl --without-sctp > configure.log 2>&1 || { tail -24 configure.log >&2; exit 1; }
        /usr/bin/make -j4 -C src iperf3 > build.log 2>&1 || { tail -24 build.log >&2; exit 1; }
    )
done
/usr/bin/lipo -create "$build/arm64/src/iperf3" "$build/x86_64/src/iperf3" -output "$helpers/iperf3"
/bin/cp "$source_dir/LICENSE" "$licenses/iperf3.txt"
for arch in arm64 x86_64; do /usr/bin/lipo "$helpers/iperf3" -verify_arch "$arch"; done
if /usr/bin/otool -L "$helpers/iperf3" | /usr/bin/awk '/compatibility version/ && $1 !~ "^(/usr/lib/|/System/Library/)" { found=1 } END { exit !found }'; then
    echo 'iPerf3 depends on a non-system library' >&2
    exit 1
fi
