#!/bin/sh
# Build OpenWrt .ipk packages without an SDK.
# Usage: build-ipk.sh <version> <pkg_arch> <binary|-> <outdir>
# Example: build-ipk.sh 1.0.0 aarch64_cortex-a53 ./build/wb2api ./bin
set -eu

VERSION="${1:-1.0.0}"
ARCH="${2:-all}"
BINARY="${3:--}"
OUT="${4:-bin}"
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
STAGE=$(mktemp -d)
cleanup() {
	[ "${WB2_NO_CLEAN:-0}" = "1" ] && return 0
	[ -n "$STAGE" ] && [ -d "$STAGE" ] && rm -rf "$STAGE" || true
}
trap cleanup EXIT INT TERM

mkdir -p "$OUT"

make_ipk() {
	name="$1"; pkgver="$2"; pkgarch="$3"; src="$4"; title="$5"; depends="$6"; section="$7"; category="$8"; desc="$9"
	work="$STAGE/$name"
	mkdir -p "$work/data" "$work/control"
	cp -a "$src/." "$work/data/"

	if [ "$BINARY" != "-" ] && [ "$name" = "wb2api" ]; then
		mkdir -p "$work/data/usr/bin"
		cp "$BINARY" "$work/data/usr/bin/wb2api"
		chmod 755 "$work/data/usr/bin/wb2api"
	fi

	# Make sure init scripts and uci-defaults are executable.
	for f in "$work/data/etc/init.d/wb2api" "$work/data/etc/uci-defaults/99-wb2api"; do
		[ -f "$f" ] && chmod 755 "$f"
	done

	cat > "$work/control/control" <<EOF
Package: $name
Version: $pkgver
Depends: $depends
Section: $section
Category: $category
Architecture: $pkgarch
Maintainer: WorkBuddy2API OpenWrt <noreply@example.com>
Title: $title
Description: $desc
EOF

	(cd "$work/data" && tar --force-local --owner=0 --group=0 --numeric-owner -czf "$work/data.tar.gz" .)
	(cd "$work/control" && tar --force-local --owner=0 --group=0 --numeric-owner -czf "$work/control.tar.gz" control)
	printf '2.0\n' > "$work/debian-binary"
	(cd "$work" && ar rc "$OUT/${name}_${pkgver}_${pkgarch}.ipk" debian-binary control.tar.gz data.tar.gz)
	echo "built: $OUT/${name}_${pkgver}_${pkgarch}.ipk"
}

make_ipk "luci-app-wb2api" "$VERSION" "all" \
	"$ROOT/luci-app-wb2api/files" \
	"WorkBuddy2API LuCI control panel" \
	"luci-base, luci-mod-admin-full, wb2api" \
	"luci" "LuCI" \
	"LuCI pages for service control, credits, account pool, logs and settings."

if [ "$BINARY" != "-" ]; then
	make_ipk "wb2api" "$VERSION" "$ARCH" \
		"$ROOT/wb2api-openwrt/files" \
		"WorkBuddy2API gateway" \
		"ca-certificates, zoneinfo, zoneinfo-asia" \
		"net" "Network" \
		"Cross-compiled/upstream-release WorkBuddy2API gateway with embedded web panel."
fi
