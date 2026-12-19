#!/usr/bin/env bash
# 构建 OpenWrt 25.12 apk：用 alpine 的 apk mkpkg 直接打包（v3 格式）。
# 产物与 SDK 路径等价：wb2api-<ver>.apk + luci-app-wb2api-<ver>.apk
#
# 用法：bash scripts/build-apk-fast.sh <arch>
#   arch: x86_64 | aarch64_cortex-a53
#
# 依赖：docker（CI 自带）、上一步已生成 wb2api-openwrt/files/usr/bin/{wb2api,wb2api-bridge}
set -euo pipefail

ARCH="${1:-x86_64}"
case "$ARCH" in
  x86_64) APK_ARCH="x86_64" ;;
  aarch64_cortex-a53) APK_ARCH="aarch64_cortex-a53" ;;
  *) echo "unsupported arch: $ARCH" >&2; exit 1 ;;
esac

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# 版本号由 CI 构建前注入 version.env；本地直接构建时用文件里的默认值。
# 格式：WB_VER / LUCI_VER（OpenWrt apk 需 x.y.z-rN）
if [ -f version.env ]; then
  . ./version.env
fi
WB_VER="${WB_VER:-1.0.0-r1}"
LUCI_VER="${LUCI_VER:-1.0.0-r1}"
export WB_VER LUCI_VER
OUT="$ROOT/dist-fast"
WORK="$ROOT/.fastbuild"
rm -rf "$OUT" "$WORK"
mkdir -p "$OUT" "$WORK"

# ---------- 1. 组装 wb2api 包文件树 ----------
WB="$WORK/wb2api-root"
mkdir -p "$WB/usr/bin" "$WB/etc/wb2api/data" "$WB/etc/wb2api/auths" \
  "$WB/usr/share/wb2api" "$WB/etc/config" "$WB/etc/init.d"
cp wb2api-openwrt/files/usr/bin/wb2api "$WB/usr/bin/wb2api"
cp wb2api-openwrt/files/usr/bin/wb2api-bridge "$WB/usr/bin/wb2api-bridge"
chmod 755 "$WB/usr/bin/wb2api" "$WB/usr/bin/wb2api-bridge"
cp wb2api-openwrt/files/usr/share/wb2api/config.example.json "$WB/usr/share/wb2api/config.example.json"
cp wb2api-openwrt/files/etc/config/wb2api "$WB/etc/config/wb2api"
cp wb2api-openwrt/files/etc/config/wb2api-bridge "$WB/etc/config/wb2api-bridge"
cp wb2api-openwrt/files/etc/init.d/wb2api "$WB/etc/init.d/wb2api"
cp wb2api-openwrt/files/etc/init.d/wb2api-bridge "$WB/etc/init.d/wb2api-bridge"
chmod 755 "$WB/etc/init.d/wb2api" "$WB/etc/init.d/wb2api-bridge"
chmod 600 "$WB/etc/config/wb2api" "$WB/etc/config/wb2api-bridge" 2>/dev/null || true

# ---------- 2. 组装 luci-app-wb2api 包文件树 ----------
LU="$WORK/luci-root"
mkdir -p "$LU"
cp -a luci-app-wb2api/root/. "$LU/"
# rpcd 只加载可执行脚本；显式 chmod 消除 Windows/NTFS 上 git 权限假象的影响
chmod 755 "$LU/usr/libexec/rpcd/luci.wb2api"
find "$LU/www/luci-static/resources/view" -type f -name '*.js' -exec chmod 644 {} \;

# ---------- 3. 生成 OpenWrt apk 文件清单（lib/apk/packages/<pkg>.list） ----------
# SDK 用 find . -type f,l -printf "/%P\n" | sort 生成；缺它不影响安装，但为完全等价补上。
gen_filelist() {
  local root="$1" pkg="$2"
  mkdir -p "$root/lib/apk/packages"
  (cd "$root" && find . -type f,l -printf '/%P\n' | sort) > "$root/lib/apk/packages/$pkg.list"
}
gen_filelist "$WB" wb2api
gen_filelist "$LU" luci-app-wb2api

# ---------- 4. 生成 OpenWrt 标准维护脚本 ----------
# 与 SDK 生成的 post-install/post-upgrade/pre-deinstall 等价。
gen_scripts() {
  local dir="$1" pkgname="$2"
  mkdir -p "$WORK/scripts-$pkgname"
  cat > "$WORK/scripts-$pkgname/post-install" <<EOF
#!/bin/sh
[ "\${IPKG_NO_SCRIPT}" = "1" ] && exit 0
[ -s "\${IPKG_INSTROOT}/lib/functions.sh" ] || exit 0
. "\${IPKG_INSTROOT}/lib/functions.sh"
export root="\${IPKG_INSTROOT}"
export pkgname="$pkgname"
add_group_and_user
default_postinst
EOF
  cat > "$WORK/scripts-$pkgname/post-upgrade" <<EOF
#!/bin/sh
export PKG_UPGRADE=1
[ -s "\${IPKG_INSTROOT}/lib/functions.sh" ] || exit 0
. "\${IPKG_INSTROOT}/lib/functions.sh"
export root="\${IPKG_INSTROOT}"
export pkgname="$pkgname"
add_group_and_user
default_postinst
EOF
  cat > "$WORK/scripts-$pkgname/pre-deinstall" <<EOF
#!/bin/sh
[ -s "\${IPKG_INSTROOT}/lib/functions.sh" ] || exit 0
. "\${IPKG_INSTROOT}/lib/functions.sh"
export root="\${IPKG_INSTROOT}"
export pkgname="$pkgname"
default_prerm
EOF
  chmod 755 "$WORK/scripts-$pkgname/"*
}
gen_scripts "$WB" wb2api
gen_scripts "$LU" luci-app-wb2api

# ---------- 5. 在 alpine 容器里用 apk mkpkg 打包 ----------
# 挂载工作目录到 /work，用 alpine 自带的 apk-tools v3。
docker run --rm -i -e WB_VER="$WB_VER" -e LUCI_VER="$LUCI_VER" -v "$ROOT:/work" -w /work alpine:edge sh -s -- "$APK_ARCH" <<'DOCKER_EOF'
set -e
apk add --no-cache fakeroot python3 >/dev/null
A="$1"
# ---- wb2api ----
fakeroot apk mkpkg \
  --info "name:wb2api" \
  --info "version:$WB_VER" \
  --info "description:WorkBuddy2API 网关（含 Web 面板与 Webhook 桥接器）" \
  --info "arch:$A" \
  --info "license:" \
  --info "origin:wb2api-openwrt" \
  --info "url:" \
  --info "maintainer:" \
  --info "provides:wb2api-any" \
  --info "depends:libc ca-certificates" \
  --script "post-install:.fastbuild/scripts-wb2api/post-install" \
  --script "post-upgrade:.fastbuild/scripts-wb2api/post-upgrade" \
  --script "pre-deinstall:.fastbuild/scripts-wb2api/pre-deinstall" \
  --files ".fastbuild/wb2api-root" \
  --output "dist-fast/wb2api-$WB_VER.apk"
# ---- luci-app-wb2api ----
fakeroot apk mkpkg \
  --info "name:luci-app-wb2api" \
  --info "version:$LUCI_VER" \
  --info "description:WorkBuddy2API 网关 LuCI 管理面板（服务状态/积分/日志/更新）" \
  --info "arch:noarch" \
  --info "license:" \
  --info "origin:luci-app-wb2api" \
  --info "url:https://github.com/openwrt/luci" \
  --info "maintainer:OpenWrt LuCI community" \
  --info "provides:luci-app-wb2api-any" \
  --info "depends:libc wb2api curl rpcd-mod-ucode ucode" \
  --script "post-install:.fastbuild/scripts-luci-app-wb2api/post-install" \
  --script "post-upgrade:.fastbuild/scripts-luci-app-wb2api/post-upgrade" \
  --script "pre-deinstall:.fastbuild/scripts-luci-app-wb2api/pre-deinstall" \
  --files ".fastbuild/luci-root" \
  --output "dist-fast/luci-app-wb2api-$LUCI_VER.apk"

echo "### built apks ###"
ls -lh dist-fast/*.apk

# 自检：确认 rpcd 插件在 apk 内是 0755（rpcd 只加载可执行脚本）
echo "### rpcd plugin mode in apk ###"
apk adbdump --format json "dist-fast/luci-app-wb2api-$LUCI_VER.apk" > /tmp/luci.json
python3 - <<'PY_EOF'
import json
d=json.load(open("/tmp/luci.json"))
# apk v3 paths: flat list of dirs, each with a "files" array
for entry in d.get("paths") or []:
    base = entry.get("name","") if isinstance(entry,dict) else ""
    for f in (entry.get("files") or []) if isinstance(entry,dict) else []:
        if "wb2api" in (base + "/" + f.get("name","")):
            print("  path:", base + "/" + f.get("name",""), "mode:", oct(f.get("acl",{}).get("mode",0)), "size:", f.get("size"))
PY_EOF
DOCKER_EOF

# ---------- 6. CA 包：从 OpenWrt 官方源下载（noarch，通用） ----------
# 版本号随源更新（如 20260816-r2 → 20261130-r1），写死会 404，这里动态发现。
BASE="https://downloads.openwrt.org/releases/25.12.1/packages/$ARCH/base"
INDEX=$(curl -fsSL --max-time 60 "$BASE/" | grep -oE 'ca-(certificates|bundle)-[0-9]+-r[0-9]+\.apk' | sort -u)
CA_CERT=$(echo "$INDEX" | grep '^ca-certificates-' | head -1)
CA_BUNDLE=$(echo "$INDEX" | grep '^ca-bundle-' | head -1)
[ -n "$CA_CERT" ] || { echo "找不到 ca-certificates 包" >&2; exit 1; }
[ -n "$CA_BUNDLE" ] || { echo "找不到 ca-bundle 包" >&2; exit 1; }
for p in "$CA_CERT" "$CA_BUNDLE"; do
  echo "下载 CA 包: $p"
  curl -fsSL --max-time 60 "$BASE/$p" -o "dist-fast/$p"
done

# ---------- 7. install.sh + 校验 ----------
cp install.sh dist-fast/install.sh
chmod 755 dist-fast/install.sh
(cd dist-fast && sha256sum *.apk > sha256sums.txt)

echo "=== fast build done: dist-fast ==="
ls -lh dist-fast
